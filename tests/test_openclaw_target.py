"""
Unit tests for the openclaw_agent target: reply parsing, the skill-call trace,
and answer() with the openclaw CLI stubbed out. No OpenClaw install, no API calls.
Run with: pytest tests/
"""
import json
import os
import subprocess
import sys
import time

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from targets import openclaw_agent as oc  # noqa: E402
from targets import query_target  # noqa: E402


def _agent_json(visible=None, payloads=(), status="ok"):
    """Trimmed `openclaw agent --json` output, shape from OpenClaw 2026.12.6."""
    return json.dumps({
        "runId": "r1", "status": status, "summary": "completed",
        "result": {
            "payloads": [{"text": t, "mediaUrl": None} for t in payloads],
            "meta": {"finalAssistantVisibleText": visible},
        },
    })


def test_final_text_reads_visible_text():
    assert oc._final_text(_agent_json("Enable RLS [1]", ["Enable RLS [1]"])) == "Enable RLS [1]"


def test_final_text_falls_back_to_payloads():
    out = _agent_json(None, ["part one", "", "part two"])
    assert oc._final_text(out) == "part one\npart two"


def test_final_text_without_reply_raises():
    with pytest.raises(RuntimeError, match="no reply text"):
        oc._final_text(_agent_json("  "))


def test_final_text_failed_run_raises():
    with pytest.raises(RuntimeError, match="status 'error'"):
        oc._final_text(_agent_json("x", status="error"))


def test_calls_since_skips_old_and_broken_lines(tmp_path, monkeypatch):
    trace = tmp_path / "calls.jsonl"
    trace.write_text(
        json.dumps({"ts": 100.0, "sources": [{"content": "old"}]}) + "\n"
        + "not json\n"
        + json.dumps({"ts": 200.0, "sources": [{"content": "new"}]}) + "\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(oc, "TRACE", trace)
    calls = oc._calls_since(150.0)
    assert [c["sources"][0]["content"] for c in calls] == ["new"]


def test_calls_since_missing_trace_is_empty(tmp_path, monkeypatch):
    monkeypatch.setattr(oc, "TRACE", tmp_path / "absent.jsonl")
    assert oc._calls_since(0) == []


def _stub_run(stdout, returncode=0, write_trace=None):
    def run(cmd, **kwargs):
        if write_trace:
            write_trace()
        return subprocess.CompletedProcess(cmd, returncode, stdout=stdout, stderr="boom")
    return run


def test_answer_uses_chunks_the_skill_returned(tmp_path, monkeypatch):
    trace = tmp_path / "calls.jsonl"
    monkeypatch.setattr(oc, "TRACE", trace)
    monkeypatch.setenv("OPENCLAW_BIN", "openclaw")

    def skill_called():
        trace.write_text(json.dumps({
            "ts": time.time(),
            "sources": [{"content": "RLS chunk", "similarity": 0.69}],
        }) + "\n", encoding="utf-8")

    monkeypatch.setattr(oc.subprocess, "run", _stub_run(_agent_json("Enable RLS [1]"), write_trace=skill_called))
    r = oc.OpenClawAgentTarget().answer("How do I enable RLS?", "", 5)
    assert r.answer == "Enable RLS [1]"
    assert r.context == ["RLS chunk"]
    assert r.evidence == {"skill_calls": 1, "chunk_count": 1, "top_similarity": 0.69}


def test_answer_without_skill_call_has_no_context(tmp_path, monkeypatch):
    monkeypatch.setattr(oc, "TRACE", tmp_path / "calls.jsonl")
    monkeypatch.setenv("OPENCLAW_BIN", "openclaw")
    monkeypatch.setattr(oc.subprocess, "run", _stub_run(_agent_json("From memory")))
    r = oc.OpenClawAgentTarget().answer("q", "", 5)
    assert r.context == []
    assert r.evidence["skill_calls"] == 0
    assert r.evidence["top_similarity"] is None


def test_answer_raises_on_cli_failure(tmp_path, monkeypatch):
    monkeypatch.setattr(oc, "TRACE", tmp_path / "calls.jsonl")
    monkeypatch.setenv("OPENCLAW_BIN", "openclaw")
    monkeypatch.setattr(oc.subprocess, "run", _stub_run("", returncode=1))
    with pytest.raises(RuntimeError, match="exited 1: boom"):
        oc.OpenClawAgentTarget().answer("q", "", 5)


def test_openclaw_borrows_the_docs_query_set():
    assert query_target("openclaw_agent") == "supabase_docs"
    assert query_target("supabase_docs") == "supabase_docs"
