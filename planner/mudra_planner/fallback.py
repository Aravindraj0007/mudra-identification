"""Template plan used when the LLM is unavailable or keeps producing invalid plans."""
from __future__ import annotations


def fallback_plan(focus: list[dict[str, str]], catalog: dict[str, list[str]], minutes_per_day: int) -> dict:
    """A simple, always-valid rotation over the focus mudras."""
    single = set(catalog.get("single") or [])
    names = [f["name"] for f in focus] or (list(catalog.get("single") or [])[:3])
    budget = max(5, minutes_per_day)
    days = []
    for d in range(7):
        a = names[d % len(names)]
        b = names[(d + 1) % len(names)]
        if d == 6:  # end of week: recognition check across everything
            items = [{"activity": "quiz", "mudras": names, "minutes": min(budget, 10)}]
            note = "Weekly check: quiz on all focus mudras."
        else:
            main = "ghost" if a in single else "flashcard"
            first = max(1, budget * 2 // 3)
            items = [{"activity": main, "mudras": [a], "minutes": first}]
            if budget - first >= 2:
                items.append({"activity": "flashcard", "mudras": [b] if b != a else [a], "minutes": budget - first})
            note = f"Focus on {a}."
        days.append({"day": d + 1, "note": note, "items": items})
    return {
        "title": "Your weekly practice plan",
        "summary": "A steady rotation over your focus mudras with a quiz at the end of the week.",
        "days": days,
    }
