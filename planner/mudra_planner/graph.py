"""LangGraph workflow for the weekly practice plan.

    START -> select_focus -> draft -> validate --ok--------------> review (interrupt)
                               ^          |--errors, retries left--^ |   |
                               |          '--retries used up -> fallback -> review
                               '------------ edit (student feedback) ----'
    review --approve--> finalize -> END
    review --cancel---> END

Only `draft` uses the LLM; every other node is deterministic. `review` pauses the
graph with interrupt() until the student approves, edits or cancels; with a
checkpointer the pause survives app restarts.
"""
from __future__ import annotations

import sys
from typing import Any, Literal, Optional, TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from .fallback import fallback_plan
from .focus import select_focus
from .llm import Drafter
from .validate import validate_plan

MAX_DRAFTS = 2


class PlanState(TypedDict, total=False):
    # inputs (from the Electron app)
    week_start: str
    minutes_per_day: int
    profile: dict[str, Any]
    learner: dict[str, Any]
    catalog: dict[str, list[str]]
    # working state
    focus: list[dict[str, str]]
    draft: Optional[dict[str, Any]]
    errors: list[str]
    attempts: int
    feedback: str
    source: Literal["ai", "template"]
    previous_draft: Optional[dict[str, Any]]   # plan shown before an edit request
    previous_source: str
    notice: str                                # why the shown plan is not a fresh AI draft
    # outputs
    plan: Optional[dict[str, Any]]
    status: Literal["drafting", "awaiting_approval", "approved", "cancelled"]


def build_graph(drafter: Optional[Drafter], checkpointer=None):
    """`drafter` is None when no API key is configured: the template plan is used."""

    def select_focus_node(state: PlanState) -> dict:
        focus = select_focus(state.get("learner") or {}, state.get("profile") or {}, state["catalog"])
        return {"focus": focus, "attempts": 0, "errors": [], "feedback": "", "status": "drafting"}

    def draft_node(state: PlanState) -> dict:
        attempts = state.get("attempts", 0) + 1
        if drafter is None:
            return {"draft": None, "attempts": MAX_DRAFTS, "errors": ["No API key configured."]}
        try:
            draft = drafter({
                "profile": state.get("profile") or {},
                "minutes_per_day": state["minutes_per_day"],
                "focus": state["focus"],
                "catalog": state["catalog"],
                "errors": state.get("errors") or [],
                "feedback": state.get("feedback") or "",
            })
            return {"draft": draft, "attempts": attempts}
        except Exception as e:  # network / quota / schema problems -> counts as a failed draft
            print(f"[planner] draft attempt {attempts} failed: {e!r}", file=sys.stderr, flush=True)
            return {"draft": None, "attempts": attempts, "errors": [f"Drafting failed: {e}"]}

    def validate_node(state: PlanState) -> dict:
        if state.get("draft") is None:
            return {}
        clean, errors = validate_plan(state["draft"], state["focus"], state["catalog"], state["minutes_per_day"])
        update = {"draft": clean, "errors": errors, "source": "ai"}
        if not errors:
            update.update({"notice": "", "previous_draft": None})
        return update

    def route_after_validate(state: PlanState) -> str:
        if state.get("draft") is not None and not state.get("errors"):
            return "review"
        return "draft" if state.get("attempts", 0) < MAX_DRAFTS else "fallback"

    def fallback_node(state: PlanState) -> dict:
        reason = "; ".join(state.get("errors") or [])[:300] or "the AI draft was not usable"
        if state.get("previous_draft"):
            # An edit round failed: keep the plan the student already had instead of a generic template
            return {"draft": state["previous_draft"], "source": state.get("previous_source") or "ai",
                    "previous_draft": None,
                    "notice": f"Could not apply your changes ({reason}). Showing your previous plan."}
        plan = fallback_plan(state["focus"], state["catalog"], state["minutes_per_day"])
        return {"draft": plan, "source": "template", "notice": f"AI drafting unavailable: {reason}"}

    def review_node(state: PlanState) -> dict:
        decision = interrupt({
            "plan": state["draft"],
            "focus": state["focus"],
            "source": state.get("source", "ai"),
            "notice": state.get("notice") or "",
            "week_start": state.get("week_start"),
        })
        action = (decision or {}).get("action")
        if action == "approve":
            return {"status": "approved"}
        if action == "edit":
            # Student feedback starts a fresh round of drafting; remember the current plan as a fallback
            return {"status": "drafting", "feedback": str((decision or {}).get("feedback") or "")[:500],
                    "attempts": 0, "errors": [], "previous_draft": state["draft"],
                    "previous_source": state.get("source", "ai")}
        return {"status": "cancelled"}

    def route_after_review(state: PlanState) -> str:
        return {"approved": "finalize", "drafting": "draft"}.get(state.get("status"), END)

    def finalize_node(state: PlanState) -> dict:
        plan = dict(state["draft"])
        plan.update({"week_start": state.get("week_start"), "minutes_per_day": state["minutes_per_day"],
                     "focus": state["focus"], "source": state.get("source", "ai")})
        return {"plan": plan}

    g = StateGraph(PlanState)
    g.add_node("select_focus", select_focus_node)
    g.add_node("draft", draft_node)
    g.add_node("validate", validate_node)
    g.add_node("fallback", fallback_node)
    g.add_node("review", review_node)
    g.add_node("finalize", finalize_node)

    g.add_edge(START, "select_focus")
    g.add_edge("select_focus", "draft")
    g.add_edge("draft", "validate")
    g.add_conditional_edges("validate", route_after_validate, ["review", "draft", "fallback"])
    g.add_edge("fallback", "review")
    g.add_conditional_edges("review", route_after_review, ["finalize", "draft", END])
    g.add_edge("finalize", END)
    return g.compile(checkpointer=checkpointer)
