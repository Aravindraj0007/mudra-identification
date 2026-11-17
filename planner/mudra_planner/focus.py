"""Deterministic choice of the mudras a weekly plan should focus on."""
from __future__ import annotations

from typing import Any

MAX_FOCUS = 5


def _struggle_count(info: dict[str, Any]) -> int:
    return sum(int(s.get("count", 0)) for s in info.get("struggles") or [])


def select_focus(learner: dict[str, Any], profile: dict[str, Any], catalog: dict[str, list[str]],
                 max_focus: int = MAX_FOCUS) -> list[dict[str, str]]:
    """Pick up to `max_focus` mudras, in priority order:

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

    review = [(m, "due for review") for m in learner.get("reviewDue") or []]
    learning = sorted(by_status.get("learning") or [], key=lambda m: -_struggle_count(mudras.get(m, {})))
    learning = [(m, "struggling: " + ", ".join(f"{s['finger']} {s['issue']}" for s in mudras[m]["struggles"])
                 if mudras.get(m, {}).get("struggles") else "currently learning") for m in learning]
    practiced = [(m, "practiced, close to mastery") for m in by_status.get("practiced") or []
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
    take(review, max_focus - reserve)
    take(learning, max_focus - reserve)
    take(practiced, max_focus - reserve)
    take(fresh, max_focus)
    return [{"name": n, "reason": r} for n, r in chosen]
