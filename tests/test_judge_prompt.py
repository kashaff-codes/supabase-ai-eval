"""
The judge has to see what the system saw. A passage cut short makes a correct,
cited detail look invented. No API calls.
Run with: pytest tests/
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

import run_eval  # noqa: E402
from targets.base import TargetResponse  # noqa: E402


def _prompt(context):
    response = TargetResponse(answer="Use <-> [2]", latency_ms=1, context=context)
    return run_eval.build_judge_prompt("q", "expected", response, "rubric")


def test_judge_sees_whole_passages():
    long_passage = "x" * 1000 + " <-> is Euclidean distance"
    prompt = _prompt(["short", long_passage])
    assert "[1] short" in prompt
    assert f"[2] {long_passage}" in prompt


def test_no_context_is_stated():
    assert "(none)" in _prompt([])
