"""Planner service API + JSON-lines protocol used by the Electron main process.

Request  (one JSON object per line on stdin):  {"id": 1, "method": "start", "params": {...}}
Response (one JSON object per line on stdout): {"id": 1, "ok": true, "result": {...}}
                                           or  {"id": 1, "ok": false, "error": "..."}
On startup the service prints {"event": "ready"}. Logs go to stderr only.

The Electron app stays the single writer of learner data: it sends the learner
summary with each `start` request and saves the approved plan itself.
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
from typing import Any, Callable, Optional

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.types import Command

from .graph import build_graph
from .llm import Drafter, make_gemini_drafter


class PlannerError(Exception):
    pass


class Planner:
    def __init__(self, db_path: str, drafter: Optional[Drafter]):
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.checkpointer = SqliteSaver(self.conn)
        self.app = build_graph(drafter, checkpointer=self.checkpointer)

    def close(self) -> None:
        self.conn.close()

    @staticmethod
    def _config(week_start: str) -> dict:
        if not isinstance(week_start, str) or not week_start:
            raise PlannerError("week_start is required")
        return {"configurable": {"thread_id": f"plan-{week_start}"}}

    def _describe(self, cfg: dict) -> dict[str, Any]:
        snap = self.app.get_state(cfg)
        values = snap.values or {}
        if snap.next and snap.interrupts:
            payload = snap.interrupts[0].value
            return {"status": "awaiting_approval", **payload}
        status = values.get("status")
        if status == "approved":
            return {"status": "approved", "plan": values.get("plan")}
        if status == "cancelled":
            return {"status": "cancelled"}
        return {"status": "none"}

    def start(self, params: dict[str, Any]) -> dict[str, Any]:
        cfg = self._config(params.get("week_start"))
        catalog = params.get("catalog") or {}
        if not catalog.get("single"):
            raise PlannerError("catalog.single is required")
        current = self._describe(cfg)
        # Never silently replace a pending or already approved plan; only an explicit restart does
        if current["status"] in ("awaiting_approval", "approved") and not params.get("restart"):
            return {**current, "resumed": True}

        self.checkpointer.delete_thread(cfg["configurable"]["thread_id"])
        minutes = int(params.get("minutes_per_day") or 15)
        self.app.invoke({
            "week_start": params["week_start"],
            "minutes_per_day": max(5, min(120, minutes)),
            "profile": params.get("profile") or {},
            "learner": params.get("learner") or {},
            "catalog": {"single": list(catalog.get("single") or []), "double": list(catalog.get("double") or [])},
        }, cfg)
        return self._describe(cfg)

    def resume(self, params: dict[str, Any]) -> dict[str, Any]:
        cfg = self._config(params.get("week_start"))
        if self._describe(cfg)["status"] != "awaiting_approval":
            raise PlannerError("No plan is waiting for approval")
        action = params.get("action")
        if action not in ("approve", "edit", "cancel"):
            raise PlannerError("action must be approve, edit or cancel")
        if action == "edit" and not str(params.get("feedback") or "").strip():
            raise PlannerError("feedback is required to edit the plan")
        self.app.invoke(Command(resume={"action": action, "feedback": params.get("feedback") or ""}), cfg)
        return self._describe(cfg)

    def get_state(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._describe(self._config(params.get("week_start")))


def handle(planner: Planner, request: Any) -> dict[str, Any]:
    if not isinstance(request, dict):
        return {"id": None, "ok": False, "error": "Request must be a JSON object"}
    rid = request.get("id")
    method = request.get("method")
    params = request.get("params") or {}
    if not isinstance(params, dict):
        return {"id": rid, "ok": False, "error": "params must be an object"}
    handlers: dict[str, Callable[[dict], Any]] = {
        "ping": lambda p: {"pong": True},
        "start": planner.start,
        "resume": planner.resume,
        "get_state": planner.get_state,
    }
    if method not in handlers:
        return {"id": rid, "ok": False, "error": f"Unknown method: {method}"}
    try:
        return {"id": rid, "ok": True, "result": handlers[method](params)}
    except PlannerError as e:
        return {"id": rid, "ok": False, "error": str(e)}
    except Exception as e:  # never crash the service on one bad request
        print(f"[planner] error in {method}: {e!r}", file=sys.stderr, flush=True)
        return {"id": rid, "ok": False, "error": f"Planner failed: {e}"}


def main() -> None:
    # Pipes default to the ANSI code page on Windows; the protocol is UTF-8
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    sys.stdout.reconfigure(encoding="utf-8")
    db_path = os.environ.get("PLANNER_DB") or os.path.join(os.getcwd(), "planner-checkpoints.sqlite")
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    model = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
    drafter = make_gemini_drafter(api_key, model) if api_key else None
    planner = Planner(db_path, drafter)
    print(f"[planner] ready (db={db_path}, llm={'gemini' if drafter else 'template only'})", file=sys.stderr, flush=True)
    print(json.dumps({"event": "ready"}), flush=True)
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                request = json.loads(line)
            except json.JSONDecodeError:
                print(json.dumps({"id": None, "ok": False, "error": "Invalid JSON"}), flush=True)
                continue
            try:
                response = handle(planner, request)
            except Exception as e:  # last line of defence: one bad request must not kill the service
                print(f"[planner] unhandled error: {e!r}", file=sys.stderr, flush=True)
                response = {"id": request.get("id") if isinstance(request, dict) else None,
                            "ok": False, "error": "Planner failed"}
            print(json.dumps(response), flush=True)
    finally:
        planner.close()
