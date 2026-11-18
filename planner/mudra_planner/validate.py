"""Deterministic checks on a drafted plan. The LLM proposes, this module disposes."""
from __future__ import annotations

from typing import Any

from . import ACTIVITIES

DAYS = 7
MIN_ACTIVE_DAYS = 5


def validate_plan(plan: Any, focus: list[dict[str, str]], catalog: dict[str, list[str]],
                  minutes_per_day: int) -> tuple[dict | None, list[str]]:
    """Return (canonicalised plan, errors). The plan is only usable when errors is empty.

    Rules: 7 days numbered 1-7; known activities; known mudra names (case-insensitive,
    rewritten to canonical spelling); camera practice ("ghost") only for single-hand
    mudras; each day within the time budget; at least 5 active days; every focus
    mudra appears at least once.
    """
    errors: list[str] = []
    if not isinstance(plan, dict) or not isinstance(plan.get("days"), list):
        return None, ["Plan must be an object with a 'days' list."]

    single = {m.lower(): m for m in catalog.get("single") or []}
    double = {m.lower(): m for m in catalog.get("double") or []}
    known = {**double, **single}

    days = plan["days"]
    if len(days) != DAYS:
        errors.append(f"Plan must have exactly {DAYS} days, got {len(days)}.")

    clean_days = []
    used: set[str] = set()
    active_days = 0
    for i, day in enumerate(days[:DAYS], start=1):
        if not isinstance(day, dict):
            errors.append(f"Day {i} is not an object.")
            continue
        items = day.get("items") or []
        if not isinstance(items, list):
            errors.append(f"Day {i}: 'items' must be a list.")
            items = []
        total = 0
        clean_items = []
        for item in items:
            if not isinstance(item, dict):
                errors.append(f"Day {i}: each item must be an object.")
                continue
            activity = str(item.get("activity", "")).lower()
            minutes = item.get("minutes")
            names = item.get("mudras") or []
            if activity not in ACTIVITIES:
                errors.append(f"Day {i}: unknown activity '{item.get('activity')}'. Use one of {', '.join(ACTIVITIES)}.")
                continue
            if isinstance(minutes, bool) or not isinstance(minutes, (int, float)) or int(minutes) < 1:
                errors.append(f"Day {i}: '{activity}' needs at least 1 whole minute.")
                continue
            if not isinstance(names, list):
                errors.append(f"Day {i}: 'mudras' for '{activity}' must be a list of names.")
                continue
            if not names:
                errors.append(f"Day {i}: '{activity}' has no mudras.")
                continue
            canon = []
            for n in names:
                c = known.get(str(n).strip().lower())
                if not c:
                    errors.append(f"Day {i}: unknown mudra '{n}'.")
                elif activity == "ghost" and c.lower() not in single:
                    errors.append(f"Day {i}: camera practice (ghost) only works for single-hand mudras, not '{c}'.")
                else:
                    canon.append(c)
            if canon:
                used.update(canon)
                total += int(minutes)
                clean_items.append({"activity": activity, "mudras": canon, "minutes": int(minutes)})
        if total > minutes_per_day:
            errors.append(f"Day {i}: {total} minutes exceeds the {minutes_per_day}-minute daily budget.")
        if clean_items:
            active_days += 1
        clean_days.append({"day": i, "note": str(day.get("note") or "")[:200], "items": clean_items})

    if active_days < MIN_ACTIVE_DAYS:
        errors.append(f"At least {MIN_ACTIVE_DAYS} days need activities (got {active_days}).")
    missing = [f["name"] for f in focus if f["name"] not in used]
    if missing:
        errors.append(f"Every focus mudra must appear at least once; missing: {', '.join(missing)}.")

    clean = {
        "title": str(plan.get("title") or "Weekly practice plan")[:80],
        "summary": str(plan.get("summary") or "")[:500],
        "days": clean_days,
    }
    return clean, errors
