# OpenClaw

[OpenClaw](https://openclaw.ai) is a self-hosted agent. This folder gives it the
Supabase-docs RAG as a skill, and the eval harness can score the agent on the
same questions as the RAG itself.

## Skill: `supabase-docs`

`skills/supabase-docs/` holds a `SKILL.md` and `scripts/ask.py`. `ask.py` calls
`rag_agent.answer_query` (or hybrid retrieval with `--search`) and prints JSON,
so it needs the backend set up first: `pip install -r requirements.txt` and a
filled-in repo-root `.env`. If the repo has a `.venv`, `ask.py` runs itself
with that interpreter, whichever `python` OpenClaw finds on PATH.

Load the folder in place, so the script can find `backend/`. In
`~/.openclaw/openclaw.json`:

```json5
{
  skills: {
    load: { extraDirs: ["C:/path/to/supabase-ai-eval/openclaw/skills"] },
  },
}
```

Then check it is picked up:

```bash
openclaw skills check
```

If you copy the skill elsewhere instead, set `SUPABASE_AI_EVAL_DIR` to the repo
root.

The MCP server in `backend/mcp_server.py` works too, if you would rather give
the agent tools than a skill:

```bash
openclaw mcp add supabase-docs --command python --arg C:/path/to/supabase-ai-eval/backend/mcp_server.py
```

## Eval target: `openclaw_agent`

```bash
cd backend
python run_eval.py --target openclaw_agent --label "openclaw + supabase-docs skill"
```

The run is saved to the database and shows up on the dashboard under its own
"OpenClaw" button. The page still opens on the `supabase_docs` results.

It sends each `supabase_docs` question to `openclaw agent --json` and scores
the reply with the same judge. Every skill call is logged to
`openclaw/.trace/calls.jsonl`, and the judge scores grounding on the chunks the
agent actually received. A reply given without calling the skill scores 0 on
grounding, which is the point: it shows when a general agent answers from
memory instead of the corpus.

Needs the Gateway running (`openclaw gateway start`) with the skill loaded.
`OPENCLAW_BIN`, `OPENCLAW_AGENT` (default `main`) and `OPENCLAW_TIMEOUT`
(seconds, default 300) override the defaults.

Keep the Gateway on its default loopback bind. Its token gives full operator
access to the machine.
