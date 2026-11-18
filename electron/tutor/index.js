/**
 * Wires the AI tutor (agent + tools + progress store + config) into Electron IPC.
 * This is the only tutor module that depends on Electron.
 */
const fs = require('fs');
const path = require('path');
const { loadDefault } = require('./mudra-knowledge');
const { createPlannerClient } = require('../planner/planner-client');
const { createPlannerService } = require('../planner');
const { createProgressStore } = require('./progress-store');
const { TOOL_DECLARATIONS, createToolExecutor, createLiveState } = require('./tools');
const { createAgent } = require('./agent');
const { createConfig } = require('./config');
const { buildSnapshot } = require('./learner-model');
const { createObserver } = require('../coach/detectors');
const { createDecider } = require('../coach/decide');
const { createCoach } = require('../coach/coach');
const { createTracer, summarize } = require('../tracing/tracer');

const NAV_DELAY_MS = 1500;

/**
 * Where the Python LangGraph planner lives:
 * - packaged app: resources/planner-service/planner-service(.exe) built with PyInstaller
 * - development:  planner/.venv python + planner/planner_service.py
 */
function resolvePlannerCommand(appRoot) {
    const exe = process.platform === 'win32' ? 'planner-service.exe' : 'planner-service';
    if (process.resourcesPath) {
        const bundled = path.join(process.resourcesPath, 'planner-service', exe);
        if (fs.existsSync(bundled)) return { command: bundled, args: [], cwd: path.dirname(bundled) };
    }
    const plannerDir = path.join(appRoot, 'planner');
    const python = process.platform === 'win32'
        ? path.join(plannerDir, '.venv', 'Scripts', 'python.exe')
        : path.join(plannerDir, '.venv', 'bin', 'python');
    if (fs.existsSync(python)) return { command: python, args: ['-I', path.join(plannerDir, 'planner_service.py')], cwd: plannerDir };
    return null;
}

