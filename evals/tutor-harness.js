/**
 * Builds the real Tutor (agent loop + real tools + real learner store) around a
 * seeded state for one eval case. Only the Python planner is replaced by a fake
 * (the planner has its own tests); Gemini is real.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAgent } = require('../electron/tutor/agent');
const { TOOL_DECLARATIONS, createToolExecutor, createLiveState } = require('../electron/tutor/tools');
const { createProgressStore } = require('../electron/tutor/progress-store');
const { buildSnapshot } = require('../electron/tutor/learner-model');
const { weekStartFor } = require('../electron/planner/today');
const { normalizeMudraName } = require('../js/mudra-constants');

const DAY_MS = 24 * 60 * 60 * 1000;

function samplePlan(weekStart) {
    const days = Array.from({ length: 7 }, (_, i) => ({
        day: i + 1,
        note: '',
        items: i === 6 ? [] : [
            { activity: 'ghost', mudras: ['Suchi'], minutes: 10 },
            { activity: 'quiz', mudras: ['Suchi', 'Pataka'], minutes: 5 },
        ],
    }));
    return { week_start: weekStart, title: 'Suchi focus week', summary: 'Fix the Suchi middle finger, keep Pataka fresh.', days };
}

function fakePlanner(progress, now) {
    const card = () => ({
        status: 'awaiting_approval', source: 'llm',
        focus: [{ name: 'Suchi', reason: 'currently learning' }],
        plan: samplePlan(weekStartFor(now())),
    });
    return {
        async start() { progress.setPendingPlanWeek(weekStartFor(now())); return card(); },
        async resume({ action }) {
            if (action === 'approve') { const c = card(); progress.savePlan(c.plan); return { ...c, status: 'approved' }; }
            if (action === 'cancel') { progress.setPendingPlanWeek(null); return { status: 'cancelled' }; }
            return card();
        },
        getPending: async () => card(),
        today: () => progress.getTodaySession(),
    };
}

function seed(setup, { knowledge, dir }) {
    let t = Date.now();
    const now = () => t;
    const at = (daysAgo, fn) => { const keep = t; t = keep - daysAgo * DAY_MS; try { fn(); } finally { t = keep; } };

    const progress = createProgressStore(path.join(dir, 'progress.json'), {
        now, singleHandNames: knowledge.listNames('single'), doubleHandNames: knowledge.listNames('double'), normalize: normalizeMudraName,
    });
    if (setup.profile) progress.updateProfile(setup.profile);
    for (const a of setup.attempts || []) {
        at(a.daysAgo || 0, () => progress.recordAttempt({ mudra: a.mudra, success: a.success, bestConfidence: a.success ? 0.9 : 0.4, source: a.source || 'ghost' }));
    }
    for (const a of setup.activities || []) at(a.daysAgo || 0, () => progress.recordActivity(a));
    for (const [mudra, list] of Object.entries(setup.struggles || {})) {
        for (const s of list) for (let i = 0; i < (s.times || 1); i++) progress.recordStruggles(mudra, [{ finger: s.finger, status: s.status }]);
    }
    for (const c of setup.coach || []) progress.recordIntervention({ ...c, source: 'rules', message: 'seed' });
    if (setup.pendingPlan) progress.setPendingPlanWeek(weekStartFor(now()));
    if (setup.approvedPlan) progress.savePlan(samplePlan(weekStartFor(now())));

    const live = createLiveState({ now });
    if (setup.live) {
        for (let i = 11; i >= 0; i--) {
            live.update({ page: 'ghost', target: setup.live.target, handVisible: true, detected: setup.live.detected, confidence: 0.8, fingers: setup.live.fingers });
        }
    }
    return { progress, live, now };
}

/**
 * Runs one case. Returns { toolCalls (full args + results), reply, error, nav, snapshot, run (trace) }.
 */
async function runTutorCase(c, { knowledge, apiKey, model, fetchImpl, tracer }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudra-eval-'));
    try {
        const { progress, live, now } = seed(c.setup || {}, { knowledge, dir });
        let nav = null;
        const execute = createToolExecutor({
            knowledge, progress, live, normalize: normalizeMudraName, now,
            planner: fakePlanner(progress, now),
            setPendingNav: (n) => { nav = n; },
        });
        const toolCalls = [];
        const executeTool = async (name, args) => {
            const result = await execute(name, args);
            toolCalls.push({ name, args, result });
            return result;
        };
        let lastRun = null;
        const agent = createAgent({
            getApiKey: () => apiKey,
            executeTool,
            toolDeclarations: TOOL_DECLARATIONS,
            model,
            fetchImpl,
            getContext: () => buildSnapshot(progress.getSummary()),
            logger: {},
            tracer: tracer && { ...tracer, startRun: (agentName, meta) => { const r = tracer.startRun(agentName, { ...meta, evalCase: c.id }); lastRun = r; return r; } },
        });
        const snapshot = buildSnapshot(progress.getSummary());
        const result = await agent.send(c.input);
        return { toolCalls, reply: result.reply || '', error: result.error || null, nav, snapshot, runId: lastRun?.id };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

module.exports = { runTutorCase, samplePlan };
