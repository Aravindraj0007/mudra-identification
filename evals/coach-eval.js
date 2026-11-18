/**
 * Runs the scripted Coach scenarios through the real Coach (rules decider, so
 * it is offline and deterministic) and scores them.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createObserver } = require('../electron/coach/detectors');
const { createDecider } = require('../electron/coach/decide');
const { createCoach } = require('../electron/coach/coach');
const { createProgressStore } = require('../electron/tutor/progress-store');
const { normalizeMudraName } = require('../js/mudra-constants');
const SCENARIOS = require('./coach-scenarios');

const FRAME_MS = 250;
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];

function shape(knowledge, target, spec) {
    const ref = knowledge.reference[target];
    const base = FINGERS.map(f => ref[f].p50);
    if (spec === 'good' || !spec) return base;
    return FINGERS.map((f, i) => (spec[f] !== undefined ? spec[f] : base[i]));
}

/** 'Pataka/2' -> every 2nd frame; 'Pataka' -> every frame */
function every(spec, i) {
    if (!spec) return null;
    const [name, n] = String(spec).split('/');
    return i % Number(n || 1) === 0 ? name : null;
}

async function runScenario(s, knowledge) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudra-coach-eval-'));
    try {
        let t = 1_700_000_000_000;
        const now = () => t;
        const store = createProgressStore(path.join(dir, 'progress.json'), { now, normalize: normalizeMudraName });
        const nudges = [];
        const coach = createCoach({
            observer: createObserver({ knowledge, normalize: normalizeMudraName }),
            decider: createDecider({ getApiKey: () => null }),
            store, knowledge, normalize: normalizeMudraName, now, logger: {},
            replan: async () => ({ status: 'awaiting_approval' }),
            emit: (n) => nudges.push(n),
        });
        if (s.muted) coach.setEnabled(false);

        let i = 0;
        for (const seg of s.script) {
            const target = seg.target || s.target || 'Pataka';
            const frames = Math.round((seg.seconds * 1000) / FRAME_MS);
            for (let k = 0; k < frames; k++, i++) {
                t += FRAME_MS;
                const hand = seg.hand ? i % Number(String(seg.hand).split('/')[1]) === 0 : true;
                coach.observeFrame({
                    target, handVisible: hand, detected: hand ? every(seg.detected, i) : null,
                    confidence: 0.85, fingers: hand ? shape(knowledge, target, seg.fingers) : null, ts: t,
                });
                await coach._idle();
            }
            if (seg.success) {
                coach.observeAttempt({ mudra: target, success: true });
                await coach._idle();
            }
        }
        const ivs = store.getInterventions();
        return { nudges, interventions: ivs };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function grade(s, r) {
    const checks = [];
    const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail });
    const types = r.nudges.map(n => n.type);
    const e = s.expect;
    if (e.nudges) add('cues', JSON.stringify(types) === JSON.stringify(e.nudges), `got [${types.join(', ')}]`);
    for (const x of e.includes || []) add(`includes ${x}`, types.includes(x), `got [${types.join(', ')}]`);
    const first = r.interventions[0];
    if (e.finger) add('finger', first?.finger === e.finger, first?.finger);
    if (e.issue) add('issue', first?.issue === e.issue, first?.issue);
    if (e.confusedWith) add('confused with', first?.confusedWith === e.confusedWith, first?.confusedWith);
    if (e.outcomes) {
        const got = r.interventions.filter(iv => iv.outcome !== 'n/a').map(iv => iv.outcome);
        add('outcomes', JSON.stringify(got) === JSON.stringify(e.outcomes), `got [${got.join(', ')}]`);
    }
    return checks;
}

async function runCoachEval(knowledge) {
    const results = [];
    for (const s of SCENARIOS) {
        const r = await runScenario(s, knowledge);
        const checks = grade(s, r);
        results.push({ id: s.id, kind: s.kind, pass: checks.every(c => c.pass), checks, cues: r.nudges.map(n => `${n.type}: ${n.message}`) });
    }
    const quiet = results.filter(r => r.kind === 'quiet');
    const cue = results.filter(r => r.kind === 'cue');
    return {
        results,
        metrics: {
            scenarios: results.length,
            passed: results.filter(r => r.pass).length,
            falseAlarmFree: `${quiet.filter(r => r.pass).length}/${quiet.length}`,
            cuesCorrect: `${cue.filter(r => r.pass).length}/${cue.length}`,
        },
    };
}

module.exports = { runCoachEval, runScenario };
