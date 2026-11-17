const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../electron/tutor/agent');

const silent = { log() {}, error() {} };
const reply = (parts) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { role: 'model', parts } }] }) });
const httpError = (status, text) => ({ ok: false, status, text: async () => text });

function makeAgent(responses, opts = {}) {
    const requests = [];
    const toolCalls = [];
    const fetchImpl = async (url, init) => {
        requests.push({ url, init, body: JSON.parse(init.body) });
        const next = responses.shift();
        if (next instanceof Error) throw next;
        return next;
    };
    const agent = createAgent({
        getApiKey: () => ('apiKey' in opts ? opts.apiKey : 'test-key-1234567890abcdef'),
        executeTool: async (name, args) => { toolCalls.push({ name, args }); return { ok: true, name }; },
        toolDeclarations: [{ name: 'lookup_mudra', parameters: { type: 'object', properties: {} } }],
        fetchImpl,
        logger: silent,
        ...opts,
    });
    return { agent, requests, toolCalls };
}

test('plain text reply', async () => {
    const { agent, requests } = makeAgent([reply([{ text: 'Namaskaram!' }])]);
    const r = await agent.send('hello');
    assert.equal(r.reply, 'Namaskaram!');
    assert.deepEqual(r.toolsUsed, []);
    assert.equal(requests.length, 1);
    assert.deepEqual(agent.getTranscript().map(m => m.role), ['user', 'model']);
});

test('API key goes in a header, not the URL', async () => {
    const { agent, requests } = makeAgent([reply([{ text: 'ok' }])]);
    await agent.send('hi');
    assert.equal(requests[0].init.headers['x-goog-api-key'], 'test-key-1234567890abcdef');
    assert.ok(!requests[0].url.includes('test-key'));
});

test('function call is executed and its response is sent back', async () => {
    const callContent = [{ functionCall: { name: 'lookup_mudra', args: { name: 'Pataka' } }, thoughtSignature: 'sig123' }];
    const { agent, requests, toolCalls } = makeAgent([reply(callContent), reply([{ text: 'Pataka means flag.' }])]);
    const r = await agent.send('What is Pataka?');
    assert.equal(r.reply, 'Pataka means flag.');
    assert.deepEqual(r.toolsUsed, ['lookup_mudra']);
    assert.deepEqual(toolCalls, [{ name: 'lookup_mudra', args: { name: 'Pataka' } }]);

    const second = requests[1].body.contents;
    assert.equal(second[1].role, 'model');
    assert.equal(second[1].parts[0].thoughtSignature, 'sig123', 'model content kept verbatim');
    assert.deepEqual(second[2].parts[0].functionResponse, { name: 'lookup_mudra', response: { ok: true, name: 'lookup_mudra' } });
});

test('parallel function calls in one turn', async () => {
    const parts = [
        { functionCall: { name: 'a', args: {} } },
        { functionCall: { name: 'b', args: {} } },
    ];
    const { agent, requests } = makeAgent([reply(parts), reply([{ text: 'done' }])]);
    const r = await agent.send('go');
    assert.deepEqual(r.toolsUsed, ['a', 'b']);
    assert.equal(requests[1].body.contents[2].parts.length, 2);
});

test('tool rounds are capped and the final round disables tools', async () => {
    const call = () => reply([{ functionCall: { name: 'lookup_mudra', args: {} } }]);
    const { agent, requests } = makeAgent([call(), call(), reply([{ text: 'final' }])], { maxToolRounds: 2 });
    const r = await agent.send('loop');
    assert.equal(r.reply, 'final');
    assert.equal(requests.length, 3);
    assert.equal(requests[0].body.toolConfig.functionCallingConfig.mode, 'AUTO');
    assert.equal(requests[2].body.toolConfig.functionCallingConfig.mode, 'NONE');
});

test('thought parts are not shown in the reply', async () => {
    const { agent } = makeAgent([reply([{ text: 'thinking...', thought: true }, { text: 'Answer' }])]);
    assert.equal((await agent.send('q')).reply, 'Answer');
});

test('errors map to codes and roll back history', async () => {
    const { agent } = makeAgent([httpError(429, 'quota'), httpError(400, 'API key not valid'), new Error('offline')]);
    assert.equal((await agent.send('a')).error, 'RATE_LIMITED');
    assert.equal((await agent.send('b')).error, 'INVALID_API_KEY');
    assert.equal((await agent.send('c')).error, 'NETWORK_ERROR');
    assert.equal(agent._contents().length, 0);
    assert.equal(agent.getTranscript().length, 0);
});

test('missing key fails fast without calling the API', async () => {
    const { agent, requests } = makeAgent([], { apiKey: null });
    assert.equal((await agent.send('hi')).error, 'NO_API_KEY');
    assert.equal(requests.length, 0);
});

test('rejects empty and overlong messages', async () => {
    const { agent } = makeAgent([]);
    assert.equal((await agent.send('  ')).error, 'EMPTY_MESSAGE');
    assert.equal((await agent.send('x'.repeat(2001))).error, 'MESSAGE_TOO_LONG');
});

test('student snapshot is injected into the system prompt every turn', async () => {
    let snapshot = 'Name: Priya | level: beginner';
    const { agent, requests } = makeAgent([reply([{ text: 'a' }]), reply([{ text: 'b' }])], { getContext: () => snapshot });
    await agent.send('hi');
    snapshot = 'Name: Priya | level: intermediate';
    await agent.send('again');
    const sys = (i) => requests[i].body.systemInstruction.parts[0].text;
    assert.match(sys(0), /STUDENT SNAPSHOT[\s\S]*level: beginner/);
    assert.match(sys(1), /level: intermediate/);
});

test('a failing context provider does not break the chat', async () => {
    const { agent } = makeAgent([reply([{ text: 'still works' }])], { getContext: () => { throw new Error('boom'); } });
    assert.equal((await agent.send('hi')).reply, 'still works');
});

test('history trimming never starts on a function response', async () => {
    const responses = [];
    for (let i = 0; i < 6; i++) {
        responses.push(reply([{ functionCall: { name: 'lookup_mudra', args: {} } }]), reply([{ text: `r${i}` }]));
    }
    const { agent } = makeAgent(responses, { maxContents: 6 });
    for (let i = 0; i < 6; i++) await agent.send(`q${i}`);
    const contents = agent._contents();
    assert.ok(contents.length <= 6);
    assert.equal(contents[0].role, 'user');
    assert.equal(typeof contents[0].parts[0].text, 'string');
});
