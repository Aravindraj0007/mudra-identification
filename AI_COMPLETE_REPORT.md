# Mudra Academy — Complete AI & Agent Report

> **A simple, complete guide** to every AI and Machine Learning part in Mudra Academy: what each one is called, what it does, how they talk to each other, and how **Vectorless RAG** and the **Voice Agent** fit in.

---

## 1. Big Picture: Two Kinds of "AI" in This App

Mudra Academy uses two different kinds of intelligence working together:

1. **Computer Vision (Seeing Your Hands):** Watches your webcam and figures out *which mudra* you are holding and *how your fingers are bent*.
2. **AI Agents (Teaching & Planning):** Watch your progress, talk to you, coach you in real time, and build your weekly practice schedule.

> [!NOTE]
> **Current vs. Planned:** Sections **2, 3, and 4** describe what is **already built and running** in the codebase today. Section **5** describes the **planned additions** (Vectorless RAG and Voice Agent) that we designed but have not coded yet.

---

## 2. The Computer Vision Models (How the App Sees Mudras)

| Name | Technology | Where It Runs | What It Does (Use Case) |
| :--- | :--- | :--- | :--- |
| **Single-Hand Detector** | **MediaPipe Hands** + **Random Forest (ONNX)** + **Rules/FSM** | Browser / Electron Renderer (`js/mudra-inference.js`, `js/mudra-detection.js`) | Detects **28 single-hand mudras** in real time (~30 fps). MediaPipe finds 21 hand keypoints, extracts 17 finger/angle features, and the Random Forest (`ml/models/single.onnx`) + smoothing FSM predicts the mudra without flicker. |
| **Double-Hand Detector** | **YOLOv8** (`ml/models/final.pt`) | Local Python subprocess (`ml/mudra_inference.py`) | Detects **16 double-hand mudras** by drawing a bounding box around both hands from webcam frames sent by Electron. |

---

## 3. The Three AI Agents (Already Built)

All three agents share **one local memory file (`progress.json`)** so that what happens in one place is remembered everywhere else.

### Agent 1: StarLight Tutor (Conversational Teacher)
- **Where it lives:** `electron/tutor/agent.js` and `electron/tutor/tools.js`
- **Brain:** Google **Gemini (`gemini-2.5-flash`)**
- **Use case:** Your personal Bharatanatyam chat teacher. It answers questions, checks your live camera pose, opens practice or quizzes for you, and remembers your name, skill level, and goals.
- **How it acts (11 Tools):**
  - *Mudra facts:* `lookup_mudra`, `compare_mudras` (reads `assets/mudras.json` and dataset finger percentiles)
  - *Student memory:* `get_user_progress`, `update_profile`, `save_session_notes`
  - *Live camera & practice:* `start_detection`, `get_live_feedback`, `start_quiz`
  - *Weekly schedule:* `plan_practice`, `review_plan`, `get_today_session`

### Agent 2: Live Coach (Autonomous Practice Helper)
- **Where it lives:** `electron/coach/coach.js`, `detectors.js`, `decide.js`
- **Brain:** **Deterministic rules + Gemini** (falls back to built-in rules if offline)
- **Use case:** Runs silently in the background during **Ghost Practice Mode** without you having to ask.
- **How it works (Observe → Decide → Verify → Escalate):**
  1. **Observe:** Watches an 8-second window of camera frames (~4 fps). Notices if a finger is consistently wrong (`finger_fix`), you're making the wrong mudra (`confusion`), you're stuck for 25s (`stuck`), you failed 3 times (`repeated_failure`), or you finally succeeded (`breakthrough`).
  2. **Decide:** Picks a short tip (≤ 25 words) using a teaching style (`direct_cue`, `analogy`, `slow_down`, `compare`, `encourage`, `plan_change`) and avoids repeating styles that didn't help before.
  3. **Verify:** Watches the next 12+ frames (up to 45s) to check if the tip actually helped (`helped` vs `not_helped`).
  4. **Escalate:** If 2 tips fail for the same mudra within 7 days, it offers a **"Rework my plan"** button to update your weekly schedule.

### Agent 3: Weekly Practice Planner (Schedule Builder)
- **Where it lives:** `planner/mudra_planner/graph.py` & `planner/planner_service.py`
- **Brain:** **Python LangGraph** workflow + **Gemini** + **SQLite checkpoints**
- **Use case:** Creates a personalized 7-day practice plan and pauses so you can **Approve**, **Edit**, or **Cancel** it.
- **How it prioritizes mudras:**
  1. Mudras the **Live Coach** flagged as struggling (`not_helped`)
  2. Mudras due for 7-day review
  3. Mudras currently being learned
  4. New mudras suited to your skill level

---

## 4. How All Agents Connect Together

Everything connects through the **Electron Main Process** and shares **`progress.json`** as the single source of truth:

