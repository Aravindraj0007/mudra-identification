const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { createPlannerClient } = require('../electron/planner/planner-client');
const { createPlannerService } = require('../electron/planner');
const { weekStartFor, dayIndex, todaySession } = require('../electron/planner/today');
const { createProgressStore } = require('../electron/tutor/progress-store');
const { createToolExecutor, createLiveState } = require('../electron/tutor/tools');
const { loadDefault } = require('../electron/tutor/mudra-knowledge');
const { buildSnapshot } = require('../electron/tutor/learner-model');
const { normalizeMudraName } = require('../js/mudra-constants');

const ROOT = path.join(__dirname, '..');
const silent = { log() {}, error() {} };
const knowledge = loadDefault(ROOT);

// ---------- fake Python process speaking the JSON-lines protocol ----------
function fakeSpawn(handler, { ready = true } = {}) {
    const spawned = [];
    const spawnImpl = (command, args, opts) => {
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => child.emit('exit', 0);
        spawned.push({ command, args, env: opts.env, child });
        let buf = '';
        child.stdin.on('data', (d) => {
            buf += d.toString();
            const lines = buf.split('\n');
            buf = lines.pop();
            for (const line of lines) {
                const req = JSON.parse(line);
                const out = handler(req, spawned.length);
                if (out !== undefined) child.stdout.write(JSON.stringify({ id: req.id, ...out }) + '\n');
            }
        });
        if (ready) setImmediate(() => child.stdout.write('{"event":"ready"}\n'));
        return child;
    };
    return { spawnImpl, spawned };
}

const cmd = () => ({ command: 'python', args: ['svc.py'] });

test('client waits for ready, sends requests and matches responses by id', async () => {
    const { spawnImpl, spawned } = fakeSpawn((req) => ({ ok: true, result: { echo: req.method, params: req.params } }));
    const client = createPlannerClient({ resolveCommand: cmd, spawnImpl, logger: silent });
    const [a, b] = await Promise.all([client.request('ping'), client.request('start', { x: 1 })]);
    assert.equal(a.echo, 'ping');
    assert.deepEqual(b.params, { x: 1 });
    assert.equal(spawned.length, 1, 'one process for many requests');
    client.stop();
});

test('client surfaces service errors and missing installation', async () => {
    const { spawnImpl } = fakeSpawn(() => ({ ok: false, error: 'No plan is waiting for approval' }));
    const client = createPlannerClient({ resolveCommand: cmd, spawnImpl, logger: silent });
    await assert.rejects(client.request('resume'), /No plan is waiting/);
    client.stop();
    const none = createPlannerClient({ resolveCommand: () => null, spawnImpl, logger: silent });
    await assert.rejects(none.request('ping'), /not installed/);
});

test('client restarts the service when the API key changes', async () => {
    let key = 'key-one';
    const { spawnImpl, spawned } = fakeSpawn(() => ({ ok: true, result: {} }));
    const client = createPlannerClient({ resolveCommand: cmd, spawnImpl, getEnv: () => ({ GEMINI_API_KEY: key }), logger: silent });
    await client.request('ping');
    await client.request('ping');
    assert.equal(spawned.length, 1);
    key = 'key-two';
    await client.request('ping');
    assert.equal(spawned.length, 2);
    assert.equal(spawned[1].env.GEMINI_API_KEY, 'key-two');
    client.stop();
});

test('client rejects in-flight requests when the process dies, then respawns', async () => {
    const { spawnImpl, spawned } = fakeSpawn((req, n) => (n === 1 ? undefined : { ok: true, result: { n } }));
    const client = createPlannerClient({ resolveCommand: cmd, spawnImpl, logger: silent });
    const inflight = client.request('start');
    await new Promise(r => setTimeout(r, 20));
    spawned[0].child.emit('exit', 1);
    await assert.rejects(inflight, /exited/);
    assert.deepEqual(await client.request('ping'), { n: 2 });
    client.stop();
});

