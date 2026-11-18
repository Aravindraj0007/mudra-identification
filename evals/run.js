#!/usr/bin/env node
/**
 * Agent evals.
 *
 *   npm run eval                       Coach scenarios (offline, free)
 *   npm run eval:live                  + Tutor cases and Coach cues with real Gemini, + LLM judge
 *
 * Options: --suite=coach|tutor|cues|all  --live  --judge  --case=<id>  --repeat=<k>  --delay=<ms>
 * The live suites read GEMINI_API_KEY from the environment and cost API calls.
 * Reports: evals/reports/<timestamp>.json and .md
 */
const fs = require('fs');
const path = require('path');
const { loadDefault } = require('../electron/tutor/mudra-knowledge');
const { createTracer } = require('../electron/tracing/tracer');
const { createDecider, STRATEGIES } = require('../electron/coach/decide');
const { runCoachEval } = require('./coach-eval');
const { runTutorCase } = require('./tutor-harness');
const { gradeTutor, gradeCoachCue, passed } = require('./graders');
const { createJudge } = require('./judge');
const CASES = require('./tutor-cases');

const root = path.join(__dirname, '..');
const args = Object.fromEntries(process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v === undefined ? true : v];
}));
const live = Boolean(args.live);
const suite = args.suite || 'all';
const repeat = Math.max(1, Number(args.repeat) || 1);
const delayMs = Number(args.delay ?? 4000);
const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const apiKey = process.env.GEMINI_API_KEY || '';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : 'n/a');
const percentile = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] : null; };

/** Retry once a minute on rate limits (free tier). */
async function withRetry(fn, isLimited) {
    for (let i = 0; ; i++) {
        const r = await fn();
        if (!isLimited(r) || i >= 2) return r;
        console.log('   rate limited, waiting 60 s...');
        await sleep(60000);
    }
}

const COACH_CUES = [
    { trigger: { type: 'finger_fix', mudra: 'Pataka', finger: 'ring', issue: 'too_bent' }, ctx: { level: 'beginner' } },
    { trigger: { type: 'finger_fix', mudra: 'Pataka', finger: 'ring', issue: 'too_bent' },
        ctx: { level: 'beginner', failedStrategies: ['direct_cue'], history: [{ type: 'finger_fix', finger: 'ring', issue: 'too_bent', strategy: 'direct_cue', outcome: 'not_helped' }] } },
    { trigger: { type: 'finger_fix', mudra: 'Suchi', finger: 'middle', issue: 'too_straight' }, ctx: { level: 'intermediate' } },
    { trigger: { type: 'finger_fix', mudra: 'Mayura', finger: 'index', issue: 'too_bent' }, ctx: {} },
    { trigger: { type: 'confusion', mudra: 'Pataka', confusedWith: 'Tripataka' },
        ctx: { difference: { finger: 'ring', Pataka: 'straight', Tripataka: 'partly bent' } } },
    { trigger: { type: 'stuck', mudra: 'Shikhara', seconds: 30 }, ctx: { level: 'beginner' } },
    { trigger: { type: 'repeated_failure', mudra: 'Kartarimukha', failures: 3 }, ctx: {} },
];

