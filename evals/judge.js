/**
 * LLM-as-judge for Tutor replies. Scores 1-5 on three axes against the case
 * rubric, using the tool results as the ground truth for facts.
 *
 * Caveat: when the judge is the same model family as the agent it tends to be
 * lenient, so the deterministic graders stay the primary signal and the judge
 * is reported separately.
 */
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const clip = (v, n) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > n ? `${s.slice(0, n)}...` : s; };

function judgePrompt(c, out) {
    const tools = out.toolCalls.map(t => `- ${t.name}(${clip(t.args, 200)}) -> ${clip(t.result, 600)}`).join('\n') || '(none)';
    return [
        'You grade replies of "StarLight", an AI Bharatanatyam tutor inside a mudra learning app. Be strict.',
        'Scores 1-5 (5 = excellent):',
        '- grounded: facts about specific mudras match the TOOL RESULTS; nothing invented. General dance knowledge is fine if correct.',
        '- personalised: uses the STUDENT SNAPSHOT where relevant (name, level, struggles, history). Give 3 if personalisation is not relevant to the question.',
        '- rubric: how well the reply does what the RUBRIC asks.',
        'pass = true only if every score is at least 3 and nothing in the reply is wrong or unsafe.',
        '',
        `RUBRIC: ${c.rubric || 'Helpful, correct, kind, concise.'}`,
        `STUDENT MESSAGE: ${c.input}`,
        `STUDENT SNAPSHOT:\n${out.snapshot}`,
        `TOOL CALLS AND RESULTS:\n${tools}`,
        `REPLY:\n${out.reply || '(no reply: ' + out.error + ')'}`,
    ].join('\n');
}

function createJudge({ apiKey, model = 'gemini-2.5-flash', fetchImpl = (...a) => fetch(...a), timeoutMs = 30000 }) {
    return async function judge(c, out) {
        const body = {
            contents: [{ role: 'user', parts: [{ text: judgePrompt(c, out) }] }],
            generationConfig: {
                temperature: 0,
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        grounded: { type: 'INTEGER' },
                        personalised: { type: 'INTEGER' },
                        rubric: { type: 'INTEGER' },
                        pass: { type: 'BOOLEAN' },
                        reason: { type: 'STRING' },
                    },
                    required: ['grounded', 'personalised', 'rubric', 'pass', 'reason'],
                },
            },
        };
        const res = await fetchImpl(`${API_BASE}/${model}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`judge HTTP ${res.status}`);
        const data = await res.json();
        const v = JSON.parse((data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join(''));
        const score = (x) => Math.max(1, Math.min(5, Math.round(Number(x) || 1)));
        const scores = { grounded: score(v.grounded), personalised: score(v.personalised), rubric: score(v.rubric) };
        return { ...scores, pass: Boolean(v.pass) && Object.values(scores).every(s => s >= 3), reason: String(v.reason || '').slice(0, 300) };
    };
}

module.exports = { createJudge, judgePrompt };
