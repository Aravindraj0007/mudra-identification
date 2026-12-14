# Mudra Academy — Complete Project & Agent Architecture

**Mudra Academy** is an **Electron desktop application** for learning Bharatanatyam mudras (hand gestures). It combines real-time computer vision (ONNX + MediaPipe for single-hand mudras, YOLOv8 for double-hand mudras) with **three cooperating AI agents** powered by Gemini and LangGraph, all sharing a single local learner memory.

---

## 1. High-Level Project Architecture

| Layer | Technology & Purpose | Key Files |
| :--- | :--- | :--- |
| **Desktop Shell & Security** | Electron main process (`contextIsolation: true`, encrypted API key via `safeStorage`, trusted `file://` IPC checks) | `electron/main.js`, `electron/preload.js` |
| **Single-Hand ML (28 mudras)** | MediaPipe Hands (21 landmarks) + ONNX Random Forest + FSM & geometric rules in the renderer | `js/mudra-inference.js`, `js/mudra-detection.js` |
| **Double-Hand ML (16 mudras)** | Python subprocess running YOLOv8 (`final.pt`) over stdin/stdout base64 frames | `ml/mudra_inference.py` |
| **Shared Learner Memory** | Local JSON store (`userData/progress.json`) tracking attempts, activities, quizzes, finger struggles, profile, plans, and Coach interventions | `electron/tutor/progress-store.js`, `electron/tutor/learner-model.js` |
| **AI Agents** | 1. **StarLight Tutor** (chat + 11 tools)<br>2. **Live Coach** (autonomous Ghost Mode loop)<br>3. **Weekly Practice Planner** (Python LangGraph) | `electron/tutor/`, `electron/coach/`, `planner/mudra_planner/graph.py` |
| **UI Pages & Widgets** | Live detection, Ghost Mode, Double-Hand detection, Library, Games (Quiz, Flashcard, Sequence), Agent Insights | `pages/`, `js/chat-widget.js`, `js/coach-toast.js` |
| **Tracing & Evals** | 14-day local JSONL traces (`userData/traces/`) + Insights dashboard + Node/Python tests & eval suites | `electron/tracing/tracer.js`, `evals/run.js` |

---

## 2. How the Three Agents Work Together

All three agents run **outside the renderer** (in the Electron main process or a Python subprocess) so the Gemini API key never reaches web pages. They are wired together in `electron/tutor/index.js` and share **`progress.json`** as the single source of truth.

```mermaid
flowchart LR
    subgraph Renderer["Renderer Process (UI Pages)"]
        CW["chat-widget.js\n(StarLight Chat + Plan Card)"]
        GM["ghost-mode.html\n(Camera + ONNX + MediaPipe)"]
        CT["coach-toast.js\n(Live Coach Nudges)"]
    end

    subgraph Main["Electron Main Process"]
        IPC["preload.js / IPC Bridge"]
        Store[("progress.json\n(Shared Learner Memory)")]
        Tutor["1. StarLight Tutor\n(Gemini Function-Calling Loop)"]
        Coach["2. Live Coach\n(Observe -> Decide -> Verify -> Escalate)"]
        Tracer[("userData/traces/*.jsonl\n(14-day Agent Traces)")]
    end

    subgraph Python["Python Subprocess"]
        Planner["3. Weekly Practice Planner\n(LangGraph + SQLite Checkpoints)"]
    end

    CW <-->|"tutor:send / planner:resume"| IPC
    GM -->|"tutor:liveUpdate (~4 fps)\nprogress:recordAttempt"| IPC
    IPC -->|"coach:nudge"| CT

    IPC <--> Tutor
    IPC --> Coach
    Tutor <-->|"read/write profile, notes, struggles"| Store
    Coach <-->|"read history, record & verify outcomes"| Store
    Tutor <-->|"JSON-lines RPC (stdin/stdout)"| Planner
    Coach -->|"replan() on repeated failure"| Planner
    Planner -.->|"approved plan saved by main"| Store

    Tutor --> Tracer
    Coach --> Tracer
    Planner --> Tracer
```

---

## 3. Agent 1: StarLight Tutor (Conversational Tool-Using Agent)

Implemented in `electron/tutor/agent.js` and `electron/tutor/tools.js`.

