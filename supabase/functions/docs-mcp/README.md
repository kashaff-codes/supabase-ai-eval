# docs-mcp

The docs search from [`backend/mcp_server.py`](../../../backend/mcp_server.py) as a remote MCP
server on Supabase Edge Functions, so any MCP client can use it from a URL with nothing installed.

Live at `https://wvbheyfoonoobvtkeusm.supabase.co/functions/v1/docs-mcp`.

One tool, `search_supabase_docs`, with a `query` and an optional `limit` from 1 to 10.

- **Read-only, behind row-level security.** It uses the project's publishable key, never the secret one. It can read what the public dashboard can.
- **Costs nothing to abuse.** Queries are embedded with Voyage when `VOYAGE_API_KEY` is set. When that is missing or rate limited, the search falls back to Postgres keyword search and says so in its answer. The Python server's `ask` tool is left out on purpose, because it would let anyone spend the owner's Claude credit.
- **Failures stay private.** The caller hears that search is unavailable. The reason goes to the function's log.

## Try it locally

Needs [Deno](https://deno.com). Docker is not required.

```bash
cd supabase/functions/docs-mcp
deno task check && deno task test
SUPABASE_URL=... SUPABASE_ANON_KEY=<publishable key> deno task dev
```

```bash
curl -X POST http://127.0.0.1:8000 \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_supabase_docs","arguments":{"query":"auth.uid()"}}}'
```

## Deploy

```bash
npx supabase login
npx supabase secrets set VOYAGE_API_KEY=... --remote=<ref>     # optional
npx supabase functions deploy docs-mcp --use-api --remote=<ref>
claude mcp add --transport http supabase-ai-eval https://<ref>.supabase.co/functions/v1/docs-mcp
```
