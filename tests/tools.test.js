const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { TOOL_DECLARATIONS, createToolExecutor, createLiveState } = require('../electron/tutor/tools');
const { loadDefault } = require('../electron/tutor/mudra-knowledge');
const { normalizeMudraName } = require('../js/mudra-constants');

const knowledge = loadDefault(path.join(__dirname, '..'));

function setup() {
    let t = 1_000_000;
    const clock = () => t;
    const nav = { value: null };
    const notes = [];
    const struggles = [];
    const profiles = [];
    const progress = {
        getSummary: () => ({ totalAttempts: 0 }),
        saveNote: (s) => { notes.push(s); return { ok: true }; },
        recordStruggles: (m, f) => { struggles.push({ m, f }); return { ok: true }; },
        updateProfile: (p) => { profiles.push(p); return { ok: true, profile: p }; },
    };
    const live = createLiveState({ now: clock });
    const exec = createToolExecutor({
        knowledge, progress, live, normalize: normalizeMudraName, now: clock,
        setPendingNav: (n) => { nav.value = n; },
    });
    return { exec, live, nav, notes, struggles, profiles, advance: (ms) => { t += ms; } };
}

test('declarations are well formed', () => {
    const names = TOOL_DECLARATIONS.map(d => d.name);
    assert.deepEqual(names, ['lookup_mudra', 'compare_mudras', 'get_user_progress', 'update_profile', 'start_detection', 'get_live_feedback', 'start_quiz', 'plan_practice', 'review_plan', 'get_today_session', 'save_session_notes']);
    for (const d of TOOL_DECLARATIONS) assert.equal(d.parameters.type, 'object');
});

test('tools never throw and return objects', async () => {
    const { exec } = setup();
    assert.ok((await exec('nope', {})).error);
    assert.ok((await exec('lookup_mudra', null)).error);
    assert.ok((await exec('start_quiz', { mudras: 'Pataka' })).error);
    assert.equal(typeof (await exec('get_user_progress')), 'object');
});

test('start_detection sets ghost-mode navigation for single-hand mudras', async () => {
    const { exec, nav } = setup();
    const r = await exec('start_detection', { target_mudra: 'pathaka' });
    assert.equal(r.ok, true);
    assert.equal(r.target, 'Pataka');
    assert.deepEqual(nav.value, { page: 'pages/ghost-mode.html', query: { mudra: 'Pataka', tutor: '1' } });
});

test('start_detection handles double-hand and unknown mudras', async () => {
    const { exec, nav } = setup();
    await exec('start_detection', { target_mudra: 'Anjali' });
    assert.equal(nav.value.page, 'pages/double-hand-detection.html');
    nav.value = null;
    const bad = await exec('start_detection', { target_mudra: 'Zzzz' });
    assert.ok(bad.error);
    assert.ok(Array.isArray(bad.suggestions));
    assert.equal(nav.value, null);
});

test('get_live_feedback is inactive with no or stale frames', async () => {
    const { exec, live, advance } = setup();
    assert.equal((await exec('get_live_feedback')).active, false);
    live.update({ page: 'ghost', target: 'Pataka', handVisible: true, detected: 'Pataka', confidence: 0.9 });
    advance(4000);
    assert.equal((await exec('get_live_feedback')).active, false);
});

test('get_live_feedback reports match rate and finger feedback', async () => {
    const { exec, live, advance } = setup();
    const bentRing = [0.98, 0.99, 0.99, 0.3, 0.99];
    for (let i = 0; i < 4; i++) {
        live.update({ page: 'ghost', target: 'Pataka', handVisible: true, detected: i < 1 ? 'Pathaka' : 'Tripataka', confidence: 0.8, fingers: bentRing });
        advance(250);
    }
    const r = await exec('get_live_feedback');
    assert.equal(r.active, true);
    assert.equal(r.target, 'Pataka');
    assert.equal(r.matchesTarget, false);
    assert.equal(r.recentMatchRate, 0.25);
    assert.equal(r.fingers.find(f => f.finger === 'ring').status, 'too_bent');
});

test('start_quiz normalizes names and drops unknown ones', async () => {
    const { exec, nav } = setup();
    const r = await exec('start_quiz', { mudras: ['pathaka', 'Suchi', 'Blah'], difficulty: 'easy' });
    assert.deepEqual(r.mudras, ['Pataka', 'Suchi']);
    assert.deepEqual(r.ignored, ['Blah']);
    assert.deepEqual(nav.value.query, { mudras: 'Pataka,Suchi', difficulty: 'easy', tutor: '1' });
});

test('get_live_feedback remembers finger struggles for the target', async () => {
    const { exec, live, struggles } = setup();
    live.update({ page: 'ghost', target: 'Pataka', handVisible: true, detected: null, confidence: 0, fingers: [0.98, 0.99, 0.99, 0.3, 0.99] });
    await exec('get_live_feedback');
    assert.equal(struggles.length, 1);
    assert.equal(struggles[0].m, 'Pataka');
    assert.ok(struggles[0].f.some(f => f.finger === 'ring' && f.status === 'too_bent'));
});

test('compare_mudras returns both mudras and finger differences', async () => {
    const { exec } = setup();
    const r = await exec('compare_mudras', { first: 'Pataka', second: 'Tripataka' });
    assert.equal(r.first.name, 'Pataka');
    assert.equal(r.second.name, 'Tripataka');
    const ring = r.fingerDifferences.find(d => d.finger === 'ring');
    assert.ok(ring, 'ring finger differs between Pataka and Tripataka');
    assert.equal(ring.Pataka, 'straight');
    const bad = await exec('compare_mudras', { first: 'Pataka', second: 'Nope' });
    assert.ok(bad.error && bad.secondSuggestions);
});

test('update_profile passes only provided fields', async () => {
    const { exec, profiles } = setup();
    assert.ok((await exec('update_profile', {})).error);
    await exec('update_profile', { name: 'Priya', level: 'beginner', goals: '' });
    assert.deepEqual(profiles, [{ name: 'Priya', level: 'beginner' }]);
});

test('save_session_notes stores the summary', async () => {
    const { exec, notes } = setup();
    assert.equal((await exec('save_session_notes', { summary: 'Practiced Pataka' })).ok, true);
    assert.deepEqual(notes, ['Practiced Pataka']);
});
