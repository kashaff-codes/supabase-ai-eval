"""
ask.py
Command-line entry point for the OpenClaw supabase-docs skill.

    python ask.py "How do I enable Row Level Security on a table?"
    python ask.py --search "auth.uid()" --k 3

Prints one JSON object on stdout:
    {"answer": "...", "sources": [{"document_id": ..., "similarity": ..., "content": ...}]}
--search skips generation and returns only the sources, using hybrid
(vector + keyword) retrieval so exact identifiers like auth.uid() rank.

The skill folder is loaded in place (skills.load.extraDirs), so the repo's
backend/ is four levels up. SUPABASE_AI_EVAL_DIR overrides that when the skill
has been copied somewhere else.

Each call also appends one line to openclaw/.trace/calls.jsonl, so the
openclaw_agent eval target can show the judge exactly which chunks the agent
saw, not just the agent's own summary of them.
"""
import argparse
import contextlib
import io
import json
import os
import sys
import time
from pathlib import Path

REPO = Path(os.environ.get("SUPABASE_AI_EVAL_DIR") or Path(__file__).resolve().parents[4])

# OpenClaw runs `python` from PATH, which is rarely the interpreter that has
# the backend's dependencies. Hand off to the repo's .venv when there is one.
_venv = REPO / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
if _venv.exists() and Path(sys.prefix).resolve() != (REPO / ".venv").resolve():
    import subprocess
    sys.exit(subprocess.call([str(_venv), __file__, *sys.argv[1:]]))

sys.path.insert(0, str(REPO / "backend"))
TRACE = REPO / "openclaw" / ".trace" / "calls.jsonl"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("query")
    parser.add_argument("--k", type=int, default=5)
    parser.add_argument("--search", action="store_true", help="Retrieval only, no generated answer")
    args = parser.parse_args()

    # The backend prints progress; stdout must stay a single JSON document.
    with contextlib.redirect_stdout(io.StringIO()):
        import config  # noqa: F401 - loads the repo-root .env
        from rag_agent import answer_query
        from retriever import retrieve_hybrid

        if args.search:
            chunks, answer = retrieve_hybrid(args.query, k=args.k), None
        else:
            result = answer_query(args.query, k=args.k)
            chunks, answer = result["retrieved_chunks"], result["answer"]

    sources = [
        {
            "document_id": c.get("document_id"),
            "similarity": round(c["similarity"], 3),
            "content": c["content"],
        }
        for c in chunks
    ]
    out = {"answer": answer, "sources": sources}

    TRACE.parent.mkdir(parents=True, exist_ok=True)
    with TRACE.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"ts": time.time(), "query": args.query, **out}) + "\n")

    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
