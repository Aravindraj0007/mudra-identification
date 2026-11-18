const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createObserver } = require('../electron/coach/detectors');
const { createDecider, ruleDecision, buildPrompt } = require('../electron/coach/decide');
const { createCoach } = require('../electron/coach/coach');
const { createProgressStore } = require('../electron/tutor/progress-store');
const { buildSnapshot } = require('../electron/tutor/learner-model');
const { loadDefault } = require('../electron/tutor/mudra-knowledge');
const { normalizeMudraName } = require('../js/mudra-constants');

const knowledge = loadDefault(path.join(__dirname, '..'));
const FRAME_MS = 250;

// Pataka: every finger straight. A ring finger at 0.6 is clearly "too_bent".
const GOOD = [0.92, 1, 1, 1, 1];
const BENT_RING = [0.92, 1, 1, 0.6, 1];

function clock(start = 1_700_000_000_000) {
    let t = start;
    return { now: () => t, advance: (ms) => { t += ms; } };
}

function feed(target, seconds, c, { fingers = GOOD, detected = null, confidence = 0.8, hand = true } = {}) {
    const triggers = [];
    for (let i = 0; i < (seconds * 1000) / FRAME_MS; i++) {
        c.advance(FRAME_MS);
        triggers.push(...target.onFrame({ target: 'Pataka', handVisible: hand, detected, confidence, fingers, ts: c.now() }));
    }
    return triggers;
}

function tmpStore(c) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-'));
    const file = path.join(dir, 'progress.json');
    const make = () => createProgressStore(file, {
        now: c.now, singleHandNames: knowledge.listNames('single'), normalize: normalizeMudraName,
    });
    return { store: make(), reopen: make, file };
}

// ---------------- detectors ----------------

test('detects a finger that stays wrong, and names the finger and direction', () => {
    const c = clock();
    const obs = createObserver({ knowledge, normalize: normalizeMudraName });
    assert.deepEqual(feed(obs, 2, c, { fingers: BENT_RING }), [], 'too early to judge');
    const t = feed(obs, 4, c, { fingers: BENT_RING }).find(x => x.type === 'finger_fix');
    assert.ok(t);
    assert.equal(t.mudra, 'Pataka');
    assert.equal(t.finger, 'ring');
    assert.equal(t.issue, 'too_bent');
});

test('stays quiet while the target is being detected often enough', () => {
    const c = clock();
    const obs = createObserver({ knowledge });
    const t = feed(obs, 8, c, { fingers: BENT_RING, detected: 'Pataka' });
    assert.deepEqual(t, []);
});

test('detects confusion with another mudra', () => {
    const c = clock();
    const obs = createObserver({ knowledge });
    const t = feed(obs, 6, c, { detected: 'Tripataka' }).find(x => x.type === 'confusion');
    assert.equal(t.confusedWith, 'Tripataka');
});

test('stuck after 25 s of trying, breakthrough on the success that follows', () => {
    const c = clock();
    const obs = createObserver({ knowledge });
    assert.ok(feed(obs, 26, c).some(x => x.type === 'stuck'));
    const after = obs.onAttempt({ mudra: 'Pataka', success: true });
    assert.equal(after[0].type, 'breakthrough');
});

test('repeated failures of the same mudra trigger once the streak reaches 3', () => {
    const obs = createObserver({ knowledge });
    assert.deepEqual(obs.onAttempt({ mudra: 'Suchi', success: false }), []);
    obs.onAttempt({ mudra: 'Suchi', success: false });
    assert.equal(obs.onAttempt({ mudra: 'Suchi', success: false })[0].type, 'repeated_failure');
});

// ---------------- decider ----------------

const okJson = (obj) => async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) });
const trigger = { type: 'finger_fix', mudra: 'Pataka', finger: 'ring', issue: 'too_bent' };

test('decider uses the LLM when its output is valid', async () => {
    const d = createDecider({ getApiKey: () => 'k', fetchImpl: okJson({ strategy: 'analogy', message: 'Let the ring finger float up.' }), logger: {} });
    const r = await d.decide(trigger, {});
    assert.deepEqual(r, { strategy: 'analogy', message: 'Let the ring finger float up.', source: 'llm' });
});

test('decider falls back to rules on a bad strategy, an HTTP error or no key', async () => {
    const quiet = { warn() {} };
    const bad = createDecider({ getApiKey: () => 'k', fetchImpl: okJson({ strategy: 'dance', message: 'x' }), logger: quiet });
    assert.equal((await bad.decide(trigger, {})).source, 'rules');
    const http = createDecider({ getApiKey: () => 'k', fetchImpl: async () => ({ ok: false, status: 500 }), logger: quiet });
    assert.equal((await http.decide(trigger, {})).source, 'rules');
    const nokey = createDecider({ getApiKey: () => null });
    const r = await nokey.decide(trigger, {});
    assert.equal(r.strategy, 'direct_cue');
    assert.match(r.message, /straighten your ring finger/);
});

test('rules skip strategies that already failed for the same problem', () => {
    assert.equal(ruleDecision(trigger, { failedStrategies: ['direct_cue'] }).strategy, 'analogy');
    assert.equal(ruleDecision(trigger, { failedStrategies: ['direct_cue', 'analogy'] }).strategy, 'slow_down');
});

