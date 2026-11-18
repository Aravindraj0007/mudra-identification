# Mudra Academy - Pure JavaScript/Electron Edition

This is a Bharatanatyam mudra learning platform built with:
- **Electron** for the desktop application
- **ONNX Runtime Web** for ML inference
- **MediaPipe Hands** for hand landmark detection
- **Gemini** for the AI tutor, live coach and weekly planner agents
- **LangGraph (Python)** for the weekly practice planner

## Features

### Single Hand Mudras (28 mudras)
- Hybrid detection: Rule-based geometric checks + Random Forest ML
- Finite State Machine (FSM) for flicker-free output
- Real-time hand landmark visualization

### Double Hand Mudras (16 mudras)
- YOLOv8 object detection (runs in a Python process managed by the app)
- Bounding box visualization
- High accuracy detection

### Ghost Practice Mode
- Visual overlay for alignment practice
- Voice control support
- **Live Coach**: watches your practice and gives short tips on its own (see below)

### Camera Selection
- "Camera" dropdown on live, ghost and two-hand detection
- Works with built-in, external USB and phone-as-webcam cameras
- Remembers your choice and falls back to the default camera if it is unplugged

### Learning & Games
- Mudra library with meanings and usage
- Quiz, flashcard and sequence games

## AI Agents

Three agents share one local memory of the student (`progress.json`). It holds attempts, activity on every page, quiz results, finger struggles, profile, approved plans and the Coach's results.

### StarLight Tutor (chat)
- Answers any question about mudras and Bharatanatyam
- Uses 11 tools to act in the app: look up / compare mudras, read progress, save the profile, open practice, live finger feedback, start a quiz, plan the week, approve a plan, today's session, save notes
- Personalised: every turn it sees what the student learned, struggles with, has due for review, and what the Coach saw

### Live Coach
- Runs automatically in Ghost Mode, without being asked
- Notices problems: a finger that stays wrong, the hand turning into another mudra, being stuck, a breakthrough after a struggle
- Chooses a teaching strategy and shows a one-line cue (Gemini, or built-in rules when offline)
- Checks the next frames to see whether the cue helped, and avoids strategies that didn't work
- If quick cues keep failing for a mudra, offers to rework the weekly plan
- Buttons: "Ask StarLight" (hands the question to the Tutor), "Rework my plan", "Mute coach"

### Weekly Practice Planner (LangGraph)
- Python LangGraph workflow: pick focus mudras → AI draft → validate (retry or fall back to a template) → student approves, changes or cancels
- Plans are saved with SQLite checkpoints
- Puts mudras the Coach couldn't fix first, then mudras due for review, being learned, and new ones

### Agent Insights, Tracing & Evals
- Every agent run is traced locally (`userData/traces/`, 14 days): steps, tools, latency, tokens, errors
- **Agent insights** page (link in the chat settings): latency, error rate, tool use, how often each Coach strategy helped
- Eval suites in `evals/`:
  - 13 Coach scenarios, offline, run with `npm test`
  - 27 Tutor test cases with an optional LLM judge
  - live Coach cue checks

## Running the Application

### Electron Desktop App
```bash
npm install
npm run dev     # or: npm start
```

> With npm 11, Electron's install script is approved in `package.json` (`allowScripts`).
> If Electron says it "failed to install", run `npm install-scripts approve electron`
> and install again.

### Gemini API Key (for the AI features)
Open the chat, click the gear icon and paste a key from Google AI Studio. Or set the `GEMINI_API_KEY` environment variable. The key is stored encrypted and never reaches the web pages.

Without a key, detection, games and the Coach's rule-based tips still work.

### Optional: Weekly Planner (Python 3.11+)
```bash
python -m venv planner/.venv
planner/.venv/Scripts/pip install -r planner/requirements.txt
```

### Optional: Double Hand Detection (Python)
```bash
python -m venv ml/venv
ml/venv/Scripts/pip install -r ml/requirements.txt
```

### Web Browser (limited)
Opening `index.html` in Chrome/Edge works for the library, games and single-hand detection. The AI agents, coach and two-hand detection need the desktop app.

## Technical Architecture

### Models (all in `ml/models/`)
- `single.onnx` (85MB) - Random Forest for single-hand ML (17 features)
- `single.json` - Class labels for the RF model (28 mudras)
- `final.pt` (22MB) - YOLOv8 for double-hand detection (16 classes)

### JavaScript Modules
- `js/mudra-inference.js` - ONNX Runtime Web inference wrapper
- `js/mudra-detection.js` - FSM + rule-based detection logic
- `js/mudra-constants.js` - Mudra names, aliases and name normalisation
- `js/camera-picker.js` - Camera selection and frame loop
- `js/chat-widget.js` - StarLight chat UI, plan card, settings
- `js/coach-toast.js` - Live Coach cues

### Electron (main process)
- `electron/main.js` / `preload.js` - Window, security, YOLO process, safe IPC bridge
- `electron/tutor/` - Tutor agent, tools, learner model, progress store, API key config
- `electron/coach/` - Coach detectors, decision step and loop
- `electron/planner/` - Client for the Python planner service
- `electron/tracing/` - Agent run traces and summaries

### Python
- `ml/mudra_inference.py` - YOLO double-hand detection service
- `planner/` - LangGraph weekly planner service (+ tests, PyInstaller build)

### Pages
- `pages/live-detection.html` - Single hand detection
- `pages/ghost-mode.html` - Ghost practice + live Coach
- `pages/double-hand-detection.html` - Double hand detection
- `pages/detection-mode.html` - Mode selection
- `pages/library.html` - Mudra library
- `pages/games/` - Quiz, flashcard, sequence
- `pages/agent-insights.html` - Agent traces and Coach results

## Model Accuracy

- **Random Forest**: The ONNX model exactly matches the original Python model (verified with random test inputs)
- **YOLOv8**: Runs the original `final.pt` model directly, so there is no conversion loss

## Tests

```bash
npm test               # 92 Node tests (agents, coach, tracing, store, tools, camera)
npm run test:planner   # 24 Python tests (LangGraph planner)
npm run eval           # Coach scenario report (offline)
npm run eval:live      # Tutor + Coach evals with Gemini (needs GEMINI_API_KEY)
```

## Build

```bash
npm run build:planner  # package the planner with PyInstaller
npm run build:win      # Windows installer
npm run build:linux    # Linux packages
```

## Dependencies

### Runtime (loaded via CDN in HTML)
- ONNX Runtime Web 1.17.0 (1.16.3 in Ghost Mode)
- MediaPipe Hands 0.4
- MediaPipe Camera Utils 0.3

### Development
- Electron 28.3.3
- Python 3.11+ (optional: planner, double-hand detection)

## Browser Compatibility
- Chrome 88+
- Edge 88+
- Firefox 78+ (limited WASM performance)
- Safari 14+ (WebAssembly required)

## Offline Capability
- Single-hand models bundled locally
- Double-hand detection needs the local Python environment (`ml/venv`)
- An internet connection is needed only for the AI agents (Gemini) and the CDN libraries
- All learner data and traces stay on your computer

## Known Limitations / Next Steps
- Run `npm run eval:live` to record the Tutor's eval scores
- Tune the Coach's thresholds with real webcam sessions
- Convert YOLO to ONNX so two-hand detection works in the installed app without Python
- Bundle the CDN libraries locally for full offline use
- Code-sign the packaged planner (Windows Smart App Control blocks it unsigned)
- Next agent: active learning: when the model is unsure between two mudras, ask the student which one it was and save the answer for retraining
