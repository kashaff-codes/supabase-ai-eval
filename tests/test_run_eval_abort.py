"""
run_eval stops after repeated infrastructure errors instead of scoring an
outage. Everything outside the loop is stubbed: no network, no database.
Run with: pytest tests/
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

import run_eval  # noqa: E402


class _DownTarget:
    NAME = "supabase_docs"
    RUBRIC = ""
    calls = 0

    def answer(self, query, expected, k):
        _DownTarget.calls += 1
        raise ConnectionError("connection refused")


def test_repeated_infra_errors_abort_the_run(monkeypatch, capsys):
    _DownTarget.calls = 0
    finished = []
    queries = [{"id": i, "query": f"q{i}", "expected_answer": ""} for i in range(8)]
    monkeypatch.setattr(run_eval, "get_target", lambda name: _DownTarget())
    monkeypatch.setattr(run_eval, "get_supabase_client", lambda: None)
    monkeypatch.setattr(run_eval, "load_eval_queries", lambda client, target: queries)
    monkeypatch.setattr(run_eval, "_corpus_problem", lambda client, target: None)
    monkeypatch.setattr(run_eval, "create_eval_run", lambda client, label, target: "run-1")
    monkeypatch.setattr(run_eval, "finish_eval_run", lambda client, run_id: finished.append(run_id))
    monkeypatch.setattr(run_eval, "classify_error", lambda exc: "infra")

    assert run_eval.run_eval("t", 5, "supabase_docs") == 1
    assert _DownTarget.calls == run_eval.MAX_CONSECUTIVE_ERRORS
    assert finished == ["run-1"]
    assert "Aborting: 3 consecutive" in capsys.readouterr().out
