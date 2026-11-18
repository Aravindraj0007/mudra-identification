"""Deterministic choice of the mudras a weekly plan should focus on."""
from __future__ import annotations

from typing import Any

MAX_FOCUS = 5


def _struggle_count(info: dict[str, Any]) -> int:
    total = 0
    for s in (info or {}).get("struggles") or []:
        try:
            total += int(s.get("count") or 0)
        except (AttributeError, TypeError, ValueError):
            continue
    return total


def select_focus(learner: dict[str, Any], profile: dict[str, Any], catalog: dict[str, list[str]],
                 max_focus: int = MAX_FOCUS) -> list[dict[str, str]]:
    """Pick up to `max_focus` mudras, in priority order:

    0. flagged by the live coach (quick cues did not fix it this week)
    1. due for review (practiced/mastered but untouched for a week)
    2. currently learning, most finger struggles first
    3. practiced (push towards mastery)
    4. new material suited to the level (seen before never-started); beginners get
       single-hand mudras only, advanced students also get double-hand mudras.

    At least one slot is kept for new material when any is available, so every
    week moves the student forward.
    """
    by_status = learner.get("byStatus") or {}
    mudras = learner.get("mudras") or {}
    single = list(catalog.get("single") or [])
    double = list(catalog.get("double") or [])
    level = (profile or {}).get("level") or "beginner"

    # Only catalog mudras can be planned (stale/renamed names would make every draft invalid)
    known = {m.lower(): m for m in single + double}

    def in_catalog(names):
        out = []
        for n in names or []:
            c = known.get(str(n).lower())
            if c and c not in out:
                out.append(c)
        return out

    def struggle_text(m):
        parts = [f"{s.get('finger', '?')} {s.get('issue', '')}".strip()
                 for s in (mudras.get(m) or {}).get("struggles") or [] if isinstance(s, dict)]
        return "struggling: " + ", ".join(parts) if parts else "currently learning"

    coach_reasons = {}
    for flag in learner.get("coachFlags") or []:
        if isinstance(flag, dict) and flag.get("name"):
            coach_reasons.setdefault(str(flag["name"]).lower(), str(flag.get("reason") or "flagged by the live coach")[:160])
    coached = [(m, coach_reasons[m.lower()]) for m in in_catalog([f.get("name") for f in learner.get("coachFlags") or []
                                                                  if isinstance(f, dict)])]

    review = [(m, "due for review") for m in in_catalog(learner.get("reviewDue"))]
    learning = sorted(in_catalog(by_status.get("learning")), key=lambda m: -_struggle_count(mudras.get(m, {})))
    learning = [(m, struggle_text(m)) for m in learning]
    practiced = [(m, "practiced, close to mastery") for m in in_catalog(by_status.get("practiced"))
                 if m not in dict(review)]

    allowed_new = single if level == "beginner" else single + double
    order = {name: i for i, name in enumerate(allowed_new)}
    fresh_pool = [m for m in (by_status.get("seen") or []) if m in order] + \
                 sorted([m for m in (by_status.get("new") or []) if m in order], key=lambda m: order[m])
    fresh = [(m, "seen in library, not practiced yet" if m in (by_status.get("seen") or []) else "new mudra")
             for m in fresh_pool]

    chosen: list[tuple[str, str]] = []
    seen_names: set[str] = set()

    def take(items, limit):
        for name, reason in items:
            if len(chosen) >= limit:
                return
            if name not in seen_names:
                chosen.append((name, reason))
                seen_names.add(name)

    reserve = 1 if fresh else 0
    take(coached, max_focus - reserve)
    take(review, max_focus - reserve)
    take(learning, max_focus - reserve)
    take(practiced, max_focus - reserve)
    take(fresh, max_focus)
    return [{"name": n, "reason": r} for n, r in chosen]
