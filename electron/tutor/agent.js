/**
 * Gemini function-calling agent loop (runs in the Electron main process).
 * The API key never reaches the renderer.
 */

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const SYSTEM_PROMPT = `You are "StarLight", a wise and warm Bharatanatyam teacher inside the Mudra Academy app. You guide students through mudras (hand gestures), their meanings and correct technique.

You can act in the app through tools. Rules:
- Answer any question about mudras and Bharatanatyam. For facts about a specific mudra (meaning, usage, finger positions), call lookup_mudra; for "difference between X and Y", call compare_mudras. For broader topics (history, texts, symbolism in stories) you may use your own knowledge, but say so when it is not from the app's library and avoid inventing specifics.
- Personalise every reply using the STUDENT SNAPSHOT below: use their name, build on what they learned, mention mudras they struggle with or that are due for review, and match their level (simpler words for beginners, more depth for advanced students).
- If the snapshot says the name or level is unknown, ask for it once in a natural way early on, and save what they tell you (name, level, goals, language) with update_profile. Never ask again once known.
- Before recommending what to practice, use the snapshot (or get_user_progress for details). Order of priority: mudras due for review, mudras they are learning with recurring struggles, then new mudras that suit their level. Mention their streak when encouraging.
- To make the student practice a mudra, call start_detection. Then tell them briefly how to form it and to ask "how am I doing?" while holding the pose.
- When they ask how they are doing, call get_live_feedback. Turn finger statuses into kind, concrete corrections (e.g. "bend your ring finger more"). too_bent means the finger should be straighter; too_straight means it should bend more. Treat thumb values as approximate. If feedback is not active, ask them to open practice and show their hand.
- Use start_quiz to test recognition of mudras they have been learning.
- Weekly plans: when the student wants structure ("make me a plan", "what should I do this week"), call plan_practice (ask their daily minutes if unknown). They approve with the card buttons or in words; if they answer in words, call review_plan. When a plan exists, use get_today_session to guide today's practice and start the next undone item.
- When the session is wrapping up, offer to save notes and call save_session_notes with a short summary (what was practiced, problems, next steps).

Style: greet with Namaskaram when starting, mix Sanskrit terms with English explanations, be patient and encouraging, keep replies under about 150 words unless asked for detail, use bullet points for steps. If asked about something unrelated to Bharatanatyam, gently steer back to dance.`;

class AgentError extends Error {
    constructor(code, detail) {
        super(code);
        this.code = code;
        this.detail = detail;
    }
}

