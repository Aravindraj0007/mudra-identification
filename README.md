# Mudra Academy

A desktop app (Electron) for learning Bharatanatyam hand gestures (mudras). It
recognises mudras from the webcam and teaches them through three AI agents that
share one memory of the student.

## Agents

| Agent | Runs when | How it works |
|---|---|---|
| **Tutor** (StarLight chat) | The student asks something | Gemini function-calling loop with 11 tools: look up or compare mudras, read progress, open practice, give live finger feedback, start quizzes, plan the week, save notes. |
| **Coach** | Automatically, during ghost-mode practice | Watches about 4 frames a second, spots patterns (a finger that stays wrong, turning into another mudra, being stuck), picks a teaching strategy and shows a short cue. It then checks the next frames to see whether the cue helped. |
| **Planner** | The student asks for a weekly plan, or the Coach offers one | Python LangGraph graph: select focus → draft (Gemini, structured output) → validate → retry or fall back → wait for the student's approval (`interrupt`). Checkpoints are stored in SQLite. |

### Shared learner memory

Everything is stored in `progress.json` in the app's user-data folder: attempts,
activity on every page, quizzes, finger struggles, profile, approved plans and
the Coach's cues with their verified outcomes.

- The **Tutor** receives a fresh snapshot of this memory with every message, including what the Coach saw this week and which explanations did not work.
- The **Planner** gets mudras that the Coach could not fix with quick cues as its first priority.

### The Coach loop (`electron/coach/`)

```
frames, attempts ──> detectors.js ──> trigger (finger_fix, confusion, stuck, repeated_failure, breakthrough)
                                         │  policy: mute switch, per-problem cooldown, 15 s gap, 20 per hour
                                         ▼
                     decide.js ──> strategy + one-line cue
                                   Gemini JSON (strategy limited to an allowed list for the trigger);
                                   rules when offline. Skips strategies that already failed for this problem.
                                         ▼
                     on-screen nudge ──> buttons: "Ask StarLight" (hands the question to the Tutor),
                                         "Rework my plan" (asks the Planner)
                                         ▼
                     verify: next ~45 s of frames ──> helped / not_helped / unknown (stored)
                                         ▼
                     2 cues that did not help for one mudra in 7 days ──> offer a new weekly plan
```

The LLM chooses only the wording and the teaching strategy. The buttons a cue
offers are fixed for each trigger type, and the main process accepts only an
action that the cue actually offered.

## Evals and tracing

**Tracing** (`electron/tracing/`): every Tutor turn, Coach decision and Planner
call is written as one JSON line, with its model and tool steps, latency, tokens
and errors. Files are `userData/traces/YYYY-MM-DD.jsonl`, kept for 14 days and
stored only on this computer. The **Agent insights** page (link in the chat
settings) shows latency p50/p95, error rate, tool use and how often each Coach
strategy actually helped.

**Evals** (`evals/`):

| Suite | What it checks | How it runs |
|---|---|---|
| Coach scenarios | 13 scripted camera sessions through the real Coach. 7 must stay quiet (correct form, a short glitch, hand out of frame, thumb only, browsing, muted) and 6 must cue with the right finger, outcome and escalation. | Offline, part of `npm test` (CI gate) |
| Tutor cases | 27 messages with seeded student state, run against the real tools: grounding, actions, live feedback, personalisation, planning, safety. Graders check tool calls, arguments, navigation and reply rules. Optional LLM judge (grounded / personalised / rubric, 1-5). Reports pass@k and pass^k with `--repeat`. | `npm run eval:live` (needs `GEMINI_API_KEY`, uses API calls) |
| Coach cues | Real Gemini cues for 7 triggers. Graded on allowed strategy, length, naming the finger, correct direction (never "bend more" for a bent finger) and avoiding a strategy that already failed. | `npm run eval:live` |

Reports are written to `evals/reports/` (JSON and Markdown).

## Run

```bash
npm install
npm run dev
```

To use the AI features, add a Gemini API key from the chat settings (gear icon),
or set `GEMINI_API_KEY`. Without a key, the Coach still works using its rules.

Optional weekly planner (Python 3.11+):

```bash
python -m venv planner/.venv
planner/.venv/Scripts/pip install -r planner/requirements.txt   # Windows
```

## Tests

```bash
npm test               # Node: agents, coach (incl. scenario evals), tracing, store, tools, planner client, camera
npm run eval           # Coach scenario report (offline)
npm run eval:live      # + Tutor cases, live Coach cues and LLM judge (GEMINI_API_KEY)
npm run test:planner   # Python: LangGraph planner
```
