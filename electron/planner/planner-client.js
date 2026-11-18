/**
 * JSON-lines RPC client for the Python LangGraph planner service (planner/planner_service.py).
 * - Spawns the service lazily on first request; waits for {"event":"ready"}.
 * - Restarts it when the Gemini API key changes (the key is passed via env only).
 * - Rejects in-flight requests if the process dies; the next request respawns it.
 * Pure Node (child_process injectable) so it can be unit tested without Python.
 */
const { spawn: nodeSpawn } = require('child_process');

function createPlannerClient({
    resolveCommand,            // () => { command, args, cwd } | null  (null = service not installed)
    getEnv = () => ({}),       // () => extra env vars (GEMINI_API_KEY, PLANNER_DB, ...)
    spawnImpl = nodeSpawn,
    startupTimeoutMs = 60000,
    requestTimeoutMs = 120000,
    logger = console,
}) {
    let proc = null;
    let ready = null;          // Promise resolved when the service prints the ready event
    let envKey = null;         // env fingerprint the current process was started with
    let nextId = 1;
    const pending = new Map(); // id -> { resolve, reject, timer }

    function failAll(err) {
        for (const { reject, timer } of pending.values()) {
            clearTimeout(timer);
            reject(err);
        }
        pending.clear();
    }

    function stop() {
        if (proc) {
            try { proc.kill(); } catch (_) { /* already gone */ }
        }
        proc = null;
        ready = null;
        failAll(new Error('Planner service stopped'));
    }

    function start() {
        const cmd = resolveCommand();
        if (!cmd) return Promise.reject(new Error('Planner service is not installed'));
        const extraEnv = getEnv();
        envKey = JSON.stringify(extraEnv);

        const child = spawnImpl(cmd.command, cmd.args || [], {
            cwd: cmd.cwd,
            env: { ...process.env, ...extraEnv, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
            windowsHide: true,
        });
        proc = child;

        ready = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Planner service did not start in time')), startupTimeoutMs);
            let buffer = '';

            child.stdout.on('data', (chunk) => {
                buffer += chunk.toString();
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const raw of lines) {
                    const line = raw.trim();
                    if (!line) continue;
                    let msg;
                    try { msg = JSON.parse(line); } catch (_) { logger.log?.('[Planner] stdout:', line); continue; }
                    if (msg.event === 'ready') {
                        clearTimeout(timer);
                        resolve();
                        continue;
                    }
                    const req = pending.get(msg.id);
                    if (!req) continue;
                    pending.delete(msg.id);
                    clearTimeout(req.timer);
                    if (msg.ok) req.resolve(msg.result);
                    else req.reject(new Error(msg.error || 'Planner error'));
                }
            });
            child.stderr.on('data', (d) => logger.log?.('[Planner]', d.toString().trim()));
            child.stdin.on('error', (err) => logger.error?.('[Planner] stdin error:', err.message));
            // Only the current process may reset state or fail pending requests:
            // a process stopped earlier (e.g. after an API key change) must not affect its replacement.
            child.on('error', (err) => {
                clearTimeout(timer);
                reject(err);
                if (proc === child) { proc = null; ready = null; failAll(err); }
            });
            child.on('exit', (code) => {
                clearTimeout(timer);
                const err = new Error(`Planner service exited (code ${code})`);
                reject(err);
                if (proc === child) { proc = null; ready = null; failAll(err); }
            });
        });
        // A failed start (timeout, crash) resets the client so the next request respawns cleanly
        const thisReady = ready;
        thisReady.catch(() => {
            if (proc === child && ready === thisReady) stop();
        });
        return thisReady;
    }

    async function ensureRunning() {
        if (proc && ready && JSON.stringify(getEnv()) !== envKey) stop(); // API key changed
        if (!proc || !ready) await start();
        else await ready;
    }

    async function request(method, params = {}) {
        await ensureRunning();
        const id = nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`Planner request "${method}" timed out`));
            }, requestTimeoutMs);
            pending.set(id, { resolve, reject, timer });
            try {
                proc.stdin.write(JSON.stringify({ id, method, params }) + '\n');
            } catch (e) {
                pending.delete(id);
                clearTimeout(timer);
                reject(e);
            }
        });
    }

    return { request, stop, isRunning: () => Boolean(proc) };
}

module.exports = { createPlannerClient };
