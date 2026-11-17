"""Gemini plan drafter (structured output via langchain-google-genai).

The graph only depends on the `Drafter` callable signature, so tests inject a fake.
"""
from __future__ import annotations

import json
from typing import Any, Callable, Literal

from pydantic import BaseModel, Field

Drafter = Callable[[dict[str, Any]], dict[str, Any]]


class PlanItem(BaseModel):
    activity: Literal["ghost", "quiz", "flashcard", "sequence", "library"] = Field(
        description="ghost = camera practice (single-hand only), quiz, flashcard, sequence = ordering game, library = read")
    mudras: list[str] = Field(description="Exact mudra names from the catalog")
    minutes: int = Field(ge=1, le=120)


class DayPlan(BaseModel):
    day: int = Field(ge=1, le=7)
    note: str = Field(description="One short, encouraging sentence for the day")
    items: list[PlanItem]


class WeekPlan(BaseModel):
    title: str
    summary: str = Field(description="2-3 sentences explaining why these mudras this week")
    days: list[DayPlan] = Field(min_length=7, max_length=7)


SYSTEM = """You design 7-day Bharatanatyam mudra practice plans for one student.
Rules:
- Use ONLY mudra names from the catalog, spelled exactly.
- "ghost" (camera practice) is only for single-hand mudras.
- Each day's total minutes must not exceed the daily budget.
- At least 5 days must have activities; a lighter or rest day is fine.
- Every focus mudra must appear at least once; give struggling and review mudras more camera time.
- Mix doing (ghost) with recognising (flashcard, quiz, sequence); end the week with a quiz.
- Match the student's level: beginners get short, simple sessions."""


def build_prompt(ctx: dict[str, Any]) -> str:
    parts = [
        f"Student profile: {json.dumps(ctx.get('profile') or {})}",
        f"Daily budget: {ctx['minutes_per_day']} minutes",
        "Focus mudras (with reasons): " + "; ".join(f"{f['name']} ({f['reason']})" for f in ctx["focus"]),
        f"Single-hand catalog: {', '.join(ctx['catalog'].get('single') or [])}",
        f"Double-hand catalog: {', '.join(ctx['catalog'].get('double') or [])}",
    ]
    if ctx.get("errors"):
        parts.append("Your previous draft was rejected. Fix ALL of these problems:\n- " + "\n- ".join(ctx["errors"]))
    if ctx.get("feedback"):
        parts.append(f"The student asked for these changes: {ctx['feedback']}")
    return "\n".join(parts)


def make_gemini_drafter(api_key: str, model: str = "gemini-2.5-flash") -> Drafter:
    from langchain_google_genai import ChatGoogleGenerativeAI  # imported lazily: heavy

    llm = ChatGoogleGenerativeAI(model=model, google_api_key=api_key, temperature=0.4,
                                 timeout=45, max_retries=1)
    structured = llm.with_structured_output(WeekPlan)

    def draft(ctx: dict[str, Any]) -> dict[str, Any]:
        result = structured.invoke([("system", SYSTEM), ("human", build_prompt(ctx))])
        return result.model_dump() if isinstance(result, BaseModel) else dict(result)

    return draft
