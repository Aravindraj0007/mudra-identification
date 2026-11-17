#!/usr/bin/env node
/**
 * One-off generator: parses the mudra cards in pages/library.html and writes
 * assets/mudras.json, the machine-readable knowledge base used by the AI tutor.
 *
 * Usage: node scripts/extract-mudra-data.js
 */
const fs = require('fs');
const path = require('path');
const { normalizeMudraName } = require('../js/mudra-constants');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'pages', 'library.html'), 'utf8');

const clean = (s) => (s == null ? null : s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
const pick = (block, re) => {
    const m = block.match(re);
    return m ? clean(m[1]) : null;
};

const doubleStart = html.indexOf('Samyukta Hasta Section Header');
const articleRe = /<article class="mudra-card"[\s\S]*?<\/article>/g;
const mudras = [];
let match;

while ((match = articleRe.exec(html)) !== null) {
    const block = match[0];
    const name = pick(block, /<h3>([\s\S]*?)<\/h3>/);
    if (!name) continue;
    const img = block.match(/<img src="([^"]+)"/);
    mudras.push({
        name: normalizeMudraName(name),
        displayName: name,
        key: (block.match(/data-mudra="([^"]+)"/) || [])[1] || name.toLowerCase(),
        category: doubleStart !== -1 && match.index > doubleStart ? 'double' : 'single',
        translation: pick(block, /class="mudra-translation">([\s\S]*?)<\/span>/),
        meaning: pick(block, /class="mudra-meanings">[\s\S]*?<p>([\s\S]*?)<\/p>/),
        technique: pick(block, /class="mudra-technique">[\s\S]*?<p>([\s\S]*?)<\/p>/),
        image: img ? img[1].replace(/^(\.\.\/)+/, '') : null,
    });
}

const out = path.join(ROOT, 'assets', 'mudras.json');
fs.writeFileSync(out, JSON.stringify(mudras, null, 2) + '\n');
const singles = mudras.filter(m => m.category === 'single').length;
console.log(`Wrote ${mudras.length} mudras (${singles} single, ${mudras.length - singles} double) to ${out}`);