function registerTutor({ ipcMain, app, safeStorage, getWindow, appRoot }) {
    const userData = app.getPath('userData');
    const { normalizeMudraName } = require(path.join(appRoot, 'js', 'mudra-constants.js'));

    const knowledge = loadDefault(appRoot);
    const progress = createProgressStore(path.join(userData, 'progress.json'), {
        singleHandNames: knowledge.listNames('single'),
        doubleHandNames: knowledge.listNames('double'),
        normalize: normalizeMudraName,
    });
    const config = createConfig({ filePath: path.join(userData, 'tutor-config.json'), safeStorage });
    const live = createLiveState();
    const tracer = createTracer({ dir: path.join(userData, 'traces') });
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

    // Python LangGraph planner (spawned lazily; API key passed via env, never stored by Python)
    const plannerClient = createPlannerClient({
        resolveCommand: () => resolvePlannerCommand(appRoot),
        getEnv: () => ({
            GEMINI_API_KEY: config.getApiKey() || '',
            GEMINI_MODEL: model,
            PLANNER_DB: path.join(userData, 'planner-checkpoints.sqlite'),
        }),
    });
    const planner = createPlannerService({ client: plannerClient, progress, knowledge, tracer });

    let pendingNav = null;
    let planCard = null;
    const executeTool = createToolExecutor({
        knowledge,
        progress,
        live,
        planner,
        normalize: normalizeMudraName,
        setPendingNav: (nav) => { pendingNav = nav; },
        setPlanCard: (card) => { planCard = card; },
    });

    const agent = createAgent({
        getApiKey: config.getApiKey,
        executeTool,
        toolDeclarations: TOOL_DECLARATIONS,
        model,
        // Personalisation: a fresh student snapshot goes into the system prompt every turn
        getContext: () => buildSnapshot(progress.getSummary()),
        tracer,
    });

    // Live coach: watches practice frames/attempts and steps in on its own (see electron/coach)
    const plannerInstalled = Boolean(resolvePlannerCommand(appRoot));
    const coach = createCoach({
        observer: createObserver({ knowledge, normalize: normalizeMudraName }),
        decider: createDecider({ getApiKey: config.getApiKey, model, tracer }),
        store: progress,
        knowledge,
        normalize: normalizeMudraName,
        getLearner: (mudra) => {
            const s = progress.getSummary();
            return { name: s.profile?.name, level: s.profile?.level, status: s.learner.mudras[mudra]?.status || 'new' };
        },
        replan: plannerInstalled ? () => planner.start({ restart: true }) : null,
        emit: (nudge) => {
            const win = getWindow();
            if (win && !win.isDestroyed()) win.webContents.send('coach:nudge', nudge);
        },
    });

    // Only accept IPC from the app's own pages (not any file:// page or remote content)
    const rootLower = path.normalize(appRoot).toLowerCase();
    const trusted = (event) => {
        try {
            const url = new URL(event.senderFrame?.url || '');
            if (url.protocol !== 'file:') return false;
            const filePath = path.normalize(decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1'));
            return filePath.toLowerCase().startsWith(rootLower);
        } catch (_) {
            return false;
        }
    };
    const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
        if (!trusted(event)) return { error: 'FORBIDDEN' };
        return fn(...args);
    });
    const on = (channel, fn) => ipcMain.on(channel, (event, ...args) => {
        if (trusted(event)) fn(...args);
    });

    handle('tutor:send', async (text) => {
        // A second message while one is in flight must not wipe the first one's navigation/plan card
        if (agent.isBusy()) return { error: 'BUSY' };
        pendingNav = null;
        planCard = null;
        const result = await agent.send(text);
        if (!result.error && planCard) result.planCard = planCard;
        planCard = null;
        if (!result.error && pendingNav) {
            const nav = pendingNav;
            pendingNav = null;
            result.navigating = true;
            setTimeout(() => {
                const win = getWindow();
                if (win && !win.isDestroyed()) {
                    Promise.resolve()
                        .then(() => win.loadFile(path.join(appRoot, nav.page), { query: nav.query }))
                        .catch((e) => console.error('[Tutor] Navigation failed:', nav.page, e.message));
                }
            }, NAV_DELAY_MS);
        }
        return result;
    });
    handle('tutor:getHistory', () => agent.getTranscript());
    handle('tutor:reset', () => { agent.reset(); return { ok: true }; });
    handle('tutor:getStatus', () => ({ ...config.status(), model }));
    handle('tutor:setApiKey', (key) => config.setApiKey(key));
    handle('tutor:clearApiKey', () => config.clearApiKey());
    handle('progress:recordQuiz', (q) => progress.recordQuiz(q));
    handle('progress:getSummary', () => progress.getSummary());
    handle('profile:get', () => progress.getProfile());
    handle('profile:update', (p) => progress.updateProfile(p));

    // Plan card buttons (deterministic: do not depend on the LLM reading the reply)
    const plannerCall = async (fn) => {
        try {
            return await fn();
        } catch (e) {
            console.error('[Planner]', e.message);
            return { error: e.message };
        }
    };
    handle('planner:resume', (args) => plannerCall(() => planner.resume({
        action: args?.action, feedback: typeof args?.feedback === 'string' ? args.feedback.slice(0, 500) : '',
    })));
    handle('planner:getPending', () => plannerCall(() => planner.getPending()));
    handle('planner:today', () => planner.today());

    handle('coach:act', async (args) => {
        try {
            return await coach.handleAction(String(args?.id || ''), String(args?.action || ''));
        } catch (e) {
            console.error('[Coach] action failed:', e.message);
            return { error: e.message };
        }
    });
    handle('coach:setEnabled', (on) => coach.setEnabled(on === true));
    handle('coach:getStatus', () => ({ enabled: coach.isEnabled() }));
    handle('insights:get', () => summarize(
        tracer.readRecent({ days: 7 }),
        progress.getInterventions({ since: Date.now() - 7 * 24 * 60 * 60 * 1000 }),
    ));

    const safely = (label, fn) => {
        try { fn(); } catch (e) { console.error(`[Coach] ${label}:`, e.message); }
    };
    on('tutor:liveUpdate', (payload) => {
        const frame = live.update(payload);
        if (frame) safely('frame', () => coach.observeFrame(frame));
    });
    on('progress:recordAttempt', (a) => {
        const r = progress.recordAttempt(a);
        if (r.ok) safely('attempt', () => coach.observeAttempt({ mudra: a.mudra, success: Boolean(a.success) }));
    });
    on('progress:recordActivity', (a) => progress.recordActivity(a));

    console.log(`[Tutor] Ready (model ${model}, key source: ${config.status().source || 'none'}, ` +
        `planner: ${plannerInstalled ? 'available' : 'not installed'}, coach: ${coach.isEnabled() ? 'on' : 'off'})`);

    return { dispose: () => plannerClient.stop() };
}

module.exports = { registerTutor };
