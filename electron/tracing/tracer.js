/**
 * Agent tracing: one JSON line per agent run (tutor turn, coach decision,
 * planner call) with its steps, latency and token usage.
 *
 * Traces stay on this computer (userData/traces/YYYY-MM-DD.jsonl, last 14 days).
 * Message text is kept only as a short preview.
 * Pure Node module: the same tracer feeds the insights page and the evals.
 */
const fs = require('fs');
const path = require('path');

const DAY_MS = 24 * 60 * 60 * 1000;
const PREVIEW = 120;

const preview = (s, n = PREVIEW) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : undefined);

/** Gemini usageMetadata -> { in, out, total } */
function tokensFrom(usage) {
    if (!usage || typeof usage !== 'object') return null;
    const n = (v) => (Number.isFinite(v) ? v : 0);
    const out = n(usage.candidatesTokenCount) + n(usage.thoughtsTokenCount);
    return { in: n(usage.promptTokenCount), out, total: n(usage.totalTokenCount) || n(usage.promptTokenCount) + out };
}

function dayKey(ts) {
    const d = new Date(ts);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * @param {object} o
 * @param {string} [o.dir]       folder for JSONL files (omit for in-memory only)
 * @param {(run) => void} [o.sink] extra consumer (evals collect runs this way)
 */
function createTracer({ dir = null, sink = null, now = () => Date.now(), keepDays = 14, logger = console } = {}) {
    let counter = 0;
    let pruned = false;

    function write(run) {
        try { sink?.(run); } catch (e) { logger.error?.('[Trace] sink', e.message); }
        if (!dir) return;
        try {
            fs.mkdirSync(dir, { recursive: true });
            fs.appendFileSync(path.join(dir, `${dayKey(run.ts)}.jsonl`), JSON.stringify(run) + '\n');
            if (!pruned) { pruned = true; prune(); }
        } catch (e) {
            logger.error?.('[Trace] write failed:', e.message); // tracing must never break the app
        }
    }

    function prune() {
        const cutoff = dayKey(now() - keepDays * DAY_MS);
        for (const f of fs.readdirSync(dir)) {
            if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < cutoff) {
                try { fs.unlinkSync(path.join(dir, f)); } catch (_) { /* in use: next start */ }
            }
        }
    }

    function startRun(agent, meta = {}) {
        const t0 = now();
        const run = { id: `${agent}-${t0.toString(36)}-${(counter++).toString(36)}`, agent, ts: t0, ...meta, steps: [] };
        let ended = false;
        return {
            id: run.id,
            /** model step: { latencyMs, usage, finishReason, toolCalls } ; tool step: { name, args, latencyMs, error } */
            step(type, data = {}) {
                const s = { type, ...data };
                if (s.usage !== undefined) { s.tokens = tokensFrom(s.usage); delete s.usage; }
                if (s.args !== undefined) s.args = preview(JSON.stringify(s.args), 200);
                run.steps.push(s);
            },
            end(result = {}) {
                if (ended) return run;
                ended = true;
                run.latencyMs = now() - t0;
                const tok = run.steps.map(s => s.tokens).filter(Boolean);
                run.tokens = tok.length ? tok.reduce((a, b) => ({ in: a.in + b.in, out: a.out + b.out, total: a.total + b.total }), { in: 0, out: 0, total: 0 }) : null;
                Object.assign(run, result);
                if (run.reply !== undefined) run.reply = preview(run.reply, 200);
                write(run);
                return run;
            },
        };
    }

    /** Runs from the last `days` days, newest last. */
    function readRecent({ days = 7, limit = 2000 } = {}) {
        if (!dir || !fs.existsSync(dir)) return [];
        const from = dayKey(now() - days * DAY_MS);
        const runs = [];
        for (const f of fs.readdirSync(dir).filter(x => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(x) && x.slice(0, 10) >= from).sort()) {
            for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
                if (!line.trim()) continue;
                try { runs.push(JSON.parse(line)); } catch (_) { /* partial line after a crash */ }
            }
        }
        return runs.slice(-limit);
    }

    return { startRun, readRecent, preview };
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] : null);

/** Aggregates for the insights page. Coach outcomes come from the learner store, not the traces. */
function summarize(runs, interventions = []) {
    const byAgent = {};
    for (const r of runs) {
        const a = (byAgent[r.agent] ||= { runs: 0, errors: 0, latencies: [], tokens: 0, tools: {}, sources: {} });
        a.runs++;
        if (r.error) a.errors++;
        if (Number.isFinite(r.latencyMs)) a.latencies.push(r.latencyMs);
        a.tokens += r.tokens?.total || 0;
        for (const s of r.steps || []) if (s.type === 'tool') a.tools[s.name] = (a.tools[s.name] || 0) + 1;
        if (r.source) a.sources[r.source] = (a.sources[r.source] || 0) + 1;
    }
    for (const a of Object.values(byAgent)) {
        a.latencies.sort((x, y) => x - y);
        a.p50Ms = pct(a.latencies, 0.5);
        a.p95Ms = pct(a.latencies, 0.95);
        a.errorRate = a.runs ? Math.round((a.errors / a.runs) * 100) / 100 : 0;
        delete a.latencies;
    }

    const strategies = {};
    for (const iv of interventions) {
        if (!['helped', 'not_helped'].includes(iv.outcome)) continue;
        const s = (strategies[`${iv.type}/${iv.strategy}`] ||= { helped: 0, notHelped: 0 });
        if (iv.outcome === 'helped') s.helped++; else s.notHelped++;
    }
    for (const s of Object.values(strategies)) s.helpRate = Math.round((s.helped / (s.helped + s.notHelped)) * 100) / 100;

    return {
        byAgent,
        coachStrategies: strategies,
        recent: runs.slice(-25).reverse().map(r => ({
            id: r.id, agent: r.agent, ts: r.ts, latencyMs: r.latencyMs, error: r.error || null,
            tokens: r.tokens?.total || 0,
            tools: (r.steps || []).filter(s => s.type === 'tool').map(s => s.name),
            label: r.trigger || r.method || r.input || '',
            source: r.source || null,
        })),
    };
}

module.exports = { createTracer, summarize, tokensFrom, dayKey };
