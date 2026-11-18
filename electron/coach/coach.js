/**
 * The live Coach agent. It runs without being asked:
 *
 *   observe (frames, attempts) -> detect a pattern -> decide (LLM or rules)
 *   -> act (nudge on screen) -> verify (did the next frames improve?)
 *   -> remember the outcome -> escalate (offer a new weekly plan) when cues keep failing
 *
 * Outcomes are stored with the strategy used, so the next decision for the
 * same problem avoids what already failed. The Tutor and the Planner read the
 * same records (shared learner memory).
 */
const { ACTIONS } = require('./decide');

const DAY_MS = 24 * 60 * 60 * 1000;

const POLICY = {
    cooldownMs: { finger_fix: 60000, confusion: 60000, stuck: 90000, repeated_failure: 120000, breakthrough: 30000, replan: 0 },
    globalGapMs: 15000,      // at most one cue every 15 s (breakthroughs excepted)
    maxPerHour: 20,
    graceMs: 2000,           // time to react before frames count as evidence
    verifyMs: 45000,         // decide helped / not_helped within 45 s
    minEvidenceFrames: 12,   // ~3 s of visible hand
    fingerOkShare: 0.6,
    confusionClearShare: 0.2,
    escalateAfter: 2,        // not_helped cues for one mudra in 7 days -> offer a re-plan
    queuedTtlMs: 120000,
};

const VERIFIABLE = new Set(['finger_fix', 'confusion', 'stuck', 'repeated_failure']);

const ACTION_LABELS = { ask_tutor: 'Ask StarLight', replan: 'Rework my plan' };

function triggerKey(t) {
    if (t.type === 'finger_fix') return `${t.type}:${t.mudra}:${t.finger}:${t.issue}`;
    if (t.type === 'confusion') return `${t.type}:${t.mudra}:${t.confusedWith}`;
    return `${t.type}:${t.mudra}`;
}

/** Same problem = same type and same finger / confused mudra. */
function sameProblem(iv, t) {
    if (iv.type !== t.type) return false;
    if (t.type === 'finger_fix') return iv.finger === t.finger && iv.issue === t.issue;
    if (t.type === 'confusion') return iv.confusedWith === t.confusedWith;
    return true;
}

function tutorQuestion(t) {
    switch (t.type) {
        case 'finger_fix':
            return `How do I fix my ${t.finger} finger in ${t.mudra}? The coach says it is ${t.issue.replace('_', ' ')}.`;
        case 'confusion':
            return `What's the difference between ${t.mudra} and ${t.confusedWith}? My hand keeps forming ${t.confusedWith}.`;
        default:
            return `I'm stuck on ${t.mudra}. Can you break it down for me step by step?`;
    }
}

