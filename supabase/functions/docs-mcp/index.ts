import { createClient } from "@supabase/supabase-js";
import { createSearch, voyage } from "./search.ts";
import { createServer } from "./server.ts";

function need(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

// Supabase sets these for every function. The publishable key, not the secret
// one: this server is public, so row-level security has to apply to it.
const keys = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
const publishable = keys ? JSON.parse(keys).default : need("SUPABASE_ANON_KEY");
const db = createClient(need("SUPABASE_URL"), publishable, { auth: { persistSession: false } });

// Optional. Without it, search falls back to keywords.
const voyageKey = Deno.env.get("VOYAGE_API_KEY");
const server = createServer(createSearch(db, voyageKey ? voyage(voyageKey) : undefined));

Deno.serve((req) => server.fetch(req));
