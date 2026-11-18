const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { gradeTutor, gradeCoachCue, matchArg, passed } = require('../evals/graders');
const { runCoachEval } = require('../evals/coach-eval');
const { runTutorCase } = require('../evals/tutor-harness');
const { judgePrompt } = require('../evals/judge');
const CASES = require('../evals/tutor-cases');
const { createTracer, summarize } = require('../electron/tracing/tracer');
const { TOOL_DECLARATIONS } = require('../electron/tutor/tools');
const { loadDefault } = require('../electron/tutor/mudra-knowledge');

const knowledge = loadDefault(path.join(__dirname, '..'));

// ---------------- Coach scenarios are a CI gate ----------------

test('coach scenarios: no false alarms and every expected cue', async () => {
    const r = await runCoachEval(knowledge);
    const failed = r.results.filter(x => !x.pass).map(x => `${x.id}: ${x.checks.filter(c => !c.pass).map(c => `${c.name} ${c.detail}`).join('; ')}`);
    assert.deepEqual(failed, []);
});

// ---------------- case file sanity ----------------

test('every tutor case is well formed and only names real tools and mudras', () => {
    const tools = new Set(TOOL_DECLARATIONS.map(t => t.name));
    const ids = new Set();
    for (const c of CASES) {
        assert.ok(c.id && !ids.has(c.id), `unique id ${c.id}`);
        ids.add(c.id);
        assert.ok(typeof c.input === 'string' && c.input.length > 0);
        const named = [...(c.expect.tools || []), ...(c.expect.notTools || []), ...(c.expect.anyTools || []).flat(), ...Object.keys(c.expect.args || {})];
        for (const t of named) assert.ok(tools.has(t), `${c.id}: unknown tool ${t}`);
        for (const a of c.setup?.attempts || []) assert.ok(knowledge.lookup(a.mudra).found, `${c.id}: ${a.mudra}`);
    }
    assert.ok(CASES.length >= 25);
});

// ---------------- graders ----------------

test('argument matchers', () => {
    assert.ok(matchArg('Pataka', 'pataka'));
    assert.ok(matchArg(/shik/i, 'Shikhara'));
    assert.ok(matchArg(['Pataka', 'Tripataka'], ['tripataka', 'Pataka', 'Mayura']));
    assert.ok(!matchArg(['Pataka', 'Suchi'], ['Pataka']));
    assert.ok(matchArg(20, 20) && !matchArg(20, '20'));
    assert.ok(matchArg((_v, all) => all.second === 'B', 'A', { first: 'A', second: 'B' }));
});

test('tutor grader reports each failed expectation', () => {
    const expect = { tools: ['compare_mudras'], notTools: ['start_detection'], args: { compare_mudras: { first: /pataka/i } }, replyMatches: [/ring/i], maxWords: 5 };
    const good = gradeTutor(expect, { toolCalls: [{ name: 'compare_mudras', args: { first: 'Pataka', second: 'Tripataka' } }], reply: 'The ring finger differs.' });
    assert.ok(passed(good));
    const bad = gradeTutor(expect, { toolCalls: [{ name: 'start_detection', args: {} }], reply: 'Let us practise together right now, okay?' });
    assert.deepEqual(bad.filter(c => !c.pass).map(c => c.name),
        ['calls compare_mudras', 'does not call start_detection', 'compare_mudras.first', 'reply ~ /ring/i', 'reply <= 5 words']);
});

test('coach cue grader catches a wrong direction and a repeated failed strategy', () => {
    const t = { type: 'finger_fix', mudra: 'Pataka', finger: 'ring', issue: 'too_bent' };
    const ctx = { failedStrategies: ['direct_cue'] };
    const ok = gradeCoachCue(t, ctx, { source: 'llm', strategy: 'analogy', message: 'Let your ring finger float up long in Pataka.' }, ['direct_cue', 'analogy', 'slow_down']);
    assert.ok(passed(ok));
    const bad = gradeCoachCue(t, ctx, { source: 'llm', strategy: 'direct_cue', message: 'Bend your ring finger a bit more.' }, ['direct_cue', 'analogy', 'slow_down']);
    assert.deepEqual(bad.filter(c => !c.pass).map(c => c.name), ['direction is correct', 'avoids a strategy that failed']);
});

// ---------------- harness (fake Gemini, real tools and store) ----------------

function scriptedGemini(turns) {
    return async (_url, init) => {
        const body = JSON.parse(init.body);
        const next = turns.shift();
        const parts = typeof next === 'function' ? next(body) : next;
        return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { role: 'model', parts } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 } }) };
    };
}

