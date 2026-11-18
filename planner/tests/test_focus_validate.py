from conftest import good_plan
from mudra_planner.fallback import fallback_plan
from mudra_planner.focus import select_focus
from mudra_planner.validate import validate_plan


def names(focus):
    return [f["name"] for f in focus]


def test_focus_priority_order(learner, catalog):
    focus = select_focus(learner, {"level": "beginner"}, catalog)
    # review due -> learning (most struggles first) -> practiced -> new material
    assert names(focus) == ["Pataka", "Suchi", "Mushti", "Tripataka", "Arala"]
    assert "ring too straight" in focus[1]["reason"]


def test_focus_keeps_a_slot_for_new_material(learner, catalog):
    learner["byStatus"]["learning"] = ["Suchi", "Mushti", "Tripataka", "Kartarimukha", "Mayura"]
    focus = select_focus(learner, {"level": "beginner"}, catalog)
    assert len(focus) == 5
    assert focus[-1]["name"] == "Arala"  # seen-but-unpracticed beats nothing new


def test_beginners_get_single_hand_only(catalog):
    learner = {"byStatus": {"new": catalog["single"] + catalog["double"]}, "mudras": {}, "reviewDue": []}
    beginner = names(select_focus(learner, {"level": "beginner"}, catalog))
    assert all(n in catalog["single"] for n in beginner)
    learner["byStatus"]["new"] = ["Anjali"]
    assert names(select_focus(learner, {"level": "advanced"}, catalog)) == ["Anjali"]
    assert names(select_focus(learner, {"level": "beginner"}, catalog)) == []


def test_valid_plan_is_canonicalised(catalog):
    focus = [{"name": "Suchi", "reason": "x"}, {"name": "Pataka", "reason": "y"}]
    plan = good_plan(["suchi", "PATAKA"])
    clean, errors = validate_plan(plan, focus, catalog, 15)
    assert errors == []
    assert clean["days"][0]["items"][0]["mudras"] == ["Suchi"]


def test_validation_catches_each_rule(catalog):
    focus = [{"name": "Suchi", "reason": "x"}, {"name": "Mayura", "reason": "y"}]
    plan = good_plan(["Suchi"], minutes=10)
    plan["days"][0]["items"].append({"activity": "ghost", "mudras": ["Anjali"], "minutes": 3})
    plan["days"][1]["items"].append({"activity": "dance", "mudras": ["Suchi"], "minutes": 3})
    plan["days"][2]["items"].append({"activity": "quiz", "mudras": ["Blah"], "minutes": 3})
    plan["days"][3]["items"][0]["minutes"] = 40
    _, errors = validate_plan(plan, focus, catalog, 15)
    text = " | ".join(errors)
    assert "only works for single-hand" in text
    assert "unknown activity 'dance'" in text
    assert "unknown mudra 'Blah'" in text
    assert "exceeds the 15-minute" in text
    assert "missing: Mayura" in text


def test_validation_rejects_bad_shapes(catalog):
    assert validate_plan(None, [], catalog, 10)[1]
    plan = good_plan(["Suchi"])
    plan["days"] = plan["days"][:3]
    errors = validate_plan(plan, [], catalog, 10)[1]
    assert any("exactly 7 days" in e for e in errors)
    assert any("At least 5 days" in e for e in errors)


def test_fallback_plan_is_always_valid(learner, catalog):
    for level in ("beginner", "advanced"):
        focus = select_focus(learner, {"level": level}, catalog)
        for budget in (5, 15, 60):
            _, errors = validate_plan(fallback_plan(focus, catalog, budget), focus, catalog, budget)
            assert errors == [], (level, budget, errors)


def test_validator_survives_malformed_items(catalog):
    focus = [{"name": "Suchi", "reason": "x"}]
    plan = good_plan(["Suchi"])
    plan["days"][0]["items"] = ["not an object"]
    plan["days"][1]["items"] = [{"activity": "quiz", "mudras": "Suchi", "minutes": 5}]
    plan["days"][2]["items"] = [{"activity": "quiz", "mudras": ["Suchi"], "minutes": 0.5}]
    plan["days"][3]["items"] = [{"activity": "quiz", "mudras": ["Suchi"], "minutes": True}]
    plan["days"][4]["items"] = "nope"
    _, errors = validate_plan(plan, focus, catalog, 15)
    text = " | ".join(errors)
    assert "each item must be an object" in text
    assert "must be a list of names" in text
    assert text.count("at least 1 whole minute") == 2
    assert "'items' must be a list" in text


def test_coach_flagged_mudras_come_first(learner, catalog):
    learner = {**learner, "coachFlags": [
        {"name": "pataka", "reason": "live coach: ring too bent; quick cues did not help (2x)"},
        {"name": "NotAMudra", "reason": "stale"},
        "garbage",
    ]}
    focus = select_focus(learner, {"level": "beginner"}, catalog)
    assert focus[0] == {"name": "Pataka", "reason": "live coach: ring too bent; quick cues did not help (2x)"}
    assert "NotAMudra" not in names(focus)
    assert len(focus) <= 5
