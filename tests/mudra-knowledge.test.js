const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createKnowledge, buildReference, loadDefault } = require('../electron/tutor/mudra-knowledge');
const { normalizeMudraName } = require('../js/mudra-constants');

const ROOT = path.join(__dirname, '..');

test('lookup normalizes spellings', () => {
    const k = loadDefault(ROOT);
    assert.equal(k.lookup('pathaka').mudra.name, 'Pataka');
    assert.equal(k.lookup('Musthi Mudra').mudra.name, 'Mushti');
    assert.equal(k.lookup('Sarpashirsa').mudra.name, 'Sarpashirsha');
    assert.equal(k.lookup('anjali').mudra.category, 'double');
});

test('lookup of unknown name returns suggestions', () => {
    const k = loadDefault(ROOT);
    const r = k.lookup('Patakka');
    assert.equal(r.found, false);
    assert.ok(r.suggestions.includes('Pataka'));
});

test('buildReference computes percentiles per class', () => {
    const csv = [
        'thumb_straight,index_straight,middle_straight,ring_straight,pinky_straight,label',
        '0.1,0.2,0.3,0.4,0.5,A',
        '0.3,0.4,0.5,0.6,0.7,A',
        '0.5,0.6,0.7,0.8,0.9,A',
        '1,1,1,1,1,pathaka',
        '',
    ].join('\n');
    const ref = buildReference(csv, normalizeMudraName);
    assert.equal(ref.A.samples, 3);
    assert.ok(Math.abs(ref.A.index.p50 - 0.4) < 1e-9);
    assert.ok(Math.abs(ref.A.index.p25 - 0.3) < 1e-9);
    assert.ok(ref.Pataka, 'labels are normalized');
});

test('real dataset reference is sensible', () => {
    const k = loadDefault(ROOT);
    assert.ok(k.reference.Pataka.index.p50 > 0.9, 'Pataka index finger is straight');
    assert.ok(k.reference.Mushti.index.p50 < 0.5, 'Mushti index finger is bent');
    assert.ok(k.reference.Katakamukha, 'Katakamukha_1 label maps to Katakamukha');
});

test('fingerFeedback flags bent and straight fingers', () => {
    const k = loadDefault(ROOT);
    // Pataka expects all fingers straight; bend the ring finger
    const fb = k.fingerFeedback('Pataka', [0.98, 0.99, 0.99, 0.3, 0.99]);
    const ring = fb.find(f => f.finger === 'ring');
    assert.equal(ring.status, 'too_bent');
    assert.equal(fb.find(f => f.finger === 'index').status, 'ok');
    assert.equal(fb.find(f => f.finger === 'thumb').lowReliability, true);

    // Mushti expects a bent index finger
    const fist = k.fingerFeedback('Mushti', [0.9, 1.0, 0.2, 0.2, 0.2]);
    assert.equal(fist.find(f => f.finger === 'index').status, 'too_straight');
});

test('fingerFeedback returns null without reference', () => {
    const k = createKnowledge({ mudras: [{ name: 'X', category: 'single' }], csvText: null });
    assert.equal(k.fingerFeedback('X', [1, 1, 1, 1, 1]), null);
    const real = loadDefault(ROOT);
    assert.equal(real.fingerFeedback('Anjali', [1, 1, 1, 1, 1]), null);
});
