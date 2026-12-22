"""
Target: an OpenClaw agent answering the Supabase-docs questions through the
supabase-docs skill in openclaw/skills/.

The docs RAG is scored directly by supabase_docs. This target asks the same
questions (QUERY_TARGET) of a general-purpose agent that has the RAG as one
skill among many, so the two runs show what the agent layer adds or loses:
does it call the skill, does it keep the grounded answer, or does it answer
from its own memory of Supabase instead.

The skill appends every call to openclaw/.trace/calls.jsonl. The calls made
during this query are the context the judge sees, so retrieval_relevance is
scored on the chunks the agent actually received rather than on its summary.
No skill call means no context, which the rubric scores as 0.

Needs a running OpenClaw Gateway with the skill loaded (see openclaw/README.md).
OPENCLAW_BIN, OPENCLAW_AGENT and OPENCLAW_TIMEOUT override the defaults.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import time
import uuid
from pathlib import Path

from .base import TargetResponse

REPO = Path(__file__).resolve().parents[2]
TRACE = REPO / "openclaw" / ".trace" / "calls.jsonl"
AGENT = os.environ.get("OPENCLAW_AGENT", "main")
TIMEOUT = int(os.environ.get("OPENCLAW_TIMEOUT", "300"))


def _openclaw_bin() -> str:
    found = os.environ.get("OPENCLAW_BIN") or shutil.which("openclaw")
    if not found:
        raise RuntimeError("openclaw not found: put it on PATH or set OPENCLAW_BIN")
    return found


def _final_text(stdout: str) -> str:
    """The agent's reply from `openclaw agent --json` output.

    Shape, as observed on OpenClaw 2026.12.6:
        {"status": "ok", "result": {"payloads": [{"text": ...}],
                                    "meta": {"finalAssistantVisibleText": ...}}}
    """
    data = json.loads(stdout)
    if data.get("status") not in (None, "ok"):
        raise RuntimeError(f"openclaw run status {data.get('status')!r}: {data.get('summary')}")
    result = data.get("result") or {}
    visible = (result.get("meta") or {}).get("finalAssistantVisibleText")
    if isinstance(visible, str) and visible.strip():
        return visible
    payloads = result.get("payloads") or []
    texts = [p.get("text") or "" for p in payloads if isinstance(p, dict)]
    if any(texts):
        return "\n".join(t for t in texts if t)
    raise RuntimeError(f"no reply text in openclaw output: {stdout[:300]}")


def _calls_since(start: float) -> list[dict]:
    if not TRACE.exists():
        return []
    calls = []
    with TRACE.open(encoding="utf-8") as f:
        for line in f:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if row.get("ts", 0) >= start:
                calls.append(row)
    return calls


class OpenClawAgentTarget:
    NAME = "openclaw_agent"
    QUERY_TARGET = "supabase_docs"
    RUBRIC = """1. retrieval_relevance: Did the agent ground its answer in the Supabase docs corpus? Judge the chunks the supabase-docs skill returned (the context). If there is no context, the agent never used the skill: score 0.
2. answer_accuracy: Does the agent's final answer correctly address the question based on the expected facts? Penalise claims the context does not support."""

    def answer(self, query: str, expected: str, k: int) -> TargetResponse:
        start = time.time()
        prompt = (
            "Answer this Supabase question using the supabase-docs skill "
            f"(k={k}). Question: {query}"
        )
        proc = subprocess.run(
            [
                _openclaw_bin(), "agent",
                "--agent", AGENT,
                "--session-id", f"eval-{uuid.uuid4().hex[:12]}",
                "--message", prompt,
                "--json",
                "--timeout", str(TIMEOUT),
            ],
            capture_output=True, text=True, encoding="utf-8",
            timeout=TIMEOUT + 30,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"openclaw agent exited {proc.returncode}: {proc.stderr.strip()[-500:]}"
            )
        reply = _final_text(proc.stdout)
        calls = _calls_since(start)
        chunks = [s for c in calls for s in c.get("sources", [])]
        return TargetResponse(
            answer=reply,
            latency_ms=int((time.time() - start) * 1000),
            context=[c["content"] for c in chunks],
            evidence={
                "skill_calls": len(calls),
                "chunk_count": len(chunks),
                "top_similarity": max((c["similarity"] for c in chunks), default=None),
            },
        )