function createCoach({
    observer,
    decider,
    store,
    emit,
    knowledge = null,
    getLearner = () => ({}),
    replan = null,
    normalize = (s) => s,
    now = () => Date.now(),
    policy = {},
    logger = console,
}) {
    const p = { ...POLICY, ...policy, cooldownMs: { ...POLICY.cooldownMs, ...(policy.cooldownMs || {}) } };
    const lastByKey = new Map();
    const recentNudges = new Map(); // id -> { trigger, actions }
    let pending = [];
    let queued = [];
    let lastNudgeTs = -Infinity;
    let hourly = [];
    let inFlight = null;

    // ---------- policy ----------

    function allowed(t, ts) {
        if (!store.isCoachEnabled()) return false;
        if (inFlight) return false;
        hourly = hourly.filter(x => ts - x < 3600000);
        if (hourly.length >= p.maxPerHour) return false;
        if (t.type !== 'breakthrough' && ts - lastNudgeTs < p.globalGapMs) return false;
        const last = lastByKey.get(triggerKey(t));
        if (last !== undefined && ts - last < p.cooldownMs[t.type]) return false;
        return true;
    }

    // ---------- verify ----------

    function resolve(iv, outcome) {
        pending = pending.filter(x => x.id !== iv.id);
        store.setInterventionOutcome(iv.id, outcome);
        logger.log?.(`[Coach] ${iv.type} ${iv.mudra} -> ${outcome}`);
        if (outcome === 'not_helped') maybeEscalate(iv.mudra);
    }

    function verify(ts) {
        for (const iv of pending.slice()) {
            const since = iv.ts + p.graceMs;
            if (iv.type === 'finger_fix') {
                const ev = observer.fingerEvidence(iv.mudra, iv.finger, since, p.minEvidenceFrames);
                if (ev.n >= p.minEvidenceFrames && ev.okShare >= p.fingerOkShare) { resolve(iv, 'helped'); continue; }
            } else if (iv.type === 'confusion') {
                const ev = observer.confusionEvidence(iv.mudra, iv.confusedWith, since, p.minEvidenceFrames);
                if (ev.n >= p.minEvidenceFrames && ev.confusedShare <= p.confusionClearShare) { resolve(iv, 'helped'); continue; }
            }
            if (ts - iv.ts >= p.verifyMs) {
                // No success and no improvement while they kept trying -> not helped; they left -> unknown
                const tried = observer.visibleSince(iv.mudra, since) >= p.minEvidenceFrames;
                resolve(iv, tried ? 'not_helped' : 'unknown');
            }
        }
    }

    // ---------- escalate (closes the loop with the weekly planner) ----------

    function maybeEscalate(mudra) {
        if (!replan) return;
        const since = now() - 7 * DAY_MS;
        const history = store.getInterventions({ mudra, since });
        if (history.some(i => i.type === 'replan')) return; // offered once a week at most
        const failed = history.filter(i => i.outcome === 'not_helped');
        if (failed.length < p.escalateAfter) return;
        if (queued.some(q => q.mudra === mudra)) return;
        queued.push({ type: 'replan', mudra, notHelped: failed.length, queuedAt: now() });
    }

    // ---------- decide + act ----------

    function buildContext(t) {
        const history = store.getInterventions({ mudra: t.mudra, since: now() - 7 * DAY_MS });
        const failedStrategies = history.filter(i => sameProblem(i, t) && i.outcome === 'not_helped').map(i => i.strategy);
        let difference = null;
        if (t.type === 'confusion' && knowledge) {
            const diffs = knowledge.compareFingers(t.mudra, t.confusedWith) || [];
            difference = diffs.find(d => !d.lowReliability) || diffs[0] || null;
        }
        let learner = {};
        try { learner = getLearner(t.mudra) || {}; } catch (e) { logger.error?.('[Coach] learner context', e.message); }
        return { ...learner, history, failedStrategies, difference };
    }

    async function act(t) {
        const ts = now();
        lastByKey.set(triggerKey(t), ts);
        if (t.type !== 'breakthrough') lastNudgeTs = ts;
        hourly.push(ts);
        if (t.type === 'stuck') observer.clearStruggle();

        const ctx = buildContext(t);
        const decision = await decider.decide(t, ctx);
        const actions = (ACTIONS[t.type] || []).filter(a => a !== 'replan' || replan);
        const iv = store.recordIntervention({
            type: t.type,
            mudra: t.mudra,
            finger: t.finger,
            issue: t.issue,
            confusedWith: t.confusedWith,
            strategy: decision.strategy,
            source: decision.source,
            message: decision.message,
            latencyMs: now() - ts,
            outcome: VERIFIABLE.has(t.type) ? 'pending' : 'n/a',
            ts,
        });
        if (VERIFIABLE.has(t.type)) pending.push(iv);
        recentNudges.set(iv.id, { trigger: t, actions });
        if (recentNudges.size > 20) recentNudges.delete(recentNudges.keys().next().value);
        logger.log?.(`[Coach] ${t.type} ${t.mudra} strategy=${decision.strategy} via ${decision.source} (${iv.latencyMs} ms)`);

        emit({
            id: iv.id,
            type: t.type,
            mudra: t.mudra,
            message: decision.message,
            actions: actions.map(a => ({ id: a, label: ACTION_LABELS[a] })),
        });
        return iv;
    }

    function consider(triggers) {
        const ts = now();
        queued = queued.filter(q => ts - q.queuedAt < p.queuedTtlMs);
        const candidates = [...queued, ...triggers];
        const t = candidates.find(c => allowed(c, ts));
        if (!t) return null;
        queued = queued.filter(q => q !== t);
        inFlight = act(t)
            .catch(e => { logger.error?.('[Coach] act failed', e.message); return null; })
            .finally(() => { inFlight = null; });
        return inFlight;
    }

    // ---------- inputs ----------

    function observeFrame(frame) {
        const triggers = observer.onFrame(frame);
        verify(now());
        return consider(triggers);
    }

    function observeAttempt(attempt) {
        const triggers = observer.onAttempt(attempt);
        if (attempt && attempt.success && typeof attempt.mudra === 'string') {
            const m = normalize(attempt.mudra);
            for (const iv of pending.filter(x => x.mudra === m)) resolve(iv, 'helped');
        }
        verify(now());
        return consider(triggers);
    }

    /** A button on a nudge was clicked. Only actions offered on that nudge are accepted. */
    async function handleAction(id, action) {
        const n = recentNudges.get(id);
        if (!n || !n.actions.includes(action)) return { error: 'UNKNOWN_ACTION' };
        store.markInterventionAction(id, action);
        if (action === 'ask_tutor') return { ok: true, question: tutorQuestion(n.trigger) };
        if (action === 'replan') {
            const result = await replan();
            if (result && result.status === 'awaiting_approval') store.setInterventionOutcome(id, 'accepted');
            return { ok: true, plan: result };
        }
        return { error: 'UNKNOWN_ACTION' };
    }

    return {
        observeFrame,
        observeAttempt,
        handleAction,
        setEnabled: (on) => store.setCoachEnabled(Boolean(on)),
        isEnabled: () => store.isCoachEnabled(),
        _pending: () => pending.slice(),
        _queued: () => queued.slice(),
        _idle: () => inFlight || Promise.resolve(),
    };
}

module.exports = { createCoach, tutorQuestion, POLICY };
