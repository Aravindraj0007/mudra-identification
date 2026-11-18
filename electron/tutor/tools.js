/**
 * Tool declarations (Gemini function calling) and their executor.
 * Every tool runs in the main process and returns a plain object; it never throws.
 */

const TOOL_DECLARATIONS = [
    {
        name: 'lookup_mudra',
        description: 'Get authoritative info about a Bharatanatyam mudra: translation, meanings/usage, how to form it (finger positions), category (single/double hand) and image path. Always use this instead of memory for mudra facts.',
        parameters: {
            type: 'object',
            properties: { name: { type: 'string', description: 'Mudra name in any spelling, e.g. Pataka, Pathaka, Musthi' } },
            required: ['name'],
        },
    },
    {
        name: 'compare_mudras',
        description: 'Compare two mudras side by side: meanings, how each is formed, and which fingers differ (from reference hand data). Use for "what is the difference between X and Y" questions.',
        parameters: {
            type: 'object',
            properties: {
                first: { type: 'string', description: 'First mudra name' },
                second: { type: 'string', description: 'Second mudra name' },
            },
            required: ['first', 'second'],
        },
    },
    {
        name: 'get_user_progress',
        description: "Get the student's full learning record: profile, status of every mudra (new/seen/learning/practiced/mastered), camera and recognition scores, finger struggles, mudras due for review, streak, recent activity, quizzes and notes from earlier sessions. The system prompt already has a short snapshot; call this for details.",
        parameters: { type: 'object', properties: {} },
    },
    {
        name: 'update_profile',
        description: "Save facts the student tells you about themselves: name, level (beginner/intermediate/advanced), goals (e.g. preparing for arangetram, learning for fitness) or preferred language. Only include fields the student actually stated.",
        parameters: {
            type: 'object',
            properties: {
                name: { type: 'string' },
                level: { type: 'string', enum: ['beginner', 'intermediate', 'advanced'] },
                goals: { type: 'string' },
                language: { type: 'string', description: 'Preferred language for replies, e.g. English, Tamil' },
            },
        },
    },
    {
        name: 'start_detection',
        description: 'Open the camera practice screen (ghost overlay) targeting one mudra. Navigation happens right after your reply, so tell the student what to do and to ask "how am I doing?" once they are holding the pose.',
        parameters: {
            type: 'object',
            properties: { target_mudra: { type: 'string', description: 'Mudra to practice' } },
            required: ['target_mudra'],
        },
    },
    {
        name: 'get_live_feedback',
        description: "Get the latest camera detection while the student practices: detected mudra, confidence, whether it matches the target, recent match rate, and per-finger straightness compared with the target's reference.",
        parameters: { type: 'object', properties: {} },
    },
    {
        name: 'start_quiz',
        description: 'Open the mudra quiz focused on the given mudras. Difficulty sets the number of questions (easy 5, medium 10, hard 15). Navigation happens right after your reply.',
        parameters: {
            type: 'object',
            properties: {
                mudras: { type: 'array', items: { type: 'string' }, description: 'Mudras to focus on' },
                difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
            },
            required: ['mudras'],
        },
    },
    {
        name: 'plan_practice',
        description: "Create (or show again) this week's personalised 7-day practice plan. A planning workflow picks focus mudras from the student's progress and drafts the plan; the student then sees a plan card with Approve / Change / Cancel buttons. Summarise the plan briefly in your reply. Use restart only if the student wants a completely new plan.",
        parameters: {
            type: 'object',
            properties: {
                minutes_per_day: { type: 'integer', description: 'Daily practice time the student wants (5-120). Ask if unknown; default 15.' },
                restart: { type: 'boolean', description: 'Discard the current draft and plan again' },
            },
        },
    },
    {
        name: 'review_plan',
        description: 'Answer the plan draft that is waiting for approval when the student replies in words: approve it, change it (pass their requested changes as feedback), or cancel it.',
        parameters: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['approve', 'edit', 'cancel'] },
                feedback: { type: 'string', description: 'Required for edit: what the student wants changed' },
            },
            required: ['action'],
        },
    },
    {
        name: 'get_today_session',
        description: "Get today's items from the approved weekly plan, with which ones are already done. Use it to guide today's practice (then start_detection / start_quiz for the next item).",
        parameters: { type: 'object', properties: {} },
    },
    {
        name: 'save_session_notes',
        description: 'Save a short summary of this tutoring session (what was practiced, problems seen, next steps) so future sessions can continue from it.',
        parameters: {
            type: 'object',
            properties: { summary: { type: 'string', description: '2-5 sentence summary' } },
            required: ['summary'],
        },
    },
];

