const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createProgressStore } = require('../electron/tutor/progress-store');
const { buildSnapshot, statusFor } = require('../electron/tutor/learner-model');
const { normalizeMudraName, findMudrasInText } = require('../js/mudra-constants');

const DAY = 24 * 60 * 60 * 1000;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mudra-learner-')), 'progress.json');

function makeStore(clock) {
    return createProgressStore(tmpFile(), {
        now: () => clock.t,
        singleHandNames: ['Pataka', 'Suchi', 'Arala', 'Mushti'],
        doubleHandNames: ['Anjali'],
        normalize: normalizeMudraName,
    });
}

test('status ladder: new -> seen -> learning -> practiced -> mastered', () => {
    const clock = { t: Date.now() };
    const store = makeStore(clock);
    const status = (m) => store.getSummary().learner.mudras[m]?.status || 'new';

    assert.equal(status('Pataka'), 'new');
    store.recordActivity({ type: 'library_view', mudras: ['Pataka'] });
    assert.equal(status('Pataka'), 'seen');
    store.recordAttempt({ mudra: 'Pataka', success: false });
    assert.equal(status('Pataka'), 'learning');
    store.recordAttempt({ mudra: 'Pataka', success: true });
    store.recordAttempt({ mudra: 'Pataka', success: true });
    assert.equal(status('Pataka'), 'practiced');
    // Mastery needs recognition too (single-hand: camera AND recognition)
    store.recordAttempt({ mudra: 'Pataka', success: true });
    store.recordAttempt({ mudra: 'Pataka', success: true });
    assert.equal(status('Pataka'), 'practiced');
    store.recordActivity({ type: 'flashcard', mudras: ['Pataka'], correct: true });
    store.recordActivity({ type: 'quiz_question', mudras: ['Pataka'], correct: true });
    assert.equal(status('Pataka'), 'mastered');
});

test('double-hand mudras can be mastered by recognition alone', () => {
    const s = { views: 0, camera: { attempts: 0, successes: 0, recent: [] }, recognition: { attempts: 2, correct: 2 } };
    assert.equal(statusFor(s, false), 'mastered');
    assert.equal(statusFor(s, true), 'practiced');
});

test('activities are validated and names normalized', () => {
    const clock = { t: Date.now() };
    const store = makeStore(clock);
    assert.equal(store.recordActivity({ type: 'hack', mudras: ['Pataka'] }).ok, false);
    assert.equal(store.recordActivity({ type: 'flashcard', mudras: [] }).ok, false);
    store.recordActivity({ type: 'flashcard', mudras: ['Pathaka', 'Musti'], correct: false });
    const act = store._data().activities[0];
    assert.deepEqual(act.mudras, ['Pataka', 'Mushti']);
    assert.equal(act.correct, false);
});

test('practiced mudras untouched for a week are due for review', () => {
    const clock = { t: Date.now() };
    const store = makeStore(clock);
    store.recordActivity({ type: 'flashcard', mudras: ['Arala'], correct: true });
    store.recordActivity({ type: 'flashcard', mudras: ['Arala'], correct: true });
    assert.deepEqual(store.getSummary().learner.reviewDue, []);
    clock.t += 8 * DAY;
    assert.deepEqual(store.getSummary().learner.reviewDue, ['Arala']);
});

test('finger struggles accumulate and show up per mudra', () => {
    const clock = { t: Date.now() };
    const store = makeStore(clock);
    store.recordAttempt({ mudra: 'Suchi', success: false });
    const fb = [{ finger: 'ring', status: 'too_straight' }, { finger: 'index', status: 'ok' }];
    store.recordStruggles('Suchi', fb);
    store.recordStruggles('Suchi', fb);
    const s = store.getSummary().learner.mudras.Suchi;
    assert.deepEqual(s.struggles, [{ finger: 'ring', issue: 'too straight', count: 2 }]);
});

test('profile updates are validated and merged', () => {
    const clock = { t: Date.now() };
    const store = makeStore(clock);
    assert.equal(store.updateProfile({ level: 'expert' }).ok, false);
    store.updateProfile({ name: 'Priya', level: 'Beginner' });
    store.updateProfile({ goals: 'Arangetram next year' });
    const p = store.getProfile();
    assert.equal(p.name, 'Priya');
    assert.equal(p.level, 'beginner');
    assert.equal(p.goals, 'Arangetram next year');
});

test('snapshot for a brand-new student asks for name', () => {
    const clock = { t: Date.now() };
    const snap = buildSnapshot(makeStore(clock).getSummary());
    assert.match(snap, /Name: unknown/);
    assert.match(snap, /Brand-new student/);
});

test('snapshot summarises learning, struggles and last note', () => {
    const clock = { t: Date.now() };
    const store = makeStore(clock);
    store.updateProfile({ name: 'Priya', level: 'beginner' });
    store.recordAttempt({ mudra: 'Suchi', success: false });
    store.recordStruggles('Suchi', [{ finger: 'ring', status: 'too_straight' }]);
    store.recordActivity({ type: 'library_view', mudras: ['Arala'] });
    store.saveNote('Worked on Suchi ring finger.');
    const snap = buildSnapshot(store.getSummary(), { now: clock.t });
    assert.match(snap, /Name: Priya \| level: beginner/);
    assert.match(snap, /Currently learning: Suchi \(camera 0\/1; struggles: ring too straight\)/);
    assert.match(snap, /1 only seen/);
    assert.match(snap, /Last active: today/);
    assert.match(snap, /Last session note: Worked on Suchi ring finger\./);
});

test('findMudrasInText tags quiz questions', () => {
    assert.deepEqual(findMudrasInText('Ardhapataka differs from Pataka'), ['Ardhapataka', 'Pataka']);
    assert.deepEqual(findMudrasInText('Which is Sivalinga? Musthi inside the palm'), ['Shivalinga', 'Mushti']);
    assert.deepEqual(findMudrasInText('Show mudra...'), []);
    assert.deepEqual(findMudrasInText('Kapota is the dove'), ['Kapota']);
});