### How a Turn Works
1. **Dynamic Personalisation**: On every turn, `buildSnapshot(progress.getSummary())` in `electron/tutor/learner-model.js` builds a fresh `STUDENT SNAPSHOT` (name, level, mudra mastery counts `new -> seen -> learning -> practiced -> mastered`, finger struggles, mudras due for review after 7 days, streak, recent activity, Coach outcomes, and active weekly plan) and injects it into `systemInstruction`.
2. **Function-Calling Loop** (`maxToolRounds = 5`):
   - Calls Gemini (`gemini-2.5-flash`) with `functionCallingConfig.mode = 'AUTO'` (switched to `'NONE'` on the final round to force a text reply).
   - Appends the model response verbatim to `contents` (preserving Gemini 2.5 thought signatures) and trims history to `maxContents = 40`.
   - If Gemini emits `functionCall` parts, executes them sequentially via `executeTool` and feeds `functionResponse` parts back to the model.
   - **11 Available Tools**:
     - Knowledge & Progress: `lookup_mudra`, `compare_mudras`, `get_user_progress`, `update_profile`, `save_session_notes`
     - Practice & Live Camera: `start_detection`, `get_live_feedback`, `start_quiz`
     - Weekly Planner: `plan_practice`, `review_plan`, `get_today_session`
3. **App Side Effects**:
   - `start_detection` / `start_quiz` set `pendingNav`, navigating the Electron window to Ghost Mode, Double-Hand Detection, or Quiz 1.5 seconds (`NAV_DELAY_MS`) after the reply is returned.
   - `plan_practice` / `review_plan` attach a `planCard` to the response when a draft is `awaiting_approval`, rendering interactive Approve / Change / Cancel buttons in `js/chat-widget.js`.

```mermaid
sequenceDiagram
    actor Student
    participant UI as chat-widget.js
    participant Main as tutor/index.js
    participant Agent as agent.js
    participant Gemini as Gemini API
    participant Tools as tools.js
    participant Store as progress.json

    Student->>UI: Sends message
    UI->>Main: ipcRenderer.invoke("tutor:send", text)
    Main->>Agent: agent.send(text)
    Agent->>Store: buildSnapshot(progress.getSummary())
    loop Up to 5 tool rounds
        Agent->>Gemini: generateContent(system + snapshot, contents, 11 tools)
        Gemini-->>Agent: functionCall(s) OR final text reply
        opt Has functionCall(s)
            Agent->>Tools: executeTool(name, args)
            Tools->>Store: Read/write progress, live frames, or call Planner
            Tools-->>Agent: functionResponse
        end
    end
    Agent-->>Main: { reply, toolsUsed }
    opt pendingNav set (start_detection / start_quiz)
        Main-->>UI: { reply, navigating: true }
        Main->>UI: win.loadFile(targetPage) after 1.5s
    end
    opt planCard set (awaiting_approval)
        Main-->>UI: { reply, planCard }
        UI-->>Student: Renders reply + interactive Plan Card
    end
```

---

## 4. Agent 2: Live Coach (Autonomous Closed-Loop Agent)

Implemented in `electron/coach/detectors.js`, `electron/coach/decide.js`, and `electron/coach/coach.js`.

Unlike the Tutor, the Live Coach **runs proactively without being asked** during Ghost Practice Mode.

### Complete Closed Loop
1. **Observe & Detect (`detectors.js`)**:
   - Consumes live camera frames (~4 fps via `tutor:liveUpdate`) and attempt outcomes (`progress:recordAttempt`).
   - Evaluates an 8-second sliding window (`windowMs: 8000`, `minVisibleFrames: 16`). If the target mudra is already matching >= 30% of frames, it stays quiet.
   - Emits deterministic **triggers**:
     - `finger_fix`: same finger wrong in >= 60% of frames and still wrong in the latest 4 frames (thumb excluded due to 2D reliability).
     - `confusion`: a different mudra detected in >= 50% of frames (confidence >= 0.5).
     - `stuck`: 25 seconds of visible effort without success.
     - `repeated_failure`: 3 failed attempts in a row.
     - `breakthrough`: success after >= 15 seconds of struggle or >= 2 failures.
2. **Policy Gate (`coach.js`)**:
   - Checks `isCoachEnabled()`, `globalGapMs` (15s between cues, breakthroughs excepted), per-trigger `cooldownMs` (60s–120s), and `maxPerHour` (20).
3. **Decide (`decide.js`)**:
   - Picks a teaching strategy (`direct_cue`, `analogy`, `slow_down`, `compare`, `encourage`, `plan_change`) and a <= 25-word physical cue.
   - **LLM path**: calls Gemini with a strict JSON schema (`thinkingBudget: 0`), instructing it **not** to repeat strategies marked `not_helped` for the same problem.
   - **Rules fallback**: if offline, no API key, or timeout (6s), deterministically picks the first allowed strategy not in `failedStrategies` and formats a template message.
4. **Act (`coach.js` -> `coach-toast.js`)**:
   - Records the intervention as `pending` in `progress.json` and pushes `coach:nudge` to the UI toast with deterministic action buttons (`Ask StarLight`, `Rework my plan`, `Mute coach`).