test('client times out if the service never becomes ready', async () => {
    const { spawnImpl } = fakeSpawn(() => ({ ok: true }), { ready: false });
    const client = createPlannerClient({ resolveCommand: cmd, spawnImpl, startupTimeoutMs: 30, logger: silent });
    await assert.rejects(client.request('ping'), /did not start/);
    client.stop();
});

// ---------- dates and today's session ----------
test('weekStartFor returns the Monday of the week', () => {
    assert.equal(weekStartFor(new Date(2026, 10, 18, 1, 0).getTime()), '2026-11-16'); // Wed
    assert.equal(weekStartFor(new Date(2026, 10, 16, 0, 5).getTime()), '2026-11-16'); // Mon
    assert.equal(weekStartFor(new Date(2026, 10, 22, 23, 59).getTime()), '2026-11-16'); // Sun
    assert.equal(dayIndex('2026-11-16', new Date(2026, 10, 18, 9).getTime()), 3);
});

const PLAN = {
    week_start: '2026-11-16',
    days: [1, 2, 3, 4, 5, 6, 7].map(day => ({
        day, note: `day ${day}`,
        items: [{ activity: 'ghost', mudras: ['Suchi'], minutes: 10 }, { activity: 'flashcard', mudras: ['Pataka'], minutes: 5 }],
    })),
};

test("todaySession marks items done from today's activity only", () => {
    const now = new Date(2026, 10, 18, 20).getTime();
    const yesterday = now - 24 * 3600 * 1000;
    const data = {
        attempts: [{ mudra: 'Suchi', source: 'ghost', ts: now - 1000 }],
        activities: [{ type: 'flashcard', mudras: ['Pataka'], ts: yesterday }],
    };
    const t = todaySession(PLAN, data, now);
    assert.equal(t.day, 3);
    assert.deepEqual(t.items.map(i => i.done), [true, false]);
    assert.equal(t.doneCount, 1);
    assert.equal(todaySession(PLAN, data, new Date(2026, 10, 30).getTime()), null, 'outside the plan week');
});

// ---------- progress store plans + planner service + tools ----------
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mudra-planner-')), 'progress.json');

function setup({ now = new Date(2026, 10, 18, 10).getTime(), reply } = {}) {
    const progress = createProgressStore(tmpFile(), {
        now: () => now, singleHandNames: knowledge.listNames('single'),
        doubleHandNames: knowledge.listNames('double'), normalize: normalizeMudraName,
    });
    const requests = [];
    const client = { request: async (method, params) => { requests.push({ method, params }); return reply(method, params); } };
    const planner = createPlannerService({ client, progress, knowledge, now: () => now });
    let card = null;
    const exec = createToolExecutor({
        knowledge, progress, live: createLiveState(), planner, normalize: normalizeMudraName,
        setPendingNav: () => {}, setPlanCard: (c) => { card = c; },
    });
    return { progress, planner, exec, requests, card: () => card };
}

const draft = { status: 'awaiting_approval', source: 'ai', focus: [{ name: 'Suchi', reason: 'x' }], plan: { title: 'T', summary: 'S', days: PLAN.days } };

test('plan_practice sends learner data, shows the card and marks the draft pending', async () => {
    const s = setup({ reply: () => draft });
    s.progress.updateProfile({ name: 'Priya', level: 'beginner' });
    const r = await s.exec('plan_practice', { minutes_per_day: 20 });
    assert.equal(r.status, 'awaiting_approval');
    assert.ok(r.plan.days.length === 7);
    const { params } = s.requests[0];
    assert.equal(params.week_start, '2026-11-16');
    assert.equal(params.minutes_per_day, 20);
    assert.equal(params.profile.name, 'Priya');
    assert.ok(params.catalog.single.includes('Pataka') && params.catalog.double.includes('Anjali'));
    assert.ok(params.learner.byStatus);
    assert.equal(s.card().status, 'awaiting_approval');
    assert.equal(s.progress.getPendingPlanWeek(), '2026-11-16');
    assert.match(buildSnapshot(s.progress.getSummary()), /waiting for the student to approve/);
});