const LIVE_STALE_MS = 3000;
const MATCH_WINDOW_MS = 5000;
const FINGER_WINDOW_MS = 1000;
const MAX_FRAMES = 20;

function createLiveState({ now = () => Date.now() } = {}) {
    const state = { recent: [] };

    /** Returns the sanitised frame (or null when the payload is invalid). */
    function update(p) {
        if (!p || typeof p !== 'object') return null;
        const fingers = Array.isArray(p.fingers) && p.fingers.length >= 5 && p.fingers.slice(0, 5).every(Number.isFinite)
            ? p.fingers.slice(0, 5)
            : null;
        const frame = {
            page: typeof p.page === 'string' ? p.page.slice(0, 20) : 'unknown',
            target: typeof p.target === 'string' ? p.target.slice(0, 60) : null,
            handVisible: Boolean(p.handVisible),
            detected: typeof p.detected === 'string' && p.detected ? p.detected.slice(0, 60) : null,
            confidence: Number.isFinite(p.confidence) ? Math.max(0, Math.min(1, p.confidence)) : 0,
            fingers,
            ts: now(),
        };
        state.recent.push(frame);
        if (state.recent.length > MAX_FRAMES) state.recent.shift();
        return frame;
    }

    return { update, frames: () => state.recent, latest: () => state.recent[state.recent.length - 1] || null };
}

