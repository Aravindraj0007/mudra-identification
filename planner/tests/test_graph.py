import json

import pytest
from conftest import FakeDrafter, good_plan
from mudra_planner.service import Planner, PlannerError, handle

WEEK = "2026-11-16"


def start_params(learner, catalog, **extra):
    return {"week_start": WEEK, "minutes_per_day": 15, "profile": {"name": "Priya", "level": "beginner"},
            "learner": learner, "catalog": catalog, **extra}


def valid(ctx):
    return good_plan([f["name"] for f in ctx["focus"]])


@pytest.fixture
def db(tmp_path):
    return str(tmp_path / "cp.sqlite")


def test_good_draft_pauses_for_approval_then_finalises(db, learner, catalog):
    drafter = FakeDrafter(valid)
    p = Planner(db, drafter)
    r = p.start(start_params(learner, catalog))
    assert r["status"] == "awaiting_approval"
    assert r["source"] == "ai"
    assert [f["name"] for f in r["focus"]][:2] == ["Pataka", "Suchi"]
    assert drafter.calls[0]["profile"]["level"] == "beginner"

    done = p.resume({"week_start": WEEK, "action": "approve"})
    assert done["status"] == "approved"
    assert done["plan"]["week_start"] == WEEK
    assert len(done["plan"]["days"]) == 7


def test_invalid_draft_is_redrafted_with_errors(db, learner, catalog):
    bad = {"title": "x", "summary": "y", "days": []}
    drafter = FakeDrafter(bad, valid)
    r = Planner(db, drafter).start(start_params(learner, catalog))
    assert r["status"] == "awaiting_approval" and r["source"] == "ai"
    assert len(drafter.calls) == 2
    assert any("exactly 7 days" in e for e in drafter.calls[1]["errors"])


def test_two_failures_fall_back_to_template(db, learner, catalog):
    drafter = FakeDrafter(RuntimeError("quota"), {"days": []})
    r = Planner(db, drafter).start(start_params(learner, catalog))
    assert r["status"] == "awaiting_approval"
    assert r["source"] == "template"
    assert len(drafter.calls) == 2


def test_no_api_key_uses_template_without_llm(db, learner, catalog):
    r = Planner(db, None).start(start_params(learner, catalog))
    assert r["status"] == "awaiting_approval" and r["source"] == "template"


def test_edit_feedback_goes_to_the_next_draft(db, learner, catalog):
    drafter = FakeDrafter(valid, valid)
    p = Planner(db, drafter)
    p.start(start_params(learner, catalog))
    r = p.resume({"week_start": WEEK, "action": "edit", "feedback": "less quiz, more camera"})
    assert r["status"] == "awaiting_approval"
    assert drafter.calls[1]["feedback"] == "less quiz, more camera"


def test_cancel_saves_nothing(db, learner, catalog):
    p = Planner(db, FakeDrafter(valid))
    p.start(start_params(learner, catalog))
    assert p.resume({"week_start": WEEK, "action": "cancel"}) == {"status": "cancelled"}
    with pytest.raises(PlannerError):
        p.resume({"week_start": WEEK, "action": "approve"})


def test_pending_plan_survives_restart(db, learner, catalog):
    first = Planner(db, FakeDrafter(valid))
    pending = first.start(start_params(learner, catalog))
    first.close()  # app closed while the plan waits for approval

    second = Planner(db, FakeDrafter())  # new process; must not call the LLM again
    again = second.start(start_params(learner, catalog))
    assert again["resumed"] is True
    assert again["plan"] == pending["plan"]
    assert second.resume({"week_start": WEEK, "action": "approve"})["status"] == "approved"


def test_restart_flag_drafts_a_new_plan(db, learner, catalog):
    drafter = FakeDrafter(valid, valid)
    p = Planner(db, drafter)
    p.start(start_params(learner, catalog))
    r = p.start(start_params(learner, catalog, restart=True))
    assert r["status"] == "awaiting_approval" and "resumed" not in r
    assert len(drafter.calls) == 2


def test_resume_validation(db, learner, catalog):
    p = Planner(db, FakeDrafter(valid))
    with pytest.raises(PlannerError):
        p.resume({"week_start": WEEK, "action": "approve"})
    p.start(start_params(learner, catalog))
    with pytest.raises(PlannerError):
        p.resume({"week_start": WEEK, "action": "edit", "feedback": " "})
    with pytest.raises(PlannerError):
        p.resume({"week_start": WEEK, "action": "delete"})


def test_protocol_handler(db, learner, catalog):
    p = Planner(db, FakeDrafter(valid))
    assert handle(p, {"id": 1, "method": "ping"}) == {"id": 1, "ok": True, "result": {"pong": True}}
    assert handle(p, {"id": 2, "method": "nope"})["ok"] is False
    bad = handle(p, {"id": 3, "method": "start", "params": {"week_start": WEEK}})
    assert bad == {"id": 3, "ok": False, "error": "catalog.single is required"}
    res = handle(p, {"id": 4, "method": "start", "params": start_params(learner, catalog)})
    assert res["ok"] and res["result"]["status"] == "awaiting_approval"
    json.dumps(res)  # everything sent to Electron must be JSON-serialisable
    assert handle(p, {"id": 5, "method": "get_state", "params": {"week_start": WEEK}})["result"]["status"] == "awaiting_approval"


# ---- regression tests for review findings ----

def test_non_object_requests_do_not_crash(db):
    p = Planner(db, FakeDrafter())
    for bad in ([], 5, None, "x"):
        assert handle(p, bad) == {"id": None, "ok": False, "error": "Request must be a JSON object"}
    assert handle(p, {"id": 9, "method": "ping", "params": [1]})["ok"] is False


def test_start_does_not_overwrite_an_approved_plan(db, learner, catalog):
    drafter = FakeDrafter(valid)
    p = Planner(db, drafter)
    p.start(start_params(learner, catalog))
    approved = p.resume({"week_start": WEEK, "action": "approve"})
    again = p.start(start_params(learner, catalog))
    assert again["status"] == "approved" and again["resumed"] is True
    assert again["plan"] == approved["plan"]
    assert len(drafter.calls) == 1


def test_failed_edit_keeps_the_previous_plan(db, learner, catalog):
    drafter = FakeDrafter(valid, RuntimeError("quota"), RuntimeError("quota"))
    p = Planner(db, drafter)
    first = p.start(start_params(learner, catalog))
    r = p.resume({"week_start": WEEK, "action": "edit", "feedback": "more camera"})
    assert r["status"] == "awaiting_approval"
    assert r["plan"] == first["plan"], "student keeps their plan, not a generic template"
    assert r["source"] == "ai"
    assert "Could not apply your changes" in r["notice"]


def test_template_fallback_explains_why(db, learner, catalog):
    r = Planner(db, FakeDrafter(RuntimeError("quota exceeded"), RuntimeError("quota exceeded"))).start(
        start_params(learner, catalog))
    assert r["source"] == "template"
    assert "quota exceeded" in r["notice"]


def test_stale_learner_names_are_ignored(db, learner, catalog):
    learner["reviewDue"] = ["Renamed Mudra", "Pataka"]
    learner["byStatus"]["learning"] = ["Ghost Name", "suchi"]
    learner["mudras"]["Suchi"] = {"struggles": [{"finger": "ring"}, "bad"]}
    drafter = FakeDrafter(valid)
    r = Planner(db, drafter).start(start_params(learner, catalog))
    names = [f["name"] for f in r["focus"]]
    assert "Renamed Mudra" not in names and "Ghost Name" not in names
    assert names[:2] == ["Pataka", "Suchi"]
    assert r["source"] == "ai"
