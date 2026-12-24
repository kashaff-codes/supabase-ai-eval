"""Registry of systems the eval harness can score."""
from __future__ import annotations

from .apollo_explain import ApolloExplainTarget
from .base import EvalTarget, TargetResponse
from .cerebro_news import CerebroNewsTarget
from .openclaw_agent import OpenClawAgentTarget
from .supabase_docs import SupabaseDocsTarget

_TARGETS = {
    t.NAME: t for t in (SupabaseDocsTarget, CerebroNewsTarget, ApolloExplainTarget, OpenClawAgentTarget)
}

TARGET_NAMES = sorted(_TARGETS)


def query_target(name: str) -> str:
    """Whose eval_queries a target answers: its own unless it borrows a set."""
    return getattr(_TARGETS.get(name), "QUERY_TARGET", name)


def get_target(name: str) -> EvalTarget:
    try:
        return _TARGETS[name]()
    except KeyError:
        raise SystemExit(
            f"Unknown target {name!r}. Available: {', '.join(TARGET_NAMES)}"
        ) from None


__all__ = ["EvalTarget", "TargetResponse", "TARGET_NAMES", "get_target", "query_target"]
