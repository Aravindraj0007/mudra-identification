/**
 * Coach perception: turns the stream of live frames (about 4 per second from
 * ghost mode) and attempt results into "triggers", i.e. moments where a
 * teacher would step in. Pure module (no Electron, no LLM) so it is fast,
 * deterministic and unit tested.
 *
 * Frame: { target, handVisible, detected, confidence, fingers[5], ts }
 * Attempt: { mudra, success, ts }
 */

const DEFAULTS = {
    windowMs: 8000,          // look at the last 8 seconds
    minVisibleFrames: 16,    // ~4 s of a visible hand before judging anything
    minVisibleRatio: 0.6,
    matchOkShare: 0.3,       // the target is detected this often -> they are nearly there, stay quiet
    fingerShare: 0.6,        // the same finger is wrong in 60% of frames
    confusionShare: 0.5,     // another mudra is detected in 50% of frames
    confusionMinConf: 0.5,
    stuckMs: 25000,          // 25 s of trying without success
    breakthroughMs: 15000,   // success after at least 15 s of struggle
    failureStreak: 3,
    stillWrongFrames: 4,     // the problem must still be there in the latest ~1 s (do not correct what is already fixed)
    maxFrames: 120,          // ~30 s kept for outcome checks
    maxFrameGapMs: 1000,
};

