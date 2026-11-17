/**
 * Wires the AI tutor (agent + tools + progress store + config) into Electron IPC.
 * This is the only tutor module that depends on Electron.
 */
const path = require('path');
const { loadDefault } = require('./mudra-knowledge');
const { createProgressStore } = require('./progress-store');
const { TOOL_DECLARATIONS, createToolExecutor, createLiveState } = require('./tools');
const { createAgent } = require('./agent');
const { createConfig } = require('./config');
const { buildSnapshot } = require('./learner-model');

const NAV_DELAY_MS = 1500;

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
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

    let pendingNav = null;
    const executeTool = createToolExecutor({
        knowledge,
        progress,
        live,
        normalize: normalizeMudraName,
        setPendingNav: (nav) => { pendingNav = nav; },
    });

    const agent = createAgent({
        getApiKey: config.getApiKey,
        executeTool,
        toolDeclarations: TOOL_DECLARATIONS,
        model,
        // Personalisation: a fresh student snapshot goes into the system prompt every turn
        getContext: () => buildSnapshot(progress.getSummary()),
    });

    // Only accept IPC from our own local pages
    const trusted = (event) => {
        const url = event.senderFrame?.url || '';
        return url.startsWith('file://');
    };
    const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
        if (!trusted(event)) return { error: 'FORBIDDEN' };
        return fn(...args);
    });
    const on = (channel, fn) => ipcMain.on(channel, (event, ...args) => {
        if (trusted(event)) fn(...args);
    });

    handle('tutor:send', async (text) => {
        pendingNav = null;
        const result = await agent.send(text);
        if (!result.error && pendingNav) {
            const nav = pendingNav;
            pendingNav = null;
            result.navigating = true;
            setTimeout(() => {
                const win = getWindow();
                if (win && !win.isDestroyed()) {
                    win.loadFile(path.join(appRoot, nav.page), { query: nav.query });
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

    on('tutor:liveUpdate', (payload) => live.update(payload));
    on('progress:recordAttempt', (a) => progress.recordAttempt(a));
    on('progress:recordActivity', (a) => progress.recordActivity(a));

    console.log(`[Tutor] Ready (model ${model}, key source: ${config.status().source || 'none'})`);
}

module.exports = { registerTutor };