5. **Verify (`coach.js`)**:
   - After a 2s grace period (`graceMs: 2000`), checks the next `minEvidenceFrames: 12` frames (within `verifyMs: 45000`) or an attempt success:
     - Marks `helped` if the finger/confusion cleared or the attempt succeeded.
     - Marks `not_helped` if the student kept trying for 45s without improvement.
     - Marks `unknown` if the student stopped/left.
6. **Escalate (`maybeEscalate`)**:
   - If a mudra accumulates **2 `not_helped` cues within 7 days** (and no `replan` was offered yet this week), the Coach queues a `replan` nudge offering to rework the weekly practice plan.

```mermaid
flowchart TD
    A["Live Frames (~4 fps) & Attempts"] --> B["detectors.js\n8s sliding window"]
    B -->|"finger_fix / confusion / stuck /\nrepeated_failure / breakthrough"| C{"Policy Gate\n(enabled, cooldown,\n15s gap, <=20/hr)"}
    C -->|Blocked| Z["Ignore"]
    C -->|Allowed| D["Build Context\n(past 7d history + failedStrategies)"]
    D --> E{"decide.js\nAPI key & online?"}
    E -->|Yes| F["Gemini JSON Schema\n(pick unused strategy + <=25w cue)"]
    E -->|"No / Timeout / Error"| G["Rule Fallback\n(first non-failed strategy + template)"]
    F --> H["Record intervention (pending)\n& Emit coach:nudge to UI"]
    G --> H
    H --> I["Verify (2s grace, up to 45s)\nCheck next 12+ visible frames / attempt"]
    I -->|Improved or Succeeded| J["Outcome: helped"]
    I -->|Left / No frames| K["Outcome: unknown"]
    I -->|Still failing after 45s| L["Outcome: not_helped"]
    L --> M{">= 2 not_helped\nin 7 days?"}
    M -->|Yes| N["Queue 'replan' nudge\n('Rework my plan')"]
    M -->|No| Z
```

---

## 5. Agent 3: Weekly Practice Planner (LangGraph Workflow)

Implemented in `electron/planner/index.js`, `electron/planner/planner-client.js`, `planner/mudra_planner/graph.py`, and `planner/mudra_planner/service.py`.

- **Process & Persistence**: Spawned lazily by Electron as a Python subprocess communicating via stdin/stdout JSON-lines RPC. State is checkpointed in SQLite (`userData/planner-checkpoints.sqlite`) per `week_start` (`thread_id = "plan-<week_start>"`), so pending drafts survive app restarts.
- **Prioritisation (`select_focus`)**: Deterministic Python logic ranks focus mudras in order: Coach-flagged mudras (`not_helped` escalations) -> mudras due for review -> mudras currently `learning` -> new mudras suited to the student's level.
- **Draft & Validate Loop**: Only `draft` calls Gemini; `validate` checks structure, catalog mudra names, and daily minute budgets, retrying up to `MAX_DRAFTS = 2` before falling back to a deterministic template (`fallback_plan`) or the `previous_draft` (during edits).
- **Human-in-the-Loop (`interrupt()`)**: `review` pauses the LangGraph execution until the student clicks **Approve / Change / Cancel** on the Plan Card (`planner:resume` IPC) or replies in chat (`review_plan` tool).

```mermaid
flowchart TD
    S(["START\n(from Tutor tool or Coach replan)"]) --> SF["select_focus\n(Coach flags -> Review due -> Learning -> New)"]
    SF --> DR["draft\n(Gemini generates 7-day plan)"]
    DR --> VA["validate\n(check schema, mudra names, minutes)"]
    VA -->|"Valid"| RV["review\n(LangGraph interrupt() -> Plan Card in UI)"]
    VA -->|"Errors & attempts < 2"| DR
    VA -->|"Retries exhausted"| FB["fallback\n(Template plan or previous_draft)"]
    FB --> RV

    RV -->|"action: approve"| FI["finalize\n(saved to progress.json)"]
    RV -->|"action: edit + feedback"| DR
    RV -->|"action: cancel"| E(["END (cancelled)"])
    FI --> E2(["END (approved)"])
```

---

## 6. Observability & Testing

- **Local Tracing**: `electron/tracing/tracer.js` records every Tutor turn, Coach decision, and Planner RPC call (latency, token usage, tools called, fallback reasons) to `userData/traces/YYYY-MM-DD.jsonl` and aggregates them for `pages/agent-insights.html`.
- **Tests & Evals**:
  - `npm test` — 92 Node unit tests (agents, coach, tracing, store, tools, camera)
  - `npm run test:planner` — 24 Python tests for the LangGraph planner
  - `npm run eval` / `npm run eval:live` — Offline Coach scenarios and live Gemini Tutor/Coach evaluations in `evals/run.js`.