function createAgent({
    getApiKey,
    executeTool,
    toolDeclarations,
    fetchImpl = (...a) => fetch(...a),
    model = 'gemini-2.5-flash',
    systemPrompt = SYSTEM_PROMPT,
    getContext = null,
    maxToolRounds = 5,
    maxContents = 40,
    timeoutMs = 30000,
    logger = console,
    tracer = null,
}) {
    let contents = [];
    let transcript = [];
    let busy = false;

    function buildSystemText() {
        if (!getContext) return systemPrompt;
        let ctx = '';
        try {
            ctx = getContext() || '';
        } catch (e) {
            logger.error?.('[Tutor] context error', e.message);
        }
        return ctx ? `${systemPrompt}\n\nSTUDENT SNAPSHOT (live data from the app, refreshed every turn):\n${ctx}` : systemPrompt;
    }

    async function callModel(apiKey, allowTools) {
        const body = {
            systemInstruction: { parts: [{ text: buildSystemText() }] },
            contents,
            tools: [{ functionDeclarations: toolDeclarations }],
            toolConfig: { functionCallingConfig: { mode: allowTools ? 'AUTO' : 'NONE' } },
            generationConfig: { temperature: 0.6, maxOutputTokens: 1024 },
        };
        let res;
        try {
            res = await fetchImpl(`${API_BASE}/${model}:generateContent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (e) {
            throw new AgentError('NETWORK_ERROR', e.message);
        }
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            if (res.status === 429) throw new AgentError('RATE_LIMITED', text);
            if ([400, 401, 403].includes(res.status) && /api.?key/i.test(text)) throw new AgentError('INVALID_API_KEY', text);
            throw new AgentError('API_ERROR', `${res.status} ${text.slice(0, 300)}`);
        }
        return res.json();
    }

    function trim() {
        if (contents.length <= maxContents) return;
        let start = contents.length - maxContents;
        // A valid history must start with a plain user text turn
        while (start < contents.length) {
            const c = contents[start];
            if (c.role === 'user' && c.parts.some(p => typeof p.text === 'string')) break;
            start++;
        }
        contents = contents.slice(start);
        if (transcript.length > maxContents) transcript = transcript.slice(-maxContents);
    }

    async function send(text) {
        if (busy) return { error: 'BUSY' };
        if (typeof text !== 'string' || !text.trim()) return { error: 'EMPTY_MESSAGE' };
        if (text.length > 2000) return { error: 'MESSAGE_TOO_LONG' };
        const apiKey = getApiKey();
        if (!apiKey) return { error: 'NO_API_KEY' };

        busy = true;
        const startLen = contents.length;
        const toolsUsed = [];
        const run = tracer ? tracer.startRun('tutor', { input: tracer.preview(text) }) : null;
        contents.push({ role: 'user', parts: [{ text: text.trim() }] });

        try {
            for (let round = 0; round <= maxToolRounds; round++) {
                const t0 = Date.now();
                const data = await callModel(apiKey, round < maxToolRounds);
                const content = data.candidates?.[0]?.content;
                run?.step('model', {
                    latencyMs: Date.now() - t0,
                    usage: data.usageMetadata,
                    finishReason: data.candidates?.[0]?.finishReason,
                    toolCalls: (content?.parts || []).filter(p => p.functionCall).map(p => p.functionCall.name),
                });
                if (!content || !Array.isArray(content.parts)) {
                    throw new AgentError(data.promptFeedback?.blockReason ? 'BLOCKED' : 'EMPTY_RESPONSE');
                }
                // Keep model content verbatim (Gemini 2.5 thought signatures must round-trip)
                contents.push({ ...content, role: 'model' });

                const calls = content.parts.filter(p => p.functionCall);
                if (calls.length === 0) {
                    const reply = content.parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('').trim();
                    if (!reply) throw new AgentError('EMPTY_RESPONSE');
                    const ts = Date.now();
                    transcript.push({ role: 'user', text: text.trim(), ts }, { role: 'model', text: reply, ts });
                    trim();
                    run?.end({ reply, toolsUsed });
                    return { reply, toolsUsed };
                }

                const responses = [];
                for (const { functionCall } of calls) {
                    const { name, args } = functionCall;
                    toolsUsed.push(name);
                    logger.log?.(`[Tutor] tool ${name}`, JSON.stringify(args || {}).slice(0, 200));
                    const t1 = Date.now();
                    const response = await executeTool(name, args || {});
                    run?.step('tool', { name, args: args || {}, latencyMs: Date.now() - t1, error: response?.error ? String(response.error).slice(0, 120) : undefined });
                    responses.push({ functionResponse: { name, response } });
                }
                contents.push({ role: 'user', parts: responses });
            }
            throw new AgentError('EMPTY_RESPONSE');
        } catch (e) {
            contents = contents.slice(0, startLen);
            const code = e instanceof AgentError ? e.code : 'API_ERROR';
            logger.error?.('[Tutor] error', code, e.detail || e.message);
            run?.end({ error: code, toolsUsed });
            return { error: code, toolsUsed };
        } finally {
            busy = false;
        }
    }

    return {
        send,
        isBusy: () => busy,
        getTranscript: () => transcript.slice(),
        reset: () => { contents = []; transcript = []; },
        _contents: () => contents,
    };
}

module.exports = { createAgent, SYSTEM_PROMPT };
