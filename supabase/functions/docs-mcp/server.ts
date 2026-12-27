import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Search, SearchResult } from "./search.ts";

function render({ mode, passages }: SearchResult): string {
  if (passages.length === 0) {
    return "Nothing in these docs matches. They cover only a few Supabase topics, so tell the user they do not say, rather than guessing.";
  }
  const note = mode === "keyword" ? "Matched by keyword only, so the best passage may be missing.\n\n" : "";
  return note + passages.map((p) => `## ${p.title}\n${p.url ? `${p.url}\n` : ""}\n${p.content}`).join("\n\n---\n\n");
}

/** An MCP server over streamable HTTP. A new one is made per request, because Edge Functions keep no state. */
export function createServer(search: Search) {
  return createMcpHandler(() => {
    const server = new McpServer({ name: "supabase-ai-eval-docs", version: "1.0.0" });
    server.registerTool(
      "search_supabase_docs",
      {
        title: "Search Supabase docs",
        description:
          "Find passages in a small set of Supabase docs: Auth, row-level security, pgvector, Edge Functions and secrets, " +
          "Storage and uploads, CLI migrations. Use it before answering a question on those topics. Put exact names such as " +
          "auth.uid() in the query, because they are matched as words too.",
        inputSchema: z.object({
          query: z.string().trim().min(1).max(500).describe("The question, or the names to look for"),
          limit: z.number().int().min(1).max(10).default(5).describe("How many passages to return"),
        }),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ query, limit }) => {
        try {
          return { content: [{ type: "text", text: render(await search(query, limit)) }] };
        } catch (e) {
          console.error(e);
          return { isError: true, content: [{ type: "text", text: "The docs search is unavailable right now. Try again shortly." }] };
        }
      },
    );
    return server;
  });
}
