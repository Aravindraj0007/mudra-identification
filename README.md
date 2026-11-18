# Mudra Academy

A desktop app (Electron) for learning Bharatanatyam hand gestures (*mudras*).
It recognises mudras from the webcam in real time and teaches them through
three AI agents that share one memory of the student:

- **Tutor:** a chat agent that answers questions and acts in the app.
- **Coach:** watches practice and steps in on its own.
- **Planner:** a LangGraph workflow that drafts a weekly plan for the student to approve.

Every agent run is traced locally and measured by an eval suite.

---

## Contents

- [Features](#features)
- [AI agents](#ai-agents)
- [Evals and tracing](#evals-and-tracing)
- [Architecture](#architecture)
- [Security and privacy](#security-and-privacy)
- [Project structure](#project-structure)
- [Setup and run](#setup-and-run)
- [Tests](#tests)
- [Build](#build)
- [What has been built](#what-has-been-built)
- [Known limitations and next steps](#known-limitations-and-next-steps)

---

## Features

### Mudra recognition
| Mode | How it works |
|---|---|
| **Single-hand** (28 Asamyukta Hasta mudras) | MediaPipe Hands gives 21 landmarks per frame. Two methods are combined: geometric rules for strict checks, and a Random Forest classifier (ONNX Runtime Web, 17 features) run in the page. A finite-state machine smooths the output so the label doesn't flicker. |
| **Two-hand** (Samyukta Hasta) | A YOLOv8 model (`ml/models/final.pt`, 16 classes) runs in a Python child process (`ml/mudra_inference.py`) that the main process manages. Frames are passed as validated JPEG data URLs with start and per-frame timeouts. |

### Practice
- **Live detection:** names the mudra you are showing, with confidence.
- **Ghost mode:** practise a target mudra over a see-through reference image. A hold-to-match bar counts a success, and the live Coach gives feedback.
- **Choosing a camera:** a *Camera* dropdown on live, ghost and two-hand detection.
  - Works with built-in, USB and phone-as-webcam cameras.
  - Remembers your choice and updates when a camera is plugged in.
  - Falls back to the default camera if the saved one is missing.

### Learning
- **Library:** all single-hand mudras with meaning, usage and images.
- **Games:** quiz, flashcards and sequence ordering.

All activity is recorded in the learner model (see below).

---

## AI agents

| Agent | Runs when | How it works |
|---|---|---|
| **Tutor** ("StarLight" chat) | The student asks something | A Gemini function-calling loop written by hand in the Electron main process, with **11 tools**: `lookup_mudra`, `compare_mudras`, `get_user_progress`, `update_profile`, `start_detection`, `get_live_feedback`, `start_quiz`, `plan_practice`, `review_plan`, `get_today_session`, `save_session_notes`. Each turn it receives a fresh snapshot of the student. |
| **Coach** | Automatically, during ghost-mode practice | It notices problems in the live frames, picks a teaching strategy, shows a short cue, then **checks** whether the cue helped. If cues keep failing, it offers a new weekly plan. |
| **Planner** | The student asks for a weekly plan, or the Coach offers one | A Python **LangGraph** `StateGraph` with these steps: select focus → draft (Gemini, structured Pydantic output) → validate → retry or use a fallback template → **wait for the student's approval** (`interrupt()` / `Command(resume=…)`). Checkpoints are kept with `SqliteSaver`. It runs as a JSON-lines stdio service. |

### Shared learner memory

`progress.json` (in the app's user-data folder) is the one store all three agents use:

- camera attempts and activity on every page;
- quiz results and finger struggles;
- profile: name, level, goals, language;
- session notes;
- approved weekly plans;
- the Coach's cues with their verified outcomes.

From these records, a **learner model** gives each mudra a status: `new → seen → learning → practiced → mastered`. A mudra is due for review after 7 days without practice. The model also tracks recurring finger problems.

- The **Tutor** gets this as a short "student snapshot" in every turn. It includes what the Coach saw this week and which explanations did *not* work.
- The **Planner** focuses first on mudras that the Coach couldn't fix with quick cues, then on mudras due for review, being learned, close to mastery, and finally new ones.

### Coach loop (`electron/coach/`)

```
frames (~4/s), attempts
        │
        ▼
detectors.js ──> trigger: finger_fix · confusion · stuck · repeated_failure · breakthrough
        │        only if the problem is in ≥60% of the last 8 s AND still there in the latest second
        │        policy: mute switch, cooldown per problem, at least 15 s between cues, at most 20 per hour
        ▼
decide.js ──> strategy + one-line cue
        │     Gemini JSON output, strategy limited to an allowed list for the trigger;
        │     built-in rules when offline. Skips strategies that already failed for this problem.
        ▼
on-screen cue ──> "Ask StarLight" (hands a question to the Tutor) · "Rework my plan" (Planner) · Mute
        │
        ▼
verify ──> the latest frames show improvement → helped / not_helped / unknown (stored)
        │
        ▼
2 failed cues for one mudra in 7 days ──> offer to rework the weekly plan
```

Gemini chooses only the **wording and the teaching strategy**. The buttons a cue
offers are fixed in code for each trigger type, and the main process accepts
only an action that the cue actually offered.

---

## Evals and tracing

### Tracing (`electron/tracing/`)
- Every Tutor turn, Coach decision and Planner call is written as one JSON line, with its model and tool steps, latency, tokens and errors.
- Files are `userData/traces/YYYY-MM-DD.jsonl`, kept for 14 days and stored only on this computer.
- The **Agent insights** page (`pages/agent-insights.html`, linked from the chat settings) shows:
  - per agent: run count, p50/p95 latency, error rate and tokens;
  - how often the Tutor used each tool;
  - **how often each Coach strategy actually helped**;
  - the most recent runs.

### Evals (`evals/`)

| Suite | What it checks | How it runs |
|---|---|---|
| **Coach scenarios** | 13 scripted camera sessions run through the real Coach. 7 must stay quiet: correct form, a short glitch, hand out of frame, thumb only, browsing mudras, muted. 6 must cue with the right finger, outcome and escalation. | Offline. Part of `npm test`, so a regression fails the tests. |
| **Tutor cases** | 27 student messages, each with a prepared student state, run against the real tools. Categories: grounding, actions, live feedback, personalisation, planning, safety (off-topic requests, attempts to trick it into revealing its instructions). Graders check tool calls, arguments, which page it opens and the reply text. An optional **LLM judge** scores grounded / personalised / rubric from 1 to 5. Reports pass@k (passed at least once) and pass^k (passed every time) with `--repeat=k`. | `npm run eval:live` (needs `GEMINI_API_KEY`, uses API calls) |
| **Coach cues** | Real Gemini cues for 7 situations. Checks: allowed strategy, ≤30 words, names the finger, correct direction (never "bend more" for a bent finger), and not repeating a strategy that already failed. | `npm run eval:live` |

Reports are written to `evals/reports/` as JSON and Markdown.

The Coach scenarios caught a real false alarm: the Coach corrected a finger the
student had already fixed. The detectors now require the problem to still be
present, and outcome checks use the most recent frames.

---

## Architecture

```
┌─────────────────────────── Renderer (pages/*.html) ───────────────────────────┐
│ MediaPipe Hands · RF classifier (ONNX Runtime Web) · FSM · camera picker       │
│ chat widget · coach cue · agent insights   (talk to main only through preload) │
└──────────────────────────────┬─────────────────────────────────────────────────┘
                               │ contextBridge (named methods only)
┌──────────────────────────────▼──── Main process (electron/) ───────────────────┐
│ tutor/   agent loop · 11 tools · learner model · progress store · API key     │
│ coach/   detectors · decider · coach loop                                     │
│ tracing/ JSONL tracer + summaries                                             │
│ planner/ JSON-lines RPC client ──────────────► Python LangGraph planner       │
│ main.js  YOLO process manager ───────────────► Python ml/mudra_inference.py   │
└──────────────────────────────┬─────────────────────────────────────────────────┘
                               │ HTTPS (API key in header)
                               ▼
                        Gemini API (gemini-2.5-flash by default)
```

---

## Security and privacy

- **The Gemini API key never reaches web pages.** It is stored with Electron `safeStorage` (encrypted by the operating system) or read from `GEMINI_API_KEY`. It is sent in the `x-goog-api-key` header, and it is removed from the YOLO child process's environment.
- **IPC checks:** IPC from anything other than the app's own `file://` pages is rejected. Arguments are validated, and the YOLO frames are format-checked. The preload exposes only named methods, with no generic send/receive.
- **Navigation and permissions:** navigation is locked to the app, new windows are denied, and only camera/microphone (`media`) permission is granted to app pages.
- **Learner data stays local.** Saves are atomic, a corrupt file is backed up instead of overwritten, and read errors never wipe data.
- **Untrusted text:** plan cards and Coach cues are rendered with `textContent`.

---

## Project structure

```
mudra-identification/
├── index.html                    Landing page
├── pages/
│   ├── live-detection.html       Single-hand detection
│   ├── ghost-mode.html           Target practice + live Coach
│   ├── double-hand-detection.html
│   ├── detection-mode.html       Mode chooser
│   ├── library.html
│   ├── agent-insights.html       Traces, latency, Coach results
│   └── games/                    quiz · flashcard · sequence
├── js/
│   ├── mudra-inference.js        RF model (ONNX Runtime Web) + features
│   ├── mudra-detection.js        Rules + FSM
│   ├── mudra-constants.js        Names, aliases, normalisation
│   ├── camera-picker.js          Camera selection + frame loop
│   ├── chat-widget.js            Tutor chat UI, plan card, settings
│   └── coach-toast.js            Coach cue UI
├── electron/
│   ├── main.js · preload.js
│   ├── tutor/                    agent · tools · knowledge · learner model · store · config
│   ├── coach/                    detectors · decide · coach
│   ├── planner/                  RPC client · service · today's session
│   └── tracing/                  tracer + summaries
├── planner/                      Python LangGraph service (+ tests, PyInstaller build)
├── ml/                           YOLO two-hand service + models
├── evals/                        Eval cases, scenarios, graders, judge, CLI
├── tests/                        Node tests
├── scripts/                      Data extraction, planner build/test helpers
└── assets/                       Images, mudras.json, finger reference dataset (CSV)
```

---

## Setup and run

Requirements: Node 18+ and npm. Python 3.11+ is needed only for the optional parts.

```bash
npm install
npm run dev
```

> With npm 11, install scripts are blocked unless approved. `package.json` already
> approves Electron's (`allowScripts`). If Electron still says it "failed to
> install", run `npm install-scripts approve electron`, then reinstall.

**Gemini API key** (for the Tutor, the Planner's AI drafts and the Coach's AI cues): open the chat, click the gear icon and paste a key from Google AI Studio. Or set `GEMINI_API_KEY`. Without a key, detection, games and the Coach (rule-based cues) still work.

**Weekly planner (optional):**
```bash
python -m venv planner/.venv
planner/.venv/Scripts/pip install -r planner/requirements.txt     # Windows
# planner/.venv/bin/pip install -r planner/requirements.txt       # macOS / Linux
```

**Two-hand detection (optional):**
```bash
python -m venv ml/venv
ml/venv/Scripts/pip install -r ml/requirements.txt                # Windows
```

Environment variables: `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-2.5-flash`), `GEMINI_JUDGE_MODEL` (evals).

---

## Tests

```bash
npm test               # Node: 92 tests (agents, coach incl. scenario evals, tracing, store, tools, planner client, camera)
npm run test:planner   # Python: 24 tests (LangGraph planner)
npm run eval           # Coach scenario report (offline)
npm run eval:live      # + Tutor cases, live Coach cues and LLM judge (needs GEMINI_API_KEY)
```

---

## Build

```bash
npm run build:planner  # package the Python planner with PyInstaller (planner/dist/planner-service)
npm run build:win      # Windows installer (includes the planner as an extra resource when built)
npm run build:linux
```

The packaged app runs `resources/planner-service/planner-service(.exe)`. In development it uses `planner/.venv`.

---

## What has been built

Work on the `feature/ai-tutor` branch, in commit order:

| Commit | Change |
|---|---|
| `965e43f` | **AI Tutor agent.** Gemini function calling in the main process, 11 tools, learner model (statuses, review due, finger struggles), activity tracking on every page, student profile, personalised snapshot in every turn. |
| `ad80b77` | **Weekly Practice Planner** in Python LangGraph: focus selection, structured drafting, validation with retry or fallback, approval by the student, SQLite checkpoints, plan card with Approve / Change / Cancel. |
| `68e6d84` | Cross-platform `test:planner` script. |
| `e87d2da` | Planner packaged with PyInstaller as an Electron extra resource. |
| `21943f1` | Full-project review by 4 review agents; verified findings fixed. Covers IPC sender checks, navigation lock, permission handler, YOLO process timeouts, safe store loading, and removing a made-up confidence value. |
| `a1788c6` | npm 11 `allowScripts` for Electron's install script. |
| `6d971fc` | **External USB webcam** picker on the detection pages. |
| `922e25d` | **Live Coach agent:** detect → decide → act → verify → escalate, sharing memory with the Tutor and the Planner. |
| `edb4e52` | **Tracing, Agent insights page and eval suites:** Coach scenarios run with the tests, plus live Tutor and Coach evals with an LLM judge. |

---

## Known limitations and next steps

- **Live eval scores** have not been recorded yet. Run `npm run eval:live` with a key to get the Tutor's tool accuracy, pass^k and judge scores.
- **Coach thresholds** (8 s window, 60% of frames) come from the reference dataset, not from real use, and need tuning with real webcam sessions.
- **Two-hand detection in the installed app** needs the YOLO model converted to ONNX. Today it needs `ml/venv`.
- **CDN scripts:** MediaPipe and ONNX Runtime Web are loaded from CDNs. Bundling them locally would allow a strict Content-Security-Policy and full offline use.
- **The planner exe is unsigned.** Windows Smart App Control blocks it on some machines until it is code-signed.
- **Next agent feature:** an active-learning agent. When the classifier is unsure between two mudras, it asks the student which one it was, saves the labelled landmarks, and reports when there is enough new data to retrain.
