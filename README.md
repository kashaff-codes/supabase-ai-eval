# supabase-ai-eval

The eval in this project caught a bug I would have blamed on the model. An
ivfflat index with `lists=100` on a 12-row table meant each search read one list
and nothing else. The query "How do I enable Row Level Security on a table?"
came back with 1 result at 0.18 similarity, from the wrong document. When I
dropped that index, the same query returned 5 results, led by the Row Level
Security chunk at 0.69. I replaced it with HNSW, which has no list count to get
wrong as the table grows.

After that fix, 6 of the 7 scored queries passed: an 86% pass rate on scored
queries. One more query errored on a DNS failure, so it was not scored. The one
real failure was a gap in the docs I ingested, not in retrieval. With that gap
filled, the latest run passed all 8. The details, and why 8 of 8 is a small
claim, are in [Current results](#current-results).

The project itself is a RAG agent that answers questions about the Supabase docs.
It logs every retrieval and answer score back into Supabase, and a live
dashboard reads the scores from there.

It has since grown a [benchmark](#benchmark-do-supabases-ai-tools-help) that measures
whether Supabase's own AI tools make agents better at Supabase, with a quality gate
that runs on every pull request.

## Live dashboard

**https://supabase-ai-eval.vercel.app**

Reads `eval_runs` and `eval_results` straight from Supabase with the publishable
key, so it shows the latest run rather than a snapshot of one — pass rate,
average retrieval relevance and latency, the trend across labelled runs, and the
per-query breakdown with the judge's reason for each score. The site opens on the
[benchmark](#benchmark-do-supabases-ai-tools-help). The Docs agent button shows this
project's own agent, and the OpenClaw button shows the same questions answered by
[OpenClaw](#the-same-questions-through-openclaw).

## Demo video

https://youtu.be/e-qrZo0g7us?si=lacN2cY8HtO5myBa

> Recorded in June, before the retrieval work. It shows the project when an
> ivfflat index was silently destroying recall, so the eval numbers in it are the
> broken ones — the dashboard above is current.

## Why I built this

I built this to go beyond tutorials. The only way to genuinely understand 
why a developer is confused about RLS, or why their vector search is slow, 
is to have hit those walls yourself. This project is the result of that — 
real debugging, real errors, real fixes.

## What it covers across the Supabase stack

| Supabase product | How it's used here |
|---|---|
| **Postgres + pgvector** | `document_chunks` with a `vector(512)` column, HNSW index, cosine similarity via RPC — plus hybrid retrieval fusing vector search with Postgres full-text |
| **Row Level Security** | All 5 tables have RLS enabled. Public read policies for the dashboard (anon key). Writes locked to service_role only |
| **Storage** | Covered in sample docs — ingested, chunked, and retrievable by the RAG agent |
| **Edge Functions** | Covered in sample docs — ingested, chunked, and retrievable by the RAG agent |
| **Auth** | API key handling — anon key for frontend (respects RLS), service_role for backend (bypasses RLS). Documented in sample docs |
| **PostgREST / RPC** | `match_document_chunks()` and `match_document_chunks_hybrid()` SQL functions called via `.rpc()` from Python |
| **React client** | [Live dashboard](https://supabase-ai-eval.vercel.app) — reads `eval_runs` and `eval_results` via `@supabase/supabase-js` with the publishable key, so RLS is what decides what it can see |
| **Observability** | Monitored via Supabase dashboard — query performance, peak connections, disk IO, service health |

## Architecture

```
sample_docs/*.md  ──ingest.py──▶  documents + document_chunks (pgvector)
                                          │
                                   retriever.py (embed query → RPC match)
                                          │
query ──▶ rag_agent.py ──▶ Claude ──▶ grounded answer
                                          │
                          ┌───────────────┴──────────────────┐
                          │                                  │
                    mcp_server.py                       run_eval.py
                 (MCP tool surface)               (LLM-as-judge scoring,
                                                logs to eval_runs/results)
                                                             │
                                                  frontend/ (Vite + React)
                                                  live eval dashboard via
                                                  anon key + Supabase JS
```

## Database schema

Five tables, one RPC function — all in `db/schema.sql`:

- **`documents`** — raw source docs (url, title, full text)
- **`document_chunks`** — chunked text + `vector(512)` embedding, FK to `documents`, HNSW index,
  and a generated `content_fts` tsvector with a GIN index for the keyword half of hybrid search
- **`eval_queries`** — test set (question, expected answer, category, difficulty)
- **`eval_runs`** — one row per eval execution (model, embed model, git commit, timestamps)
- **`eval_results`** — per-query scores (retrieval_relevance, answer_accuracy, latency_ms, passed, judge_reasoning)
- **`match_document_chunks(query_embedding, match_count)`** — cosine distance ordering via RPC

RLS is enabled on all tables. Public `SELECT` policies allow the React 
dashboard to read with just the anon key. No public insert/update/delete — 
only service_role can write, used server-side by ingest and eval scripts.

## Retrieval: vector, keyword, or both

`retrieve()` is vector-only. `retrieve_hybrid()` fuses it with Postgres
full-text search using reciprocal rank fusion, and is worth reaching for when
queries carry exact identifiers.

Embeddings rank by meaning, so a rare literal token is diluted by the prose
around it and the chunk that actually contains it can fall below one that merely
discusses the topic. Measured on this corpus:

| Query | Vector only (top 3) | Hybrid (top 3) |
|---|---|---|
| "How do I stop other users from reading my rows?" | RLS, RLS, Auth Keys | same order, unchanged |
| `auth.uid()` | Auth Keys, Storage, Auth Keys | **RLS**, Storage, Auth Keys |

For `auth.uid()` the Row Level Security chunk ranks **5th by vector and 1st by
keyword**, so vector-only retrieval misses it entirely at k=3. On the
plain-language question the keyword half matches nothing and the vector ordering
carries through untouched — fusion helps where it can and stays out of the way
where it cannot.

Fusion is by rank, not by score. Cosine similarity is bounded 0..1 and `ts_rank`
is unbounded and corpus-dependent, so blending the numbers means inventing a
scale factor; using positions avoids the question.

## Guarding against schema drift

The embedding dimension is declared in three places that cannot check each
other: `EMBEDDING_DIMS`, the `vector(N)` column, and the RPC's argument type.
Changing provider means changing all three, and a mismatch fails quietly — the
write is rejected, the table stays empty, and retrieval returns nothing, which
looks like a bad model rather than a schema problem. This project spent time in
exactly that state.

```bash
python backend/check_schema_drift.py
```

Checks that the provider still returns the width `EMBEDDING_DIMS` claims, that
the vectors actually stored match it, and that the RPC accepts one. Exits
non-zero on any disagreement, so it can run in CI or before an ingest.

## Real errors I hit and fixed

This is the part that matters for support work — knowing what breaks and why:

- **`KeyError: SUPABASE_URL`** — `load_dotenv()` firing after `os.environ` 
  reads at module import time. Fixed by moving `load_dotenv()` to the top 
  of every entry point before any other imports.
- **`Invalid API key` (401)** — `supabase-py` rejected the new `sb_secret_`
  format keys, so the workaround at the time was the legacy JWT `service_role`
  key from Settings → API Keys → Legacy tab. **No longer needed**: re-tested on
  supabase-py 2.31.0 and an `sb_secret_` key authenticates and writes fine, so
  the current dashboard key works directly.
- **`vector(1536)` dimension mismatch** — switched from OpenAI 
  (`text-embedding-3-small`, 1536-dim) to Voyage AI (`voyage-3-lite`, 
  512-dim) mid-build. Had to drop and recreate `document_chunks` and update 
  the `match_document_chunks` RPC signature to `vector(512)`.
- **An ivfflat index silently destroying recall** — the sharpest one. With
  `lists=100` over a 12-row table and `ivfflat.probes` at its default of 1, a
  search reads a single list and returns only the rows that happen to live in
  it. Every query came back with one result at ~0.18 similarity from the wrong
  document, which reads like a weak embedding model, not an index problem.
  Dropping the index took the query "How do I enable Row Level Security on a
  table?" from 1 result at 0.18 to 5 results led by the Row Level Security
  chunk at 0.69. Replaced with HNSW, which has no list count to size against
  the row count and so cannot fail this way as the table grows.
- **Voyage rate limit (3 RPM free tier)** — added `time.sleep(20)` between 
  ingestion calls to stay within free tier limits.
- **MCP stdio corruption** — any `print()` firing during import corrupts the 
  JSON-RPC channel. Fixed by suppressing stdout during module imports in 
  `mcp_server.py`.
- **Anthropic + OpenAI billing** — both require paid credits for API access.
  Early eval runs showed correct pipeline flow but a 0% pass rate until credits
  were added, which is what the demo video records. That is no longer the
  current state; see below.

## Benchmark: do Supabase's AI tools help?

52 questions about real Supabase problems (access rules, auth, migrations, pooling,
functions, storage, realtime, vector search), each answered 5 times per setup. The
model and prompt stay the same and only the tools change. An answer counts only if it
states every fact the documentation gives.

| Model | Tools | Fully right (95% interval) | vs no tools | Wrong advice | Cost per 1,000 answers |
|---|---|---|---|---|---|
| Haiku 5.5 | None | 75% (64–85) | | 14% | $0.47 |
| Haiku 5.5 | Docs search (Supabase MCP server) | 94% (88–99) | **+19** (+10 to +29) | 3% | $3.63 |
| Haiku 5.5 | Supabase agent skills | 75% (64–85) | 0 (−4 to +4) | 14% | $1.25 |
| Haiku 5.5 | Both | 93% (87–98) | **+18** (+9 to +29) | 5% | $3.41 |
| Sonnet 5.6 | None | 97% (92–100) | | 1% | $7.82 |
| Sonnet 5.6 | Docs search | 98% (95–100) | +2 (−3 to +6) | 1% | $40.62 |
| Sonnet 5.6 | Supabase agent skills | 97% (92–100) | 0 (−2 to +2) | 2% | $13.47 |
| Opus 5.6 | None | 95% (88–100) | | 3% | $16.38 |

What I take from it:

- **Docs search is what helps a small model.** It took Haiku from 75% to 94%, about level with Opus on its own at less than a quarter of the price per answer.
- **It did not measurably help Sonnet.** Sonnet already gets 97% of these right, so there was little left to gain, and searching made each answer about 5 times dearer.
- **Reading the skills alone changed nothing here.** They mostly tell an agent to look things up and run commands, which this setup does not allow. It is not a verdict on skills in a real project.
- **One gap is in the search itself.** With docs search alone, Haiku got the question about an Edge Function's HTML showing up as plain text wrong in all 5 runs. I repeated 9 of the searches the models made for it. The limits page that explains it came back for only the 3 that already said "custom domain", which is the answer.

I loosened 5 grading rules after reading failed answers, because they rejected correct
advice. One failed the very fix Supabase's own advisor recommends. The change applies to
every setup and raised the baselines too: before it, the no-tools scores were 72%
(Haiku), 91% (Sonnet) and 90% (Opus), and Haiku with docs search had 91%.

The questions are mine and come from the docs, which favours docs search.
How it works, its limits and how to add a question: [`bench/README.md`](bench/README.md).

### The quality gate

[CI](.github/workflows/ci.yml) fails a pull request when a setup drops by 5 points or
more beyond the noise, does worse than no tools, or gets over 50% dearer. It also fails
when a question, prompt or tool version changed and nobody measured again. It reads the
committed results, so it needs no API key and costs nothing.

## Current results

Latest run of this agent (run 20), after adding docs for the two topics the corpus was missing:

```
target   supabase_docs
scored   8/8   (passed 8, failed 0)
errored  0
pass rate 100% of scored queries
```

Read that as "the known gaps are closed", not as "the agent is always right". The
two new docs, `storage-uploads.md` and `edge-function-secrets.md`, were written
from the official Supabase guides after seeing which questions failed, and 8
questions is a small test set. The judge also changed between the two runs, as
described below.

### The same questions through OpenClaw

[OpenClaw](openclaw/README.md) is a general-purpose agent. Here it gets this
project's retrieval as a skill, and the harness scores its replies on the same 8
questions with the same judge model:

| | Passed | Avg accuracy | Avg latency |
|---|---|---|---|
| This agent (run 20) | 8 of 8 | 0.99 | 16.5 s |
| OpenClaw with the skill (run 21) | 8 of 8 | 0.98 | 24.2 s |

It called the skill once on every question. That is one run each, so the small
differences are noise, apart from the extra time a second agent adds. Before the
two new docs existed, OpenClaw passed 6 of 8 (run 19) and missed exactly those
two questions, saying the docs did not cover them rather than guessing.

### Before the new docs

Run 18, after the ivfflat fix and a re-ingest:

```
target   supabase_docs
scored   7/8   (passed 6, failed 1)
errored  1
pass rate 86% of scored queries
```

Relevance ranged 0.45–0.90 on the queries the corpus covers. One query errored on
a transient DNS failure reaching the embedding provider, and the harness
correctly refused to call the run a valid quality signal because of it —
distinguishing an error from a failure is the whole point of scoring them
separately.

The one genuine failure is worth more than the passes. "How do I upload a file to
Supabase Storage?" scored 0.10 relevance — but retrieval was perfect, ranking the
Storage chunk first by both vector and hybrid search. The corpus covered buckets
and RLS on `storage.objects` and never showed the upload call, so the generator
correctly declined to invent an API it could not see. That was a corpus coverage
gap, not a retrieval or model failure, and the eval separated the two.

These scores were logged while the judge still saw only the first 300 characters
of each retrieved passage. It now reads whole passages, so later runs can score a
little higher on the same answers. Re-scoring this run's saved answers that way
left the same 6 passing and the same 1 failing.

> The demo video predates the retrieval fixes below and shows the earlier,
> broken state.

## Project layout

```
supabase-ai-eval/
├── db/
│   ├── schema.sql              # pgvector schema, HNSW index, RPC fn, RLS policies
│   └── hybrid_search.sql       # tsvector column + RRF fusion RPC (run after schema.sql)
├── backend/
│   ├── db_client.py            # Supabase client (service_role, server-side)
│   ├── check_schema_drift.py   # fails if the DB and the embedding config disagree
│   ├── embeddings.py           # pluggable: OpenAI / Voyage AI
│   ├── retriever.py            # embed query → match_document_chunks RPC
│   ├── rag_agent.py            # retrieval + Claude generation
│   ├── ingest.py               # chunk + embed + insert docs
│   ├── mcp_server.py           # MCP tool surface
│   ├── run_eval.py             # orchestrates eval runs, logs to Supabase
│   └── seed_eval_queries.py    # seeds 8 test queries across categories
├── bench/                      # TypeScript benchmark: 52 questions, 4 tool setups, quality gate
│   ├── cases/                  # the questions, each quoting the Supabase docs
│   ├── results/                # published results, one file per model
│   └── src/                    # agent, judge, statistics, gate, command line
├── supabase/functions/docs-mcp/  # the docs search as a remote MCP server on Edge Functions
├── frontend/                   # Vite + React eval dashboard (deployed)
│   └── src/
│       ├── App.tsx             # page, run picker, headline numbers
│       ├── Benchmark.tsx       # the benchmark page the site opens on
│       ├── MarkSheet.tsx       # question-by-run grid + the judge's reasons
│       ├── Field.tsx           # skyline drawn from the run scores
│       ├── Count.tsx           # animated numbers
│       └── api.ts              # reads eval_runs / eval_results
├── openclaw/                   # the RAG as an OpenClaw skill + how to eval it
├── tests/                      # offline pytest suite (no API keys needed)
├── sample_docs/                # 8 local .md files (Auth, RLS, pgvector,
│                               #   Edge Functions + secrets, Storage + uploads,
│                               #   CLI Migrations)
├── .env.example                # backend env template
└── frontend/.env.example       # frontend env template (anon key only)
```

## Setup

```bash
# 1. backend
pip install -r requirements.txt
cp .env.example .env   # fill in Supabase + Anthropic + Voyage keys

# 2. apply schema (Supabase SQL editor)
#    enable the vector extension first: Database → Extensions → vector
#    paste db/schema.sql and run it
#    then paste db/hybrid_search.sql for keyword + RRF retrieval
#    both are idempotent, so re-running either is safe

# 3. ingest sample docs (re-running skips unchanged ones; --force reloads them all)
cd backend && python ingest.py --dir ../sample_docs

# 4. run eval
python run_eval.py --label "baseline"

# 5. frontend
cd ../frontend && npm install
cp .env.example .env   # VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
npm run dev
```

## MCP integration

Register in Claude Desktop's config (`%APPDATA%\Claude\claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "supabase-docs": {
      "command": "C:\\path\\to\\.venv\\Scripts\\python.exe",
      "args": ["C:\\path\\to\\backend\\mcp_server.py"]
    }
  }
}
```

Two tools exposed: `search_supabase_docs` (raw retrieval) and 
`ask_supabase_docs` (RAG answer with citations).

The search is also written as a [Supabase Edge Function](supabase/functions/docs-mcp/README.md)
in TypeScript, so a client can reach it by URL with nothing installed. It reads
through row-level security with the publishable key. The live copy uses keyword
search only, because a public server should not hold a paid embedding key:

```bash
claude mcp add --transport http supabase-ai-eval https://wvbheyfoonoobvtkeusm.supabase.co/functions/v1/docs-mcp
```

## What I'd build next

A natural extension is a support debugging agent — using `ask_supabase_docs` 
as one tool among several (live logs, schema introspection, RLS policy 
checks) so it can answer "why can't this user read this row" by reasoning 
over live project state, not just static docs. Directly useful for 
accelerating support triage.

## Stack

Python · FastMCP · supabase-py · Voyage AI · Anthropic Claude · 
TypeScript · React · Vite · Supabase Edge Functions · pgvector · PostgreSQL