async function main() {
    const knowledge = loadDefault(root);
    const runs = [];
    const tracer = createTracer({ sink: (r) => runs.push(r) });
    const report = { startedAt: new Date().toISOString(), model, live, repeat, suites: {} };
    const md = [`# Agent eval report`, '', `${report.startedAt} · model ${model}${live ? '' : ' · offline'}`, ''];

    if (live && !apiKey && suite !== 'coach') {
        console.error('Set GEMINI_API_KEY to run the live suites (they call Gemini and cost API usage).');
        process.exit(2);
    }

    // ---------- Coach scenarios (offline) ----------
    if (suite === 'all' || suite === 'coach') {
        console.log('\nCoach scenarios (offline)');
        const r = await runCoachEval(knowledge);
        for (const x of r.results) console.log(` ${x.pass ? 'PASS' : 'FAIL'} ${x.id}${x.pass ? '' : '  ' + x.checks.filter(c => !c.pass).map(c => `${c.name}: ${c.detail}`).join('; ')}`);
        console.log(` -> ${r.metrics.passed}/${r.metrics.scenarios} passed · quiet when it should be ${r.metrics.falseAlarmFree} · correct cues ${r.metrics.cuesCorrect}`);
        report.suites.coachScenarios = r;
        md.push('## Coach scenarios (offline)', '', `${r.metrics.passed}/${r.metrics.scenarios} passed. Quiet when it should be: ${r.metrics.falseAlarmFree}. Correct cues: ${r.metrics.cuesCorrect}.`, '');
    }

    // ---------- Coach cues with the real LLM ----------
    if (live && (suite === 'all' || suite === 'cues')) {
        console.log('\nCoach cues (live LLM)');
        const decider = createDecider({ getApiKey: () => apiKey, model, tracer, logger: { warn: (...a) => console.log('   ', ...a) } });
        const results = [];
        for (const { trigger, ctx } of COACH_CUES) {
            const d = await decider.decide(trigger, ctx);
            const checks = gradeCoachCue(trigger, ctx, d, STRATEGIES[trigger.type]);
            results.push({ trigger, decision: d, pass: passed(checks), checks });
            console.log(` ${passed(checks) ? 'PASS' : 'FAIL'} ${trigger.type} ${trigger.mudra}: [${d.strategy}] ${d.message}`);
            for (const c of checks.filter(x => !x.pass)) console.log(`      x ${c.name}: ${c.detail}`);
            await sleep(delayMs);
        }
        const ok = results.filter(r => r.pass).length;
        report.suites.coachCues = { results, passRate: ok / results.length };
        md.push('## Coach cues (live LLM)', '', `${ok}/${results.length} passed.`, '');
    }

    // ---------- Tutor ----------
    if (suite === 'all' || suite === 'tutor') {
        if (!live) {
            console.log('\nTutor cases: skipped (offline). Run `npm run eval:live` with GEMINI_API_KEY set.');
        } else {
            console.log(`\nTutor cases (live, ${repeat}x each${args.judge ? ', with judge' : ''})`);
            const judge = args.judge ? createJudge({ apiKey, model: process.env.GEMINI_JUDGE_MODEL || model }) : null;
            const cases = CASES.filter(c => !args.case || c.id === args.case);
            const results = [];
            for (const c of cases) {
                const trials = [];
                for (let k = 0; k < repeat; k++) {
                    const out = await withRetry(() => runTutorCase(c, { knowledge, apiKey, model, tracer }), (o) => o.error === 'RATE_LIMITED');
                    const checks = gradeTutor(c.expect, out);
                    const run = runs.find(r => r.id === out.runId);
                    let verdict = null;
                    if (judge && !out.error) {
                        await sleep(delayMs);
                        try { verdict = await judge(c, out); } catch (e) { verdict = { error: e.message }; }
                    }
                    trials.push({
                        pass: passed(checks), checks, verdict,
                        tools: out.toolCalls.map(t => t.name), reply: out.reply, error: out.error,
                        latencyMs: run?.latencyMs ?? null, tokens: run?.tokens?.total ?? 0,
                    });
                    await sleep(delayMs);
                }
                const r = { id: c.id, category: c.category, trials, passAll: trials.every(t => t.pass), passAny: trials.some(t => t.pass) };
                results.push(r);
                const t0 = trials[0];
                const j = t0.verdict && !t0.verdict.error ? `  judge ${t0.verdict.grounded}/${t0.verdict.personalised}/${t0.verdict.rubric}${t0.verdict.pass ? '' : ' FAIL'}` : '';
                console.log(` ${r.passAll ? 'PASS' : 'FAIL'} ${c.id} [${t0.tools.join(', ')}] ${t0.latencyMs ?? '?'} ms${j}`);
                for (const t of trials) for (const ch of t.checks.filter(x => !x.pass)) console.log(`      x ${ch.name}: ${ch.detail}`);
            }

            const trials = results.flatMap(r => r.trials);
            const lat = trials.map(t => t.latencyMs).filter(Number.isFinite);
            const byCat = {};
            for (const r of results) { const b = (byCat[r.category] ||= { pass: 0, total: 0 }); b.total++; if (r.passAll) b.pass++; }
            const judged = trials.map(t => t.verdict).filter(v => v && !v.error);
            const avg = (k) => (judged.length ? Math.round((judged.reduce((a, v) => a + v[k], 0) / judged.length) * 10) / 10 : null);
            const toolChecks = trials.flatMap(t => t.checks.filter(c => /^(calls|does not call|answers without|navigation|\w+\.\w+$)/.test(c.name)));
            const metrics = {
                cases: results.length,
                passAll: results.filter(r => r.passAll).length,
                [`pass@${repeat}`]: pct(results.filter(r => r.passAny).length, results.length),
                [`pass^${repeat}`]: pct(results.filter(r => r.passAll).length, results.length),
                toolAccuracy: pct(toolChecks.filter(c => c.pass).length, toolChecks.length),
                byCategory: Object.fromEntries(Object.entries(byCat).map(([k, v]) => [k, `${v.pass}/${v.total}`])),
                latencyP50Ms: percentile(lat, 0.5),
                latencyP95Ms: percentile(lat, 0.95),
                avgTokens: trials.length ? Math.round(trials.reduce((a, t) => a + t.tokens, 0) / trials.length) : 0,
                judge: judged.length ? { grounded: avg('grounded'), personalised: avg('personalised'), rubric: avg('rubric'), pass: pct(judged.filter(v => v.pass).length, judged.length) } : null,
            };
            console.log(' ->', JSON.stringify(metrics, null, 1).replace(/\n\s*/g, ' '));
            report.suites.tutor = { metrics, results };
            md.push('## Tutor (live)', '', '| metric | value |', '|---|---|',
                ...Object.entries(metrics).map(([k, v]) => `| ${k} | ${typeof v === 'object' && v ? JSON.stringify(v) : v} |`), '',
                '| case | category | result | tools | judge |', '|---|---|---|---|---|',
                ...results.map(r => { const t = r.trials[0]; const v = t.verdict && !t.verdict.error ? `${t.verdict.grounded}/${t.verdict.personalised}/${t.verdict.rubric}` : ''; return `| ${r.id} | ${r.category} | ${r.passAll ? 'pass' : 'FAIL'} | ${t.tools.join(', ')} | ${v} |`; }), '');
        }
    }

    const dir = path.join(__dirname, 'reports');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = report.startedAt.replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(dir, `${stamp}.json`), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(dir, `${stamp}.md`), md.join('\n'));
    console.log(`\nReport: evals/reports/${stamp}.md`);

    const failed = Object.values(report.suites).some(s => s.metrics ? s.metrics.passed < s.metrics.scenarios : false);
    process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
