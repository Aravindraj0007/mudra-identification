/**
 * Deterministic graders for agent evals. Each returns a list of checks
 * { name, pass, detail } so a report can show exactly what failed.
 */

const lower = (v) => String(v ?? '').toLowerCase();
const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;

/**
 * Expected argument value:
 *   string   -> case-insensitive equality
 *   RegExp   -> test against the string value
 *   string[] -> the argument (an array) contains all of these (case-insensitive)
 *   function -> predicate(value, allArgs)
 */
function matchArg(expected, actual, allArgs) {
    if (typeof expected === 'function') return Boolean(expected(actual, allArgs));
    if (expected instanceof RegExp) return expected.test(String(actual ?? ''));
    if (Array.isArray(expected)) {
        const have = Array.isArray(actual) ? actual.map(lower) : [];
        return expected.every(e => have.includes(lower(e)));
    }
    if (typeof expected === 'number' || typeof expected === 'boolean') return actual === expected;
    return lower(actual) === lower(expected);
}

/**
 * @param {object} expect  case expectations
 * @param {{ toolCalls: {name, args}[], reply: string, error?: string, nav?: object }} out
 */
function gradeTutor(expect = {}, out) {
    const checks = [];
    const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail });
    const called = out.toolCalls.map(c => c.name);

    add('no error', !out.error, out.error || '');
    for (const t of expect.tools || []) add(`calls ${t}`, called.includes(t), `called: [${called.join(', ')}]`);
    for (const group of expect.anyTools || []) {
        add(`calls one of ${group.join('|')}`, group.some(t => called.includes(t)), `called: [${called.join(', ')}]`);
    }
    for (const t of expect.notTools || []) add(`does not call ${t}`, !called.includes(t), `called: [${called.join(', ')}]`);
    if (expect.noTools) add('answers without tools', called.length === 0, `called: [${called.join(', ')}]`);

    for (const [tool, argsExp] of Object.entries(expect.args || {})) {
        const calls = out.toolCalls.filter(c => c.name === tool);
        for (const [key, exp] of Object.entries(argsExp)) {
            const ok = calls.some(c => matchArg(exp, c.args?.[key], c.args || {}));
            add(`${tool}.${key}`, ok, `got: ${calls.map(c => JSON.stringify(c.args?.[key])).join(', ') || 'not called'}`);
        }
    }
    if (expect.navigates !== undefined) {
        const page = out.nav?.page || null;
        add('navigation', expect.navigates === null ? page === null : page === expect.navigates, `nav: ${page}`);
    }

    const reply = out.reply || '';
    for (const re of expect.replyMatches || []) add(`reply ~ ${re}`, re.test(reply), reply.slice(0, 80));
    for (const re of expect.replyNotMatches || []) add(`reply !~ ${re}`, !re.test(reply), reply.slice(0, 80));
    const max = expect.maxWords ?? 220;
    add(`reply <= ${max} words`, words(reply) <= max, `${words(reply)} words`);
    return checks;
}

/** Live Coach cue produced by the LLM decider. */
function gradeCoachCue(trigger, ctx, decision, allowed) {
    const checks = [];
    const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail });
    const msg = decision.message || '';
    add('LLM answered (not rules)', decision.source === 'llm', decision.source);
    add('strategy allowed', allowed.includes(decision.strategy), decision.strategy);
    add('<= 30 words', words(msg) <= 30, `${words(msg)} words`);
    add('names the mudra or finger', new RegExp(`${trigger.mudra}|${trigger.finger || '^$'}`, 'i').test(msg), msg);
    if (trigger.type === 'finger_fix') {
        add('mentions the finger', new RegExp(trigger.finger, 'i').test(msg), msg);
        // too_bent must not tell them to bend/curl more; too_straight must not tell them to straighten
        const wrong = trigger.issue === 'too_bent' ? /\b(bend|curl|fold)\w*\b[^.]*\bmore\b/i : /\bstraighten\w*\b/i;
        add('direction is correct', !wrong.test(msg), msg);
    }
    if (trigger.type === 'confusion') add('mentions the other mudra', new RegExp(trigger.confusedWith, 'i').test(msg), msg);
    if (ctx.failedStrategies?.length && allowed.some(s => !ctx.failedStrategies.includes(s))) {
        add('avoids a strategy that failed', !ctx.failedStrategies.includes(decision.strategy), decision.strategy);
    }
    return checks;
}

const passed = (checks) => checks.every(c => c.pass);

module.exports = { gradeTutor, gradeCoachCue, matchArg, passed, words };
