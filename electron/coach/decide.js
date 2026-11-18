/**
 * Coach decision step: given a trigger and what was already tried for this
 * mudra, choose a teaching strategy and write a one-line cue.
 *
 * - LLM path: Gemini with a JSON response schema (strategy must be one of the
 *   strategies allowed for this trigger).
 * - Rules path: used when there is no API key, the call fails or times out, or
 *   the output is invalid. It also avoids strategies that already failed.
 *
 * The decision never contains free-form actions: the app's actions are chosen
 * deterministically from the trigger type (see ACTIONS).
 */

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const STRATEGIES = {
    finger_fix: ['direct_cue', 'analogy', 'slow_down'],
    confusion: ['compare', 'slow_down'],
    stuck: ['slow_down', 'encourage'],
    repeated_failure: ['slow_down', 'encourage'],
    breakthrough: ['encourage'],
    replan: ['plan_change'],
};

/** Buttons the toast may show for each trigger (the coach never invents actions). */
const ACTIONS = {
    finger_fix: ['ask_tutor'],
    confusion: ['ask_tutor'],
    stuck: ['ask_tutor'],
    repeated_failure: ['ask_tutor'],
    breakthrough: [],
    replan: ['replan'],
};

const MAX_MESSAGE = 160;

function fixWord(issue) {
    return issue === 'too_bent' ? 'straighten' : 'bend';
}

/** Deterministic cue for each strategy. `t` is the trigger, `ctx.difference` an optional finger contrast. */
function templateMessage(strategy, t, ctx = {}) {
    const m = t.mudra;
    switch (strategy) {
        case 'direct_cue':
            return `${m}: ${fixWord(t.issue)} your ${t.finger} finger a little more.`;
        case 'analogy':
            return t.issue === 'too_bent'
                ? `${m}: imagine a thread gently pulling your ${t.finger} fingertip away from the palm. Let it lengthen.`
                : `${m}: let your ${t.finger} finger curl softly, as if holding a small flower.`;
        case 'slow_down':
            return t.type === 'finger_fix'
                ? `Relax the hand, then rebuild ${m} one finger at a time. Place the ${t.finger} finger last and check it.`
                : `Pause and shake out the hand. Then form ${m} slowly, one finger at a time, against the ghost outline.`;
        case 'compare': {
            const d = ctx.difference;
            if (d) return `That looks like ${t.confusedWith}. In ${m} the ${d.finger} finger is ${d[m]}, not ${d[t.confusedWith]}.`;
            return `That looks like ${t.confusedWith}, not ${m}. Compare your hand with the ghost outline finger by finger.`;
        }
        case 'encourage':
            return t.type === 'breakthrough'
                ? `There it is: ${m}! Remember how that felt and repeat it twice more.`
                : `${m} takes patience. Take a breath, keep the wrist steady and try again.`;
        case 'plan_change':
            return `${m} keeps resisting the quick fixes. Want me to rework this week's plan to give it more time?`;
        default:
            return `Keep going with ${m}.`;
    }
}

/** Rules: first allowed strategy that has not already failed for this mudra (and finger). */
function ruleDecision(t, ctx = {}) {
    const allowed = STRATEGIES[t.type] || ['encourage'];
    const failed = new Set(ctx.failedStrategies || []);
    const strategy = allowed.find(s => !failed.has(s)) || allowed[allowed.length - 1];
    return { strategy, message: templateMessage(strategy, t, ctx), source: 'rules' };
}

function describeHistory(ctx) {
    const h = ctx.history || [];
    if (!h.length) return 'No earlier cues for this mudra.';
    return h.slice(-6).map(i => `- ${i.type}${i.finger ? ` (${i.finger} ${i.issue})` : ''}: strategy ${i.strategy}, outcome ${i.outcome}`).join('\n');
}

function buildPrompt(t, ctx) {
    const allowed = STRATEGIES[t.type];
    return [
        'You are the live practice coach in a Bharatanatyam mudra app. The student is holding their hand up to the camera right now.',
        'Write ONE short spoken-style cue (max 25 words). Be warm, concrete and physical. No greetings, no emojis, no lists.',
        `Choose strategy from: ${allowed.join(', ')}. Do NOT repeat a strategy whose outcome was not_helped for the same problem; try a different angle.`,
        'Strategies: direct_cue = say exactly which finger to move and how; analogy = a vivid image; slow_down = reset and rebuild step by step; compare = contrast with the mudra they are making instead; encourage = acknowledge effort or success; plan_change = offer to rework the weekly plan.',
        'Finger issue words: too_bent means the finger must be straighter; too_straight means it must bend more. Never invent finger facts beyond the data below.',
        '',
        `SITUATION: ${JSON.stringify(t)}`,
        ctx.difference ? `FINGER DIFFERENCE (reference data): ${JSON.stringify(ctx.difference)}` : '',
        `STUDENT: level ${ctx.level || 'unknown'}${ctx.name ? `, name ${ctx.name}` : ''}; status of ${t.mudra}: ${ctx.status || 'unknown'}`,
        'EARLIER CUES FOR THIS MUDRA (most recent last):',
        describeHistory(ctx),
    ].filter(Boolean).join('\n');
}

function createDecider({
    getApiKey = () => null,
    fetchImpl = (...a) => fetch(...a),
    model = 'gemini-2.5-flash',
    timeoutMs = 6000,
    logger = console,
    tracer = null,
} = {}) {
    async function decide(trigger, ctx = {}) {
        const label = `${trigger.type} ${trigger.mudra}${trigger.finger ? ` ${trigger.finger}` : ''}`;
        const run = tracer ? tracer.startRun('coach', { trigger: label }) : null;
        const finish = (d, extra = {}) => { run?.end({ source: d.source, strategy: d.strategy, ...extra }); return d; };
        const fallback = (reason) => finish(ruleDecision(trigger, ctx), reason ? { fallbackReason: reason } : {});
        const allowed = STRATEGIES[trigger.type];
        const apiKey = getApiKey();
        if (!apiKey || !allowed) return fallback(apiKey ? 'unknown trigger' : 'no api key');
        // A breakthrough or plan offer is fully determined: no need to spend an LLM call
        if (allowed.length === 1 && trigger.type !== 'finger_fix') return fallback();

        const body = {
            contents: [{ role: 'user', parts: [{ text: buildPrompt(trigger, ctx) }] }],
            generationConfig: {
                temperature: 0.7,
                maxOutputTokens: 200,
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        strategy: { type: 'STRING', enum: allowed },
                        message: { type: 'STRING' },
                    },
                    required: ['strategy', 'message'],
                },
                thinkingConfig: { thinkingBudget: 0 },
            },
        };
        const t0 = Date.now();
        try {
            const res = await fetchImpl(`${API_BASE}/${model}:generateContent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            run?.step('model', { latencyMs: Date.now() - t0, usage: data.usageMetadata });
            const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
            const out = JSON.parse(text);
            const message = typeof out.message === 'string' ? out.message.replace(/\s+/g, ' ').trim() : '';
            if (!allowed.includes(out.strategy) || !message) throw new Error('invalid decision');
            return finish({ strategy: out.strategy, message: message.slice(0, MAX_MESSAGE), source: 'llm' });
        } catch (e) {
            logger.warn?.('[Coach] LLM decision failed, using rules:', e.message);
            return fallback(String(e.message).slice(0, 80));
        }
    }

    return { decide };
}

module.exports = { createDecider, ruleDecision, templateMessage, buildPrompt, STRATEGIES, ACTIONS };