function createToolExecutor({
    knowledge, progress, live, setPendingNav, planner = null, setPlanCard = () => {},
    normalize = (s) => s, now = () => Date.now(),
}) {
    const plannerOff = { error: 'The practice planner is not available on this installation.' };

    // Keep only what the model needs to describe the plan
    const forModel = (r) => ({
        status: r.status,
        source: r.source,
        focus: r.focus,
        plan: r.plan && { title: r.plan.title, summary: r.plan.summary, days: r.plan.days },
        note: r.status === 'awaiting_approval'
            ? 'The student sees this draft as a card with Approve / Change / Cancel buttons. Summarise it in 3-4 lines.'
            : undefined,
    });

    const handlers = {
        async plan_practice({ minutes_per_day, restart }) {
            if (!planner) return plannerOff;
            const result = await planner.start({ minutesPerDay: minutes_per_day, restart });
            if (result.status === 'awaiting_approval') setPlanCard(result);
            return forModel(result);
        },

        async review_plan({ action, feedback }) {
            if (!planner) return plannerOff;
            if (!['approve', 'edit', 'cancel'].includes(action)) return { error: 'action must be approve, edit or cancel' };
            if (action === 'edit' && !(typeof feedback === 'string' && feedback.trim())) {
                return { error: 'Ask the student what they want changed, then call review_plan with feedback.' };
            }
            const result = await planner.resume({ action, feedback });
            if (result.status === 'awaiting_approval') setPlanCard(result);
            return forModel(result);
        },

        get_today_session() {
            const today = progress.getTodaySession ? progress.getTodaySession() : null;
            return today || { active: false, reason: 'No approved plan covers today. Offer to create one with plan_practice.' };
        },

        lookup_mudra({ name }) {
            if (typeof name !== 'string' || !name.trim()) return { error: 'name is required' };
            return knowledge.lookup(name);
        },

        compare_mudras({ first, second }) {
            const a = knowledge.lookup(first);
            const b = knowledge.lookup(second);
            if (!a.found || !b.found) {
                return {
                    error: 'Unknown mudra',
                    ...(a.found ? {} : { firstSuggestions: a.suggestions }),
                    ...(b.found ? {} : { secondSuggestions: b.suggestions }),
                };
            }
            const brief = (m) => ({ name: m.name, hand: m.category, translation: m.translation, meaning: m.meaning, technique: m.technique });
            return {
                first: brief(a.mudra),
                second: brief(b.mudra),
                fingerDifferences: knowledge.compareFingers(a.mudra.name, b.mudra.name),
            };
        },

        get_user_progress() {
            return progress.getSummary();
        },

        update_profile(args) {
            const fields = {};
            for (const k of ['name', 'level', 'goals', 'language']) {
                if (typeof args[k] === 'string' && args[k].trim()) fields[k] = args[k];
            }
            if (Object.keys(fields).length === 0) return { error: 'No profile fields given' };
            return progress.updateProfile(fields);
        },

        start_detection({ target_mudra }) {
            const found = knowledge.lookup(target_mudra);
            if (!found.found) return { error: `Unknown mudra "${target_mudra}"`, suggestions: found.suggestions };
            const { mudra } = found;
            if (mudra.category === 'double') {
                setPendingNav({ page: 'pages/double-hand-detection.html', query: { tutor: '1' } });
                return { ok: true, target: mudra.name, willOpen: 'double-hand detection', note: 'The double-hand page has no target mode or finger feedback; ask the student to show the mudra and watch the on-screen result.' };
            }
            setPendingNav({ page: 'pages/ghost-mode.html', query: { mudra: mudra.name, tutor: '1' } });
            return { ok: true, target: mudra.name, willOpen: 'ghost practice', fingerFeedbackAvailable: knowledge.hasReference(mudra.name) };
        },

        get_live_feedback() {
            const latest = live.latest();
            const t = now();
            if (!latest || t - latest.ts > LIVE_STALE_MS) {
                return { active: false, reason: 'No camera practice is running right now. Ask the student to open practice (start_detection) and show their hand.' };
            }
            const target = latest.target;
            const windowFrames = live.frames().filter(f => t - f.ts <= MATCH_WINDOW_MS && f.target === target);
            const handFrames = windowFrames.filter(f => f.handVisible);
            const matches = handFrames.filter(f => target && normalize(f.detected || '') === target);

            let fingers = null;
            if (target) {
                const fingerFrames = windowFrames.filter(f => f.fingers && t - f.ts <= FINGER_WINDOW_MS);
                const source = fingerFrames.length ? fingerFrames : (latest.fingers ? [latest] : []);
                if (source.length) {
                    const mean = [0, 1, 2, 3, 4].map(i => source.reduce((s, f) => s + f.fingers[i], 0) / source.length);
                    fingers = knowledge.fingerFeedback(target, mean);
                    // Remember recurring finger problems for personalised coaching later
                    if (fingers && progress.recordStruggles) progress.recordStruggles(target, fingers);
                }
            }

            return {
                active: true,
                page: latest.page,
                target,
                handVisible: latest.handVisible,
                detected: latest.detected,
                confidence: Math.round(latest.confidence * 100) / 100,
                matchesTarget: Boolean(target && normalize(latest.detected || '') === target),
                recentMatchRate: handFrames.length ? Math.round((matches.length / handFrames.length) * 100) / 100 : null,
                fingers,
                caveat: 'Finger straightness is estimated from a 2D camera view; thumb values are approximate.',
            };
        },

        start_quiz({ mudras, difficulty }) {
            if (!Array.isArray(mudras) || mudras.length === 0) return { error: 'mudras must be a non-empty array' };
            const names = [];
            const ignored = [];
            for (const m of mudras.slice(0, 10)) {
                const found = typeof m === 'string' ? knowledge.lookup(m) : { found: false };
                if (found.found) names.push(found.mudra.name);
                else ignored.push(m);
            }
            if (names.length === 0) return { error: 'None of the mudras are known', ignored };
            const d = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'medium';
            setPendingNav({ page: 'pages/games/quiz.html', query: { mudras: names.join(','), difficulty: d, tutor: '1' } });
            return { ok: true, mudras: names, difficulty: d, ignored };
        },

        save_session_notes({ summary }) {
            return progress.saveNote(summary);
        },
    };

    return async function execute(name, args) {
        const handler = handlers[name];
        if (!handler) return { error: `Unknown tool: ${name}` };
        try {
            const result = await handler(args && typeof args === 'object' ? args : {});
            return result && typeof result === 'object' ? result : { result };
        } catch (e) {
            return { error: `Tool ${name} failed: ${e.message}` };
        }
    };
}

module.exports = { TOOL_DECLARATIONS, createToolExecutor, createLiveState, LIVE_STALE_MS };