test('approving saves the plan; today session and snapshot use it', async () => {
    const approved = { status: 'approved', plan: { ...PLAN, title: 'T', focus: [] } };
    const s = setup({ reply: (m) => (m === 'start' ? draft : approved) });
    await s.exec('plan_practice', {});
    const r = await s.exec('review_plan', { action: 'approve' });
    assert.equal(r.status, 'approved');
    assert.equal(s.progress.getPendingPlanWeek(), null);
    assert.ok(s.progress.getPlanForWeek('2026-11-16'));
    const today = await s.exec('get_today_session', {});
    assert.equal(today.day, 3);
    assert.match(buildSnapshot(s.progress.getSummary()), /Weekly plan, day 3\/7 — today: ghost Suchi 10min/);
});

test('review_plan validates input; getPending skips Python when nothing is pending', async () => {
    const s = setup({ reply: () => { throw new Error('should not be called'); } });
    assert.ok((await s.exec('review_plan', { action: 'edit' })).error);
    assert.ok((await s.exec('review_plan', { action: 'delete' })).error);
    assert.deepEqual(await s.planner.getPending(), { status: 'none' });
    assert.equal(s.requests.length, 0);
    const none = await s.exec('get_today_session', {});
    assert.equal(none.active, false);
});

test('planner errors become tool errors, not crashes', async () => {
    const s = setup({ reply: () => { throw new Error('Planner service is not installed'); } });
    const r = await s.exec('plan_practice', {});
    assert.match(r.error, /not installed/);
    const off = createToolExecutor({ knowledge, progress: s.progress, live: createLiveState(), setPendingNav() {} });
    assert.match((await off('plan_practice', {})).error, /not available/);
});

// ---------- real Python service (runs only when planner/.venv exists) ----------
const venvPython = path.join(ROOT, 'planner', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
test('end-to-end with the real Python LangGraph service', { skip: !fs.existsSync(venvPython) && 'planner venv not installed', timeout: 120000 }, async () => {
    const db = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mudra-e2e-')), 'cp.sqlite');
    const client = createPlannerClient({
        resolveCommand: () => ({ command: venvPython, args: ['-I', path.join(ROOT, 'planner', 'planner_service.py')] }),
        getEnv: () => ({ GEMINI_API_KEY: '', PLANNER_DB: db }), // no key -> deterministic template plan
        logger: silent,
    });
    const s = setup({ reply: () => null });
    const planner = createPlannerService({ client, progress: s.progress, knowledge, now: () => new Date(2026, 10, 18, 10).getTime() });
    try {
        const drafted = await planner.start({ minutesPerDay: 10 });
        assert.equal(drafted.status, 'awaiting_approval');
        assert.equal(drafted.source, 'template');
        assert.equal(drafted.plan.days.length, 7);
        const pending = await planner.getPending();
        assert.equal(pending.status, 'awaiting_approval');
        const done = await planner.resume({ action: 'approve' });
        assert.equal(done.status, 'approved');
        assert.ok(s.progress.getTodaySession().items.length > 0);
    } finally {
        client.stop();
    }
});

test('a stopped process exiting late does not fail requests sent to its replacement', async () => {
    let key = 'one';
    const { spawnImpl, spawned } = fakeSpawn((req, n) => (n === 2 && req.method === 'slow' ? undefined : { ok: true, result: { n } }));
    const client = createPlannerClient({ resolveCommand: cmd, spawnImpl, getEnv: () => ({ GEMINI_API_KEY: key }), logger: silent });
    await client.request('ping');
    const oldChild = spawned[0].child;
    oldChild.kill = () => {}; // simulate an old process that exits only later
    key = 'two';
    const pending = client.request('slow'); // goes to the new process, answered later
    await new Promise(r => setTimeout(r, 20));
    oldChild.emit('exit', 0); // late exit of the stopped process
    spawned[1].child.stdout.write(JSON.stringify({ id: 2, ok: true, result: { late: true } }) + '\n');
    assert.deepEqual(await pending, { late: true });
    client.stop();
});
