import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

SINGLE = ["Pataka", "Tripataka", "Ardhapataka", "Kartarimukha", "Mayura", "Arala", "Suchi", "Mushti"]
DOUBLE = ["Anjali", "Kapota", "Matsya"]


@pytest.fixture
def catalog():
    return {"single": list(SINGLE), "double": list(DOUBLE)}


@pytest.fixture
def learner():
    return {
        "byStatus": {
            "new": ["Ardhapataka", "Kartarimukha", "Mayura", "Anjali", "Kapota", "Matsya"],
            "seen": ["Arala"],
            "learning": ["Suchi", "Mushti"],
            "practiced": ["Tripataka"],
            "mastered": ["Pataka"],
        },
        "mudras": {
            "Suchi": {"struggles": [{"finger": "ring", "issue": "too straight", "count": 4}]},
            "Mushti": {"struggles": []},
            "Pataka": {"struggles": []},
            "Tripataka": {"struggles": []},
            "Arala": {"struggles": []},
        },
        "reviewDue": ["Pataka"],
    }


def good_plan(focus_names, minutes=10):
    """A valid 7-day plan covering all focus mudras."""
    days = []
    for d in range(7):
        name = focus_names[d % len(focus_names)]
        days.append({"day": d + 1, "note": "ok", "items": [{"activity": "flashcard", "mudras": [name], "minutes": minutes}]})
    days[6]["items"] = [{"activity": "quiz", "mudras": list(focus_names), "minutes": minutes}]
    return {"title": "Week", "summary": "Plan", "days": days}


class FakeDrafter:
    """Returns queued plans (or raises queued exceptions) and records every context it saw."""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, ctx):
        self.calls.append(ctx)
        nxt = self.responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt(ctx) if callable(nxt) else nxt
