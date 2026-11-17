/**
 * Mudra knowledge base for the AI tutor.
 * - lookup(): authoritative mudra facts from assets/mudras.json
 * - fingerFeedback(): compares observed finger straightness against per-class
 *   reference percentiles computed from assets/mudra_dataset_all.csv
 *
 * Pure module (no Electron imports) so it can be unit tested with plain Node.
 */
const fs = require('fs');
const path = require('path');

const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const TOLERANCE = 0.1;

function percentile(sorted, p) {
    if (sorted.length === 0) return NaN;
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function levenshtein(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            dp[i][j] = Math.min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
            );
        }
    }
    return dp[a.length][b.length];
}

/**
 * Build per-class finger straightness percentiles from the dataset CSV.
 * Only the first five columns (finger straightness) and the label are used.
 */
function buildReference(csvText, normalize = (s) => s) {
    const lines = csvText.split(/\r?\n/).filter(Boolean);
    const header = lines[0].split(',');
    const labelIdx = header.indexOf('label');
    const fingerIdx = FINGERS.map(f => header.indexOf(`${f}_straight`));
    if (labelIdx === -1 || fingerIdx.some(i => i === -1)) {
        throw new Error('CSV missing label or *_straight columns');
    }

    const buckets = {};
    for (let r = 1; r < lines.length; r++) {
        const cols = lines[r].split(',');
        const label = (cols[labelIdx] || '').trim();
        if (!label) continue;
        const name = normalize(label);
        const values = fingerIdx.map(i => parseFloat(cols[i]));
        if (values.some(v => !Number.isFinite(v))) continue;
        if (!buckets[name]) buckets[name] = FINGERS.map(() => []);
        values.forEach((v, i) => buckets[name][i].push(v));
    }

    const reference = {};
    for (const [name, cols] of Object.entries(buckets)) {
        reference[name] = { samples: cols[0].length };
        FINGERS.forEach((f, i) => {
            const sorted = cols[i].slice().sort((a, b) => a - b);
            reference[name][f] = {
                p25: percentile(sorted, 0.25),
                p50: percentile(sorted, 0.5),
                p75: percentile(sorted, 0.75),
            };
        });
    }
    return reference;
}

function createKnowledge({ mudras, csvText, normalize = (s) => s }) {
    const byName = new Map(mudras.map(m => [m.name.toLowerCase(), m]));
    const reference = csvText ? buildReference(csvText, normalize) : {};

    function resolve(name) {
        if (!name || typeof name !== 'string') return null;
        const canonical = normalize(name.trim());
        return byName.get(canonical.toLowerCase()) || byName.get(name.trim().toLowerCase()) || null;
    }

    function suggest(name) {
        const q = String(name || '').toLowerCase().replace(/\s*mudra$/, '').trim();
        return mudras
            .map(m => {
                const n = m.name.toLowerCase();
                const score = n.startsWith(q.slice(0, 3)) ? 0 : levenshtein(q, n);
                return { name: m.name, score };
            })
            .sort((a, b) => a.score - b.score)
            .slice(0, 3)
            .map(s => s.name);
    }

    function lookup(name) {
        const mudra = resolve(name);
        if (!mudra) return { found: false, query: name, suggestions: suggest(name) };
        return { found: true, mudra, hasFingerReference: Boolean(reference[mudra.name]) };
    }

    /**
     * @param {string} target canonical mudra name
     * @param {number[]} fingers observed straightness [thumb, index, middle, ring, pinky]
     * @returns {Array|null} per-finger status, or null if no reference exists
     */
    function fingerFeedback(target, fingers) {
        const ref = reference[target];
        if (!ref || !Array.isArray(fingers) || fingers.length < 5) return null;
        return FINGERS.map((finger, i) => {
            const observed = fingers[i];
            const { p25, p50, p75 } = ref[finger];
            let status = 'ok';
            if (observed < p25 - TOLERANCE) status = 'too_bent';
            else if (observed > p75 + TOLERANCE) status = 'too_straight';
            return {
                finger,
                observed: Math.round(observed * 100) / 100,
                expected: Math.round(p50 * 100) / 100,
                status,
                lowReliability: finger === 'thumb',
            };
        });
    }

    /**
     * Fingers whose typical straightness differs clearly between two mudras.
     * Returns null when either mudra has no reference data.
     */
    function compareFingers(a, b, minDiff = 0.15) {
        const ra = reference[a];
        const rb = reference[b];
        if (!ra || !rb) return null;
        const describe = (v) => (v >= 0.9 ? 'straight' : v >= 0.6 ? 'partly bent' : 'bent');
        return FINGERS
            .map(f => ({ finger: f, [a]: describe(ra[f].p50), [b]: describe(rb[f].p50), diff: Math.abs(ra[f].p50 - rb[f].p50) }))
            .filter(d => d.diff >= minDiff && d[a] !== d[b])
            .map(({ diff, ...rest }) => ({ ...rest, lowReliability: rest.finger === 'thumb' }));
    }

    return {
        lookup,
        resolve,
        fingerFeedback,
        compareFingers,
        hasReference: (name) => Boolean(reference[name]),
        listNames: (category) => mudras.filter(m => !category || m.category === category).map(m => m.name),
        reference,
    };
}

function loadDefault(appRoot) {
    const { normalizeMudraName } = require(path.join(appRoot, 'js', 'mudra-constants.js'));
    const mudras = JSON.parse(fs.readFileSync(path.join(appRoot, 'assets', 'mudras.json'), 'utf8'));
    let csvText = null;
    try {
        csvText = fs.readFileSync(path.join(appRoot, 'assets', 'mudra_dataset_all.csv'), 'utf8');
    } catch (e) {
        console.warn('[Tutor] Dataset CSV not found; finger feedback disabled');
    }
    return createKnowledge({ mudras, csvText, normalize: normalizeMudraName });
}

module.exports = { createKnowledge, buildReference, loadDefault, FINGERS };