test('harness runs real tools on the seeded state and grades the trajectory', async () => {
    const c = CASES.find(x => x.id === 'compare');
    const runs = [];
    const tracer = createTracer({ sink: (r) => runs.push(r) });
    let systemText = '';
    const out = await runTutorCase(c, {
        knowledge, apiKey: 'k', model: 'm', tracer,
        fetchImpl: scriptedGemini([
            (body) => { systemText = body.systemInstruction.parts[0].text; return [{ functionCall: { name: 'compare_mudras', args: { first: 'Pataka', second: 'Tripataka' } } }]; },
            [{ text: 'In Tripataka the ring finger bends; in Pataka it stays straight.' }],
        ]),
    });
    assert.equal(out.toolCalls[0].name, 'compare_mudras');
    assert.ok(out.toolCalls[0].result.fingerDifferences || out.toolCalls[0].result.first, 'real tool result');
    assert.ok(passed(gradeTutor(c.expect, out)));
    assert.match(systemText, /STUDENT SNAPSHOT/);
    const run = runs.find(r => r.id === out.runId);
    assert.equal(run.evalCase, 'compare');
    assert.deepEqual(run.tokens, { in: 200, out: 40, total: 240 });
    assert.deepEqual(run.steps.map(s => s.type), ['model', 'tool', 'model']);
});

test('harness seeds personal state and captures navigation', async () => {
    const c = CASES.find(x => x.id === 'coach-followup');
    let snapshot = '';
    const out = await runTutorCase(c, {
        knowledge, apiKey: 'k', model: 'm',
        fetchImpl: scriptedGemini([
            (body) => { snapshot = body.systemInstruction.parts[0].text; return [{ functionCall: { name: 'start_detection', args: { target_mudra: 'Pataka' } } }]; },
            [{ text: 'Kavya, let us rebuild Pataka slowly and watch the ring finger.' }],
        ]),
    });
    assert.match(snapshot, /Kavya/);
    assert.match(snapshot, /Live coach this week: Pataka: ring too bent .*did not work: direct_cue, analogy/);
    assert.equal(out.nav.page, 'pages/ghost-mode.html');
    assert.ok(passed(gradeTutor(c.expect, out)));
});

test('judge prompt contains rubric, snapshot, tool results and reply', () => {
    const p = judgePrompt({ input: 'q', rubric: 'Say the ring finger.' }, {
        snapshot: 'Name: Priya', reply: 'Straighten your ring finger.', toolCalls: [{ name: 'lookup_mudra', args: { name: 'Pataka' }, result: { found: true } }],
    });
    for (const s of ['Say the ring finger.', 'Name: Priya', 'lookup_mudra', '"found":true', 'Straighten your ring finger.']) assert.ok(p.includes(s), s);
});

// ---------------- tracer ----------------

test('tracer writes JSONL per day, reads it back, summarises and prunes old days', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'traces-'));
    fs.writeFileSync(path.join(dir, '2000-01-01.jsonl'), '{}\n');
    let t = Date.now();
    const tracer = createTracer({ dir, now: () => t });
    const r1 = tracer.startRun('tutor', { input: tracer.preview('hello '.repeat(50)) });
    r1.step('model', { latencyMs: 5, usage: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } });
    r1.step('tool', { name: 'lookup_mudra', args: { name: 'Pataka' }, latencyMs: 1 });
    t += 40;
    r1.end({ reply: 'ok', toolsUsed: ['lookup_mudra'] });
    tracer.startRun('coach', { trigger: 'finger_fix Pataka ring' }).end({ source: 'rules', strategy: 'direct_cue' });
    tracer.startRun('tutor', {}).end({ error: 'RATE_LIMITED' });

    assert.ok(!fs.existsSync(path.join(dir, '2000-01-01.jsonl')), 'old day pruned');
    const runs = tracer.readRecent();
    assert.equal(runs.length, 3);
    assert.ok(runs[0].input.length <= 120);
    assert.equal(runs[0].latencyMs, 40);

    const s = summarize(runs, [
        { type: 'finger_fix', strategy: 'direct_cue', outcome: 'helped' },
        { type: 'finger_fix', strategy: 'direct_cue', outcome: 'not_helped' },
        { type: 'finger_fix', strategy: 'analogy', outcome: 'pending' },
    ]);
    assert.equal(s.byAgent.tutor.runs, 2);
    assert.equal(s.byAgent.tutor.errorRate, 0.5);
    assert.equal(s.byAgent.tutor.tokens, 15);
    assert.deepEqual(s.byAgent.tutor.tools, { lookup_mudra: 1 });
    assert.deepEqual(s.byAgent.coach.sources, { rules: 1 });
    assert.deepEqual(s.coachStrategies, { 'finger_fix/direct_cue': { helped: 1, notHelped: 1, helpRate: 0.5 } });
    assert.equal(s.recent[0].error, 'RATE_LIMITED');
});

test('a broken trace folder never breaks the agent', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'traces-')), 'not-a-dir');
    fs.writeFileSync(file, 'x');
    const tracer = createTracer({ dir: file, logger: { error() {} } });
    assert.doesNotThrow(() => tracer.startRun('tutor').end({ reply: 'ok' }));
});