function createObserver({ knowledge, normalize = (s) => s, options = {} } = {}) {
    const o = { ...DEFAULTS, ...options };
    let target = null;
    let frames = [];
    let struggleMs = 0;      // effort since the last success (for breakthroughs)
    let stuckMs = 0;         // effort since the last success or "stuck" cue
    let lastVisibleTs = null;
    const failStreak = {};

    function resetTarget(next) {
        target = next;
        frames = [];
        struggleMs = 0;
        stuckMs = 0;
        lastVisibleTs = null;
    }

    /** Per-frame finger statuses, ignoring the thumb (its estimate is unreliable). */
    function fingerIssues(frame) {
        if (!frame.fingers || !knowledge) return null;
        const fb = knowledge.fingerFeedback(frame.target, frame.fingers);
        return fb ? fb.filter(f => !f.lowReliability) : null;
    }

    function windowFrames(now) {
        return frames.filter(f => f.ts >= now - o.windowMs && f.handVisible);
    }

    function onFrame(frame) {
        if (!frame || !frame.target) {
            if (target) resetTarget(null);
            return [];
        }
        const t = normalize(frame.target);
        if (t !== target) resetTarget(t);
        const f = { ...frame, target: t, detected: frame.detected ? normalize(frame.detected) : null };
        if (f.handVisible) f.issues = fingerIssues(f);
        frames.push(f);
        if (frames.length > o.maxFrames) frames.shift();

        if (f.handVisible) {
            if (lastVisibleTs !== null) {
                const dt = Math.min(o.maxFrameGapMs, Math.max(0, f.ts - lastVisibleTs));
                struggleMs += dt;
                stuckMs += dt;
            }
            lastVisibleTs = f.ts;
        } else {
            lastVisibleTs = null;
        }

        const visible = windowFrames(f.ts);
        const span = frames.filter(x => x.ts >= f.ts - o.windowMs);
        if (visible.length < o.minVisibleFrames || visible.length / span.length < o.minVisibleRatio) return [];

        const matches = visible.filter(x => x.detected === t).length;
        if (matches / visible.length >= o.matchOkShare) return []; // nearly there: do not interrupt

        const triggers = [];

        // 1. The same finger is wrong most of the time
        const withFingers = visible.filter(x => Array.isArray(x.issues));
        if (withFingers.length >= o.minVisibleFrames) {
            const counts = {};
            const observed = {};
            for (const x of withFingers) {
                for (const fi of x.issues) {
                    if (fi.status === 'ok') continue;
                    const key = `${fi.finger}:${fi.status}`;
                    counts[key] = (counts[key] || 0) + 1;
                    (observed[key] ||= []).push(fi.observed);
                }
            }
            const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
            const stillWrong = (key) => withFingers.slice(-o.stillWrongFrames)
                .every(x => x.issues.some(fi => `${fi.finger}:${fi.status}` === key));
            if (top && top[1] / withFingers.length >= o.fingerShare && stillWrong(top[0])) {
                const [finger, issue] = top[0].split(':');
                const obs = observed[top[0]];
                const expected = withFingers[0].issues.find(fi => fi.finger === finger)?.expected;
                triggers.push({
                    type: 'finger_fix', mudra: t, finger, issue,
                    share: round(top[1] / withFingers.length),
                    observed: round(obs.reduce((a, b) => a + b, 0) / obs.length),
                    expected,
                });
            }
        }

        // 2. The classifier keeps seeing a different mudra
        const others = {};
        for (const x of visible) {
            if (x.detected && x.detected !== t && x.confidence >= o.confusionMinConf) others[x.detected] = (others[x.detected] || 0) + 1;
        }
        const topOther = Object.entries(others).sort((a, b) => b[1] - a[1])[0];
        const stillConfused = (name) => visible.slice(-o.stillWrongFrames).filter(x => x.detected === name).length >= o.stillWrongFrames / 2;
        if (topOther && topOther[1] / visible.length >= o.confusionShare && stillConfused(topOther[0])) {
            triggers.push({ type: 'confusion', mudra: t, confusedWith: topOther[0], share: round(topOther[1] / visible.length) });
        }

        // 3. Trying for a long time without success
        if (stuckMs >= o.stuckMs) triggers.push({ type: 'stuck', mudra: t, seconds: Math.round(struggleMs / 1000) });

        return triggers;
    }

    function onAttempt(a) {
        if (!a || typeof a.mudra !== 'string') return [];
        const m = normalize(a.mudra);
        const triggers = [];
        if (a.success) {
            const struggled = m === target ? struggleMs : 0;
            if (struggled >= o.breakthroughMs || (failStreak[m] || 0) >= 2) {
                triggers.push({ type: 'breakthrough', mudra: m, seconds: Math.round(struggled / 1000) });
            }
            failStreak[m] = 0;
            if (m === target) { struggleMs = 0; stuckMs = 0; frames = []; lastVisibleTs = null; }
        } else {
            failStreak[m] = (failStreak[m] || 0) + 1;
            if (failStreak[m] >= o.failureStreak) triggers.push({ type: 'repeated_failure', mudra: m, failures: failStreak[m] });
        }
        return triggers;
    }

    /** Evidence after a cue: share of the latest `lastN` frames (after `since`) where the finger was fine. */
    function fingerEvidence(mudra, finger, since, lastN = Infinity) {
        const xs = frames.filter(x => x.target === mudra && x.ts >= since && x.handVisible && Array.isArray(x.issues)).slice(-lastN);
        const ok = xs.filter(x => x.issues.find(fi => fi.finger === finger)?.status === 'ok').length;
        return { n: xs.length, okShare: xs.length ? ok / xs.length : 0 };
    }

    /** Evidence after a cue: share of the latest `lastN` frames (after `since`) still detected as the other mudra. */
    function confusionEvidence(mudra, other, since, lastN = Infinity) {
        const xs = frames.filter(x => x.target === mudra && x.ts >= since && x.handVisible).slice(-lastN);
        const bad = xs.filter(x => x.detected === other).length;
        return { n: xs.length, confusedShare: xs.length ? bad / xs.length : 0 };
    }

    function visibleSince(mudra, since) {
        return frames.filter(x => x.target === mudra && x.ts >= since && x.handVisible).length;
    }

    return {
        onFrame, onAttempt, fingerEvidence, confusionEvidence, visibleSince,
        /** Restart the clock after a cue so the same pattern is not re-reported immediately. */
        clearStruggle: () => { stuckMs = 0; },
        currentTarget: () => target,
    };
}

const round = (v) => Math.round(v * 100) / 100;

module.exports = { createObserver, DEFAULTS };
