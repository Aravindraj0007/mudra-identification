const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createProgressStore, CAPS } = require('../electron/tutor/progress-store');

const DAY = 24 * 60 * 60 * 1000;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mudra-progress-')), 'progress.json');

test('records attempts and summarizes accuracy', () => {
    const store = createProgressStore(tmpFile(), { singleHandNames: ['Pataka', 'Suchi', 'Mushti'] });
    store.recordAttempt({ mudra: 'Pataka', success: true, bestConfidence: 0.9, source: 'ghost' });
    store.recordAttempt({ mudra: 'Pataka', success: false, bestConfidence: 0.4, source: 'ghost' });
    const s = store.getSummary();
    assert.equal(s.totalAttempts, 2);
    assert.equal(s.perMudra.Pataka.accuracy, 0.5);
    assert.equal(s.perMudra.Pataka.avgBestConfidence, 0.65);
    assert.deepEqual(s.notPracticed, ['Suchi', 'Mushti']);
});

test('weak mudras need at least 3 attempts and < 60% accuracy', () => {
    const store = createProgressStore(tmpFile());
    for (let i = 0; i < 3; i++) store.recordAttempt({ mudra: 'Suchi', success: i === 0 });
    for (let i = 0; i < 2; i++) store.recordAttempt({ mudra: 'Arala', success: false });
    for (let i = 0; i < 3; i++) store.recordAttempt({ mudra: 'Pataka', success: true });
    assert.deepEqual(store.getSummary().weakMudras, ['Suchi']);
});

test('rejects invalid input and clamps values', () => {
    const store = createProgressStore(tmpFile());
    assert.equal(store.recordAttempt({}).ok, false);
    assert.equal(store.saveNote('   ').ok, false);
    store.recordAttempt({ mudra: 'Pataka', success: true, bestConfidence: 7 });
    assert.equal(store._data().attempts[0].bestConfidence, 1);
    store.recordQuiz({ score: 20, total: 5, difficulty: 'weird' });
    const q = store._data().quizzes[0];
    assert.equal(q.score, 5);
    assert.equal(q.difficulty, 'medium');
});

test('streak counts consecutive days ending today or yesterday', () => {
    let now = new Date(2026, 10, 10, 12).getTime();
    const store = createProgressStore(tmpFile(), { now: () => now });
    store.recordAttempt({ mudra: 'Pataka', success: true });
    now += DAY;
    store.recordQuiz({ score: 3, total: 5 });
    now += DAY;
    store.recordAttempt({ mudra: 'Suchi', success: true });
    assert.equal(store.getSummary().streakDays, 3);
    now += DAY; // nothing today, but yesterday counts
    assert.equal(store.getSummary().streakDays, 3);
    now += DAY; // two days gap breaks it
    assert.equal(store.getSummary().streakDays, 0);
});

test('persists across instances and recovers from corrupt file', () => {
    const file = tmpFile();
    createProgressStore(file).saveNote('Worked on Pataka');
    assert.equal(createProgressStore(file).getSummary().recentNotes[0].summary, 'Worked on Pataka');

    const errors = [];
    const origError = console.error;
    console.error = (...a) => errors.push(a.join(' '));
    try {
        fs.writeFileSync(file, '{not json');
        createProgressStore(file, { now: () => 111 });
        fs.writeFileSync(file, '{also broken');
        const store = createProgressStore(file, { now: () => 222 });
        assert.equal(store.getSummary().totalAttempts, 0);
    } finally {
        console.error = origError;
    }
    // Each corruption keeps its own copy; nothing is overwritten, and it is logged
    assert.equal(fs.readFileSync(`${file}.corrupt-111`, 'utf8'), '{not json');
    assert.equal(fs.readFileSync(`${file}.corrupt-222`, 'utf8'), '{also broken');
    assert.equal(errors.length, 2);
});

test('an unreadable file is not treated as corrupt (data is never wiped)', () => {
    const file = tmpFile();
    fs.mkdirSync(file); // reading a directory throws an I/O error (EISDIR)
    assert.throws(() => createProgressStore(file));
    assert.ok(fs.statSync(file).isDirectory(), 'left untouched');
});

test('caps list sizes', () => {
    const store = createProgressStore(tmpFile());
    for (let i = 0; i < CAPS.notes + 5; i++) store.saveNote(`note ${i}`);
    const notes = store._data().notes;
    assert.equal(notes.length, CAPS.notes);
    assert.equal(notes[notes.length - 1].summary, `note ${CAPS.notes + 4}`);
});