```mermaid
flowchart TB
    Student(["Student (Webcam + UI)"])

    subgraph Vision["Computer Vision"]
        SH["Single-Hand ML\n(MediaPipe + ONNX)"]
        DH["Double-Hand ML\n(Python YOLOv8)"]
    end

    subgraph Agents["AI Agents"]
        Tutor["1. StarLight Tutor\n(Gemini + 11 Tools)"]
        Coach["2. Live Coach\n(Ghost Mode Loop)"]
        Planner["3. Weekly Planner\n(Python LangGraph)"]
    end

    Memory[("progress.json\nShared Student Memory")]
    Traces[("traces/*.jsonl\nAgent Insights Dashboard")]

    Student -->|"Camera frames"| SH
    Student -->|"Camera frames"| DH
    SH -->|"~4 fps live frames\n& attempt results"| Coach
    SH -->|"Live finger data"| Tutor

    Student <-->|"Chat messages"| Tutor
    Coach -->|"Pop-up tips &\nAsk StarLight button"| Student
    Coach -->|"Rework plan on failure"| Planner
    Tutor <-->|"Create / review plan"| Planner

    Tutor <-->|"Read/write profile, notes"| Memory
    Coach <-->|"Read history, log tip results"| Memory
    Planner <-->|"Save approved 7-day plan"| Memory

    Tutor --> Traces
    Coach --> Traces
    Planner --> Traces
```

### Example of Teamwork Between Agents
1. You practice **Tripataka** in Ghost Mode → **Single-Hand ML** sees your ring finger is too straight.
2. **Live Coach** notices this for 8 seconds → pops up a tip: *"Bend your ring finger further toward your palm."*
3. If that still doesn't work twice in a week → **Live Coach** tells the **Weekly Planner** to put Tripataka at the top of next week's plan.
4. Later, you ask **StarLight Tutor**, *"What should I practice today?"* → It reads `progress.json` and your approved plan, and opens Ghost Mode right to Tripataka.

---

## 5. Planned AI Additions (Not Yet Implemented)

These are the two new features designed in our plan—built **Python-first** inside the existing Python service (`planner/`).

### Planned Addition A: Vectorless RAG (for Mudra History, Texts & Shlokas)

#### What is Vectorless RAG in simple words?
Normal "Vector RAG" turns every paragraph into a list of numbers (embeddings) and searches by math similarity. That can confuse exact Sanskrit words (like *Pataka* vs *Tripataka*) and needs a vector database.

**Vectorless RAG** works like a **well-organized book with a table of contents and smart index**:
1. **Curated Library (`assets/knowledge/*.md`):** We store verified Bharatanatyam lore—*Natyashastra*, *Abhinaya Darpana*, Sanskrit *shlokas*, and *viniyoga* (uses)—in clean Markdown files with clear headings (`## Pataka` → `### Origin`, `### Shloka`).
2. **Smart Search (`rag.py` in Python):** When you ask a history or symbolism question, Python normalizes spelling variants (e.g., `Musthi` → `Mushti`) and scores matching sections using **BM25** (a fast keyword-importance algorithm) plus heading boosts.
3. **Read & Cite:** StarLight calls `search_knowledge` (and `read_knowledge_section` if it needs a full verse) and answers using **only** those verified texts, citing the source instead of guessing.

**Why it's great here:** Zero vector database, zero extra API cost for embeddings, works offline, and stays 100% accurate on Sanskrit terms.

---

### Planned Addition B: Voice Agent (Hands-Free Practice & Voice Chat)

When practicing mudras, **both of your hands are busy** in front of the camera. The Voice Agent lets you control the app and talk to StarLight without touching the keyboard:

1. **App Speaking to You (TTS):** Uses the built-in OS voice (`window.speechSynthesis`, 100% offline) to read **Live Coach** tips and **StarLight** replies aloud.
2. **You Speaking to the App (STT):**
   - **Ghost Mode Commands:** Say *"Next"*, *"Back"*, *"Ghost on/off"*, or *"How am I doing?"* (re-enabling the hidden voice controls in `pages/ghost-mode.html`).
   - **Ask StarLight by Voice:** Hold/click a mic button to record your question (`MediaRecorder`), send it to **Gemini Audio** (or an optional local Python Whisper model if 100% offline STT is needed), and hear the answer back.

```mermaid
flowchart LR
    User(["Student Speaking"]) -->|"Mic (Ghost Mode / Chat)"| VA["Voice Agent\n(js/voice-agent.js)"]
    VA -->|"Next / Back / Ghost"| GM["Ghost Mode UI"]
    VA -->|"Audio Question"| Tutor["StarLight Tutor\n(Gemini Audio / Python)"]
    Tutor -->|"search_knowledge"| VRAG["Vectorless RAG\n(Python BM25 + Markdown)"]
    VRAG -->|"Verified History & Shlokas"| Tutor
    Tutor -->|"Text + Spoken Reply"| VA
    Coach["Live Coach Cues"] -->|"Speak Tip (TTS)"| VA
    VA -->|"OS Voice Output"| User
```

---

## 6. Quick Summary Table

| System | Status | Language / Tech | Main Job |
| :--- | :--- | :--- | :--- |
| **Single-Hand ML** | Built | JS (MediaPipe + ONNX) | Recognize 28 single-hand mudras |
| **Double-Hand ML** | Built | Python (YOLOv8) | Recognize 16 double-hand mudras |
| **StarLight Tutor** | Built | JS (Gemini + 11 tools) | Chat teacher & app navigator |
| **Live Coach** | Built | JS (Rules + Gemini) | Real-time Ghost Mode tips & verification |
| **Weekly Planner** | Built | Python (LangGraph + SQLite) | 7-day personalized practice plans |
| **Agent Insights** | Built | JS (`traces/*.jsonl`) | Track latency, tool use & coach success |
| **Vectorless RAG** | **Planned** | Python (BM25 + Markdown) | Grounded mudra history, shlokas & lore |
| **Voice Agent** | **Planned** | JS (`speechSynthesis`) + Gemini/Python STT | Hands-free controls & spoken coaching |
