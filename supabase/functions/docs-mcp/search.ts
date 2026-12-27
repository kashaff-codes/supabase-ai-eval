import type { SupabaseClient } from "@supabase/supabase-js";

export interface Passage {
  title: string;
  url: string | null;
  content: string;
}
export interface SearchResult {
  /** Which search answered. Keyword is the fallback when no embedding could be made. */
  mode: "hybrid" | "keyword";
  passages: Passage[];
}
export type Search = (query: string, limit: number) => Promise<SearchResult>;
export type Embed = (text: string) => Promise<number[]>;

/** The documents were embedded with this model, so queries have to be too. */
const EMBEDDING_MODEL = "voyage-3-lite";

export function voyage(apiKey: string): Embed {
  return async (text) => {
    const res = await fetch("https://api.voyageai.com/v1/embeddings", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: EMBEDDING_MODEL, input: [text], input_type: "query" }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Voyage answered ${res.status}`);
    const vector = (await res.json())?.data?.[0]?.embedding;
    if (!Array.isArray(vector)) throw new Error("Voyage answered without an embedding");
    return vector;
  };
}

/**
 * Hybrid search over the ingested docs. Reads go through `db`, so with a
 * publishable key row-level security decides what can be found.
 */
export function createSearch(db: SupabaseClient, embed?: Embed): Search {
  const ranked = async (query: string, limit: number) => {
    const vector = await embed?.(query).catch((e: Error) => {
      // The free tier allows 3 requests a minute, and this endpoint is public.
      console.warn(`No embedding, using keyword search: ${e.message}`);
      return undefined;
    });
    if (vector) {
      const { data, error } = await db.rpc("match_document_chunks_hybrid", {
        query_embedding: vector,
        query_text: query,
        match_count: limit,
      });
      if (error) throw new Error(`Search failed: ${error.message}`);
      return { mode: "hybrid" as const, chunks: data as { document_id: string; content: string }[] };
    }
    // Any word may match: a whole question rarely has all its words in one passage.
    // Names go in whole as well, because Postgres indexes auth.uid() as "auth.uid".
    const names = query.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, ""));
    const words = [...new Set([...names, ...(query.match(/[\p{L}\p{N}_]+/gu) ?? [])])].filter(Boolean);
    if (words.length === 0) return { mode: "keyword" as const, chunks: [] };
    const { data, error } = await db
      .from("document_chunks")
      .select("document_id, content")
      .textSearch("content_fts", words.join(" or "), { type: "websearch", config: "english" })
      .limit(50);
    if (error) throw new Error(`Search failed: ${error.message}`);
    const wanted = new Set(words.map((w) => w.toLowerCase()).filter((w) => w.length > 2));
    const score = (text: string) => {
      const lower = text.toLowerCase();
      return [...wanted].filter((w) => lower.includes(w)).length;
    };
    return { mode: "keyword" as const, chunks: data.sort((a, b) => score(b.content) - score(a.content)).slice(0, limit) };
  };

  return async (query, limit) => {
    const { mode, chunks } = await ranked(query, limit);
    if (chunks.length === 0) return { mode, passages: [] };
    const { data, error } = await db
      .from("documents")
      .select("id, title, source_url")
      .in("id", [...new Set(chunks.map((c) => c.document_id))]);
    if (error) throw new Error(`Search failed: ${error.message}`);
    const byId = new Map(data.map((d) => [d.id, d]));
    return {
      mode,
      passages: chunks.map((c) => ({
        title: byId.get(c.document_id)?.title ?? "Untitled",
        url: byId.get(c.document_id)?.source_url ?? null,
        content: c.content,
      })),
    };
  };
}