test('the prompt carries earlier outcomes so the LLM can change approach', () => {
    const p = buildPrompt(trigger, { history: [{ type: 'finger_fix', finger: 'ring', issue: 'too_bent', strategy: 'direct_cue', outcome: 'not_helped' }] });
    assert.match(p, /strategy direct_cue, outcome not_helped/);
});

// ---------------- coach loop ----------------

function setupCoach({ replan = async () => ({ status: 'awaiting_approval', plan: { days: [] } }), decider } = {}) {
    const c = clock();
    const { store, reopen } = tmpStore(c);
    const nudges = [];
    const observer = createObserver({ knowledge, normalize: normalizeMudraName });
    const coach = createCoach({
        observer,
        decider: decider || createDecider({ getApiKey: () => null }),
        store,
        knowledge,
        normalize: normalizeMudraName,
        replan,
        emit: (n) => nudges.push(n),
        now: c.now,
        logger: {},
    });
    const frames = async (seconds, opts = {}) => {
        for (let i = 0; i < (seconds * 1000) / FRAME_MS; i++) {
            c.advance(FRAME_MS);
            coach.observeFrame({
                target: 'Pataka', handVisible: opts.hand !== false, detected: opts.detected || null,
                confidence: 0.8, fingers: opts.fingers || GOOD, ts: c.now(),
            });
            await coach._idle();
        }
    };
    return { c, store, reopen, coach, nudges, frames };
}

test('acts on its own, then verifies the cue helped', async () => {
    const { store, coach, nudges, frames } = setupCoach();
    await frames(6, { fingers: BENT_RING });
    assert.equal(nudges.length, 1);
    assert.equal(nudges[0].type, 'finger_fix');
    assert.deepEqual(nudges[0].actions.map(a => a.id), ['ask_tutor']);
    assert.equal(coach._pending().length, 1);

    await frames(6); // student fixes the ring finger
    assert.equal(coach._pending().length, 0);
    const [iv] = store.getInterventions({ mudra: 'Pataka' });
    assert.equal(iv.outcome, 'helped');
    assert.equal(iv.strategy, 'direct_cue');
});

test('a cue that did not help changes strategy next time, then escalates to a re-plan', async () => {
    let replanned = 0;
    const { store, coach, nudges, frames } = setupCoach({ replan: async () => { replanned++; return { status: 'awaiting_approval', plan: { days: [] } }; } });

    await frames(70, { fingers: BENT_RING }); // cue 1 fails (45 s), cooldown passes, cue 2 is sent
    const fingerCues = nudges.filter(n => n.type === 'finger_fix');
    assert.equal(fingerCues.length, 2);
    const ivs = store.getInterventions({ mudra: 'Pataka' }).filter(i => i.type === 'finger_fix');
    assert.equal(ivs[0].outcome, 'not_helped');
    assert.equal(ivs[1].strategy, 'analogy', 'avoids the strategy that failed');

    await frames(50, { fingers: BENT_RING }); // cue 2 fails too -> offer a new weekly plan
    const offer = nudges.find(n => n.type === 'replan');
    assert.ok(offer, 'escalated to the planner');
    assert.deepEqual(offer.actions.map(a => a.id), ['replan']);
    assert.deepEqual(store.getCoachFlags().map(f => f.name), ['Pataka']);

    const r = await coach.handleAction(offer.id, 'replan');
    assert.equal(r.ok, true);
    assert.equal(replanned, 1);
    assert.equal(store.getInterventions({ mudra: 'Pataka' }).find(i => i.id === offer.id).outcome, 'accepted');
});

test('only actions offered on that nudge are accepted', async () => {
    const { coach, nudges, frames } = setupCoach();
    await frames(6, { fingers: BENT_RING });
    const id = nudges[0].id;
    assert.equal((await coach.handleAction(id, 'replan')).error, 'UNKNOWN_ACTION');
    assert.equal((await coach.handleAction('nope', 'ask_tutor')).error, 'UNKNOWN_ACTION');
    const r = await coach.handleAction(id, 'ask_tutor');
    assert.match(r.question, /ring finger in Pataka/);
});

test('respects mute and the global gap between cues', async () => {
    const { coach, nudges, frames } = setupCoach();
    coach.setEnabled(false);
    await frames(10, { fingers: BENT_RING });
    assert.equal(nudges.length, 0);
    coach.setEnabled(true);
    await frames(6, { detected: 'Tripataka', fingers: BENT_RING });
    assert.equal(nudges.length, 1, 'one cue even though two patterns are present');
});

test('a success resolves pending cues as helped and celebrates', async () => {
    const { store, coach, nudges, frames, c } = setupCoach();
    await frames(26, { fingers: BENT_RING });
    c.advance(16000);
    coach.observeAttempt({ mudra: 'pataka', success: true });
    await coach._idle();
    assert.ok(store.getInterventions({ mudra: 'Pataka' }).every(i => i.outcome !== 'pending'));
    assert.equal(nudges[nudges.length - 1].type, 'breakthrough');
});

// ---------------- shared memory ----------------

test('cues left pending at shutdown reload as unknown; the tutor snapshot mentions coach results', async () => {
    const { store, reopen, frames } = setupCoach();
    await frames(6, { fingers: BENT_RING });
    assert.equal(store.getInterventions()[0].outcome, 'pending');
    const again = reopen();
    assert.equal(again.getInterventions()[0].outcome, 'unknown');
    assert.equal(again.isCoachEnabled(), true);
    const snap = buildSnapshot(again.getSummary());
    assert.match(snap, /Live coach this week: Pataka: ring too bent/);
});
