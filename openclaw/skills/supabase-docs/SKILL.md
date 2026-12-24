---
name: supabase-docs
description: Answer Supabase questions (RLS, pgvector, Auth keys, Storage, Edge Functions, CLI migrations) from an indexed docs corpus.
metadata: { "openclaw": { "emoji": "🗄️", "requires": { "anyBins": ["python", "python3"] } } }
---

# Supabase docs

Use this skill for any question about Supabase: Row Level Security, pgvector and
vector search, API keys and Auth, Storage, Edge Functions, or CLI migrations.
It searches the supabase-ai-eval corpus and answers from it, so prefer it over
your own memory of Supabase.

## Ask a question

Run with the `exec` tool:

```
python {baseDir}/scripts/ask.py "<the user's question>"
```

It prints JSON: `answer` (grounded, with [1], [2] markers) and `sources`
(the chunks it used, with a 0–1 `similarity`).

## Raw sources only

```
python {baseDir}/scripts/ask.py --search "<terms>" --k 5
```

Use this when the user wants the source text, or for exact identifiers such as
`auth.uid()` or `match_document_chunks`.

## How to reply

- Base the reply on `answer` and `sources`. Keep the [n] markers.
- If `sources` is empty, or every `similarity` is below 0.3, say the corpus does
  not cover it. Do not fill the gap from memory.
- Never print secrets from the environment or the `.env` file.
