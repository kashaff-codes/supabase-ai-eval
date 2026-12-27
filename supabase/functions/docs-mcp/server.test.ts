import { createServer } from "./server.ts";
import { createSearch, rank, type Search } from "./search.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

/** Sends one MCP request the way a client does, and reads the answer from the event stream. */
async function call(search: Search, method: string, params: unknown = {}) {
  const res = await createServer(search).fetch(
    new Request("http://localhost/functions/v1/docs-mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const body = await res.text();
  const data = body.match(/^data: (.+)$/m)?.[1] ?? body;
  return JSON.parse(data);
}
const ask = (search: Search, args: unknown) => call(search, "tools/call", { name: "search_supabase_docs", arguments: args });
const found: Search = (query, limit) =>
  Promise.resolve({ mode: "hybrid", passages: [{ title: "RLS", url: "https://example.com/rls", content: `${query} ${limit}` }] });

Deno.test("offers one read-only tool", async () => {
  const { result } = await call(found, "tools/list");
  equal(result.tools.map((t: { name: string }) => t.name), ["search_supabase_docs"]);
  equal(result.tools[0].annotations.readOnlyHint, true);
});

Deno.test("returns passages with their source, 5 unless asked otherwise", async () => {
  const { result } = await ask(found, { query: "auth.uid()" });
  equal(result.content[0].text, "## RLS\nhttps://example.com/rls\n\nauth.uid() 5");
});

Deno.test("refuses an empty query and an oversized limit", async () => {
  for (const args of [{ query: "  " }, { query: "rls", limit: 500 }]) {
    const answer = await ask(found, args);
    equal(Boolean(answer.error ?? answer.result?.isError), true);
  }
});

Deno.test("says so when nothing matches", async () => {
  const { result } = await ask(() => Promise.resolve({ mode: "keyword", passages: [] }), { query: "billing" });
  equal(result.content[0].text.startsWith("Nothing in these docs matches"), true);
});

Deno.test("hides the reason for a failure from the caller", async () => {
  const { result } = await ask(() => Promise.reject(new Error("secret host name")), { query: "rls" });
  equal(result.isError, true);
  equal(result.content[0].text.includes("secret"), false);
});

/** Just enough of the client for createSearch. */
function fakeDb(chunks: { document_id: string; content: string }[]) {
  const used: string[] = [];
  const db = {
    rpc: (name: string) => (used.push(name), Promise.resolve({ data: chunks, error: null })),
    from: (table: string) => ({
      select: () => ({
        in: () => Promise.resolve({ data: [{ id: "d", title: "Doc", source_url: null }], error: null }),
        textSearch: (_: string, words: string) => (used.push(`${table}: ${words}`), { limit: () => Promise.resolve({ data: chunks, error: null }) }),
      }),
    }),
  };
  return { db: db as unknown as SupabaseClient, used };
}

Deno.test("uses hybrid search when the query can be embedded", async () => {
  const { db, used } = fakeDb([{ document_id: "d", content: "x" }]);
  equal((await createSearch(db, () => Promise.resolve([0.1]))("rls", 3)).mode, "hybrid");
  equal(used, ["match_document_chunks_hybrid"]);
});

Deno.test("falls back to keywords when embedding fails, best match first", async () => {
  const { db, used } = fakeDb([{ document_id: "d", content: "storage" }, { document_id: "d", content: "enable row level security" }]);
  const result = await createSearch(db, () => Promise.reject(new Error("429")))("enable row-level security?", 1);
  equal(result, { mode: "keyword", passages: [{ title: "Doc", url: null, content: "enable row level security" }] });
  equal(used, ["document_chunks: enable or row-level or security or row or level"]);
});

Deno.test("ranks by rare words, and by whole words", () => {
  const passages = ["your profile and how it works", "how to upload files", "how it scales"].map((content) => ({ content }));
  equal(rank(["how", "upload", "file"], passages)[0], { content: "how to upload files" });
  // Punctuation in a query must never break the pattern.
  equal(rank(["row-level", "what's", "a/b", "c++", "[x]", "\\"], passages).length, 3);
  equal(rank(["auth.uid"], [{ content: "auth uid" }, { content: "using auth.uid()" }])[0], { content: "using auth.uid()" });
});

Deno.test("keeps a dotted name whole for keyword search", async () => {
  const { db, used } = fakeDb([]);
  await createSearch(db)("auth.uid()", 1);
  equal(used, ["document_chunks: auth.uid or auth or uid"]);
});
