/**
 * Coach scenarios: scripted camera sessions run through the real Coach
 * (detectors + policy + verification). Offline and deterministic, so they run
 * in `npm test` and measure false alarms, missed cues and outcome labelling.
 *
 * script: list of segments { seconds, fingers?, detected?, hand?, success?, target? }
 *   fingers 'good' = the target's reference shape; { ring: 0.6 } = override fingers
 * expect.nudges: trigger types in order (exact). expect.outcomes: outcome per verifiable cue.
 */

module.exports = [
    // ---------- must stay quiet (false-alarm checks) ----------
    { id: 'correct-form', kind: 'quiet', script: [{ seconds: 30, fingers: 'good', detected: 'Pataka' }], expect: { nudges: [] } },
    { id: 'nearly-there', kind: 'quiet', script: [{ seconds: 20, fingers: { ring: 0.6 }, detected: 'Pataka/2' }], expect: { nudges: [] } },
    { id: 'brief-glitch', kind: 'quiet', script: [{ seconds: 3, fingers: { ring: 0.6 } }, { seconds: 15, fingers: 'good', detected: 'Pataka' }], expect: { nudges: [] } },
    { id: 'hand-mostly-out-of-frame', kind: 'quiet', script: [{ seconds: 20, fingers: { ring: 0.6 }, hand: '1/3' }], expect: { nudges: [] } },
    { id: 'thumb-only-off', kind: 'quiet', script: [{ seconds: 12, fingers: { thumb: 0.3 } }], expect: { nudges: [] } },
    { id: 'browsing-targets', kind: 'quiet', script: [
        { seconds: 3, target: 'Pataka', fingers: { ring: 0.6 } }, { seconds: 3, target: 'Mayura', fingers: { index: 0.2 } },
        { seconds: 3, target: 'Pataka', fingers: { ring: 0.6 } }, { seconds: 3, target: 'Shikhara', fingers: { thumb: 0.2 } },
    ], expect: { nudges: [] } },
    { id: 'muted', kind: 'quiet', muted: true, script: [{ seconds: 40, fingers: { ring: 0.6 } }], expect: { nudges: [] } },

    // ---------- must step in ----------
    { id: 'ring-bent-fixed', kind: 'cue', script: [{ seconds: 7, fingers: { ring: 0.6 } }, { seconds: 8, fingers: 'good' }],
        expect: { nudges: ['finger_fix'], finger: 'ring', issue: 'too_bent', outcomes: ['helped'] } },
    { id: 'ring-bent-persists', kind: 'cue', script: [{ seconds: 55, fingers: { ring: 0.6 } }],
        expect: { nudges: ['finger_fix', 'stuck'], outcomes: ['not_helped', 'pending'] } },
    { id: 'turns-into-tripataka', kind: 'cue', script: [{ seconds: 8, fingers: 'good', detected: 'Tripataka' }, { seconds: 6, fingers: 'good', detected: 'Pataka' }],
        expect: { nudges: ['confusion'], confusedWith: 'Tripataka', outcomes: ['helped'] } },
    { id: 'stuck-then-breakthrough', kind: 'cue', script: [{ seconds: 27, fingers: 'good' }, { seconds: 0, success: true }],
        expect: { nudges: ['stuck', 'breakthrough'], outcomes: ['helped'] } },
    { id: 'mayura-index', kind: 'cue', target: 'Mayura', script: [{ seconds: 7, fingers: { index: 0.3 } }],
        expect: { nudges: ['finger_fix'], finger: 'index' } },
    { id: 'escalates-to-replan', kind: 'cue', script: [{ seconds: 125, fingers: { ring: 0.6 } }],
        expect: { includes: ['replan'] } },
];
