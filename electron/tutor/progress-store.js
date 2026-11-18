/**
 * Local learner store (JSON file in the app's userData folder):
 * camera attempts, activity from every page, quiz results, finger struggles,
 * session notes and the student profile.
 * Pure fs module so it can be unit tested with plain Node.
 */
const fs = require('fs');
const { computeLearner, describeActivity } = require('./learner-model');
const { writeFileAtomic } = require('./safe-write');
const { todaySession, weekStartFor } = require('../planner/today');

const CAPS = { attempts: 2000, quizzes: 200, notes: 100, activities: 3000, plans: 20, interventions: 300 };
const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVITY_TYPES = ['library_view', 'live_detect', 'flashcard', 'quiz_question', 'sequence'];
const LEVELS = ['beginner', 'intermediate', 'advanced'];
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];

const emptyData = () => ({
    version: 3, attempts: [], quizzes: [], notes: [], activities: [], struggles: {}, profile: {},
    plans: [], pendingPlanWeek: null, coach: { enabled: true, interventions: [] },
});

const OUTCOMES = ['pending', 'helped', 'not_helped', 'unknown', 'accepted', 'n/a'];

function localDateKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function createProgressStore(filePath, {
    now = () => Date.now(),
    singleHandNames = [],
    doubleHandNames = [],
    normalize = (s) => s,
} = {}) {
    let data = load();

    function load() {
        if (!fs.existsSync(filePath)) return emptyData();
        // I/O errors (file locked, no permission) are NOT corruption: let them surface instead of
        // starting empty, because the next save would then overwrite the student's real data.
        const text = fs.readFileSync(filePath, 'utf8');
        try {
            const parsed = JSON.parse(text);
            if (!parsed || !Array.isArray(parsed.attempts)) throw new Error('bad shape');
            const arr = (v) => (Array.isArray(v) ? v : []);
            const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
            return {
                ...emptyData(),
                attempts: parsed.attempts,
                quizzes: arr(parsed.quizzes),
                notes: arr(parsed.notes),
                activities: arr(parsed.activities),
                struggles: obj(parsed.struggles),
                profile: obj(parsed.profile),
                plans: arr(parsed.plans),
                pendingPlanWeek: typeof parsed.pendingPlanWeek === 'string' ? parsed.pendingPlanWeek : null,
                coach: {
                    enabled: obj(parsed.coach).enabled !== false,
                    // A cue still 'pending' when the app closed was never verified
                    interventions: arr(obj(parsed.coach).interventions)
                        .map(i => (i && i.outcome === 'pending' ? { ...i, outcome: 'unknown' } : i)),
                },
            };
        } catch (e) {
            // Genuinely corrupt: keep every corrupt copy (timestamped) so nothing is ever overwritten
            const backup = `${filePath}.corrupt-${now()}`;
            try {
                fs.renameSync(filePath, backup);
                console.error(`[Progress] ${filePath} was corrupt (${e.message}); saved a copy as ${backup} and started fresh.`);
            } catch (renameErr) {
                console.error(`[Progress] ${filePath} is corrupt and could not be backed up: ${renameErr.message}`);
                throw renameErr; // never overwrite data we could not preserve
            }
            return emptyData();
        }
    }

    function save() {
        writeFileAtomic(filePath, JSON.stringify(data));
    }

    function push(list, item) {
        data[list].push(item);
        if (data[list].length > CAPS[list]) data[list].splice(0, data[list].length - CAPS[list]);
        save();
    }

    const cleanMudra = (m) => (typeof m === 'string' && m.trim() ? normalize(m.trim()).slice(0, 60) : null);

    function recordAttempt(a = {}) {
        const mudra = cleanMudra(a && a.mudra);
        if (!mudra) return { ok: false, error: 'mudra required' };
        const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
        push('attempts', {
            mudra,
            success: Boolean(a.success),
            bestConfidence: clamp01(a.bestConfidence),
            timeToMatchMs: Math.max(0, Math.min(10 * 60 * 1000, Number(a.timeToMatchMs) || 0)),
            source: typeof a.source === 'string' ? a.source.slice(0, 20) : 'unknown',
            ts: now(),
        });
        return { ok: true };
    }

    /** Activity from any page: { type, mudras: [...], correct?: boolean } */
    function recordActivity(act = {}) {
        if (!act || !ACTIVITY_TYPES.includes(act.type)) return { ok: false, error: 'unknown activity type' };
        const mudras = [...new Set((Array.isArray(act.mudras) ? act.mudras : []).map(cleanMudra).filter(Boolean))].slice(0, 10);
        if (mudras.length === 0) return { ok: false, error: 'mudras required' };
        const item = { type: act.type, mudras, ts: now() };
        if (typeof act.correct === 'boolean') item.correct = act.correct;
        push('activities', item);
        return { ok: true };
    }

    function recordQuiz(q = {}) {
        const total = Math.max(1, Math.min(100, Math.floor(Number(q.total) || 0)));
        const score = Math.max(0, Math.min(total, Math.floor(Number(q.score) || 0)));
        push('quizzes', {
            score,
            total,
            mudras: Array.isArray(q.mudras) ? q.mudras.map(cleanMudra).filter(Boolean).slice(0, 20) : [],
            difficulty: ['easy', 'medium', 'hard'].includes(q.difficulty) ? q.difficulty : 'medium',
            ts: now(),
        });
        return { ok: true };
    }

    /** Finger problems seen during live feedback: [{ finger, status }] */
    function recordStruggles(mudra, fingers) {
        const name = cleanMudra(mudra);
        if (!name || !Array.isArray(fingers)) return { ok: false };
        const issues = fingers.filter(f => f && FINGERS.includes(f.finger) && (f.status === 'too_bent' || f.status === 'too_straight'));
        if (issues.length === 0) return { ok: true };
        const m = (data.struggles[name] ||= {});
        for (const f of issues) m[`${f.finger}:${f.status}`] = (m[`${f.finger}:${f.status}`] || 0) + 1;
        save();
        return { ok: true };
    }

    function saveNote(summary) {
        if (typeof summary !== 'string' || !summary.trim()) return { ok: false, error: 'summary required' };
        push('notes', { summary: summary.trim().slice(0, 2000), ts: now() });
        return { ok: true };
    }

    function getProfile() {
        return { ...data.profile };
    }

    function updateProfile(p = {}) {
        if (!p || typeof p !== 'object') return { ok: false, error: 'profile object required' };
        const next = { ...data.profile };
        if (p.name !== undefined) next.name = cleanText(p.name, 40);
        if (p.level !== undefined) {
            const level = cleanText(p.level, 20).toLowerCase();
            if (!LEVELS.includes(level)) return { ok: false, error: `level must be one of ${LEVELS.join(', ')}` };
            next.level = level;
        }
        if (p.goals !== undefined) next.goals = cleanText(p.goals, 300);
        if (p.language !== undefined) next.language = cleanText(p.language, 30);
        for (const k of Object.keys(next)) if (!next[k]) delete next[k];
        next.updatedAt = new Date(now()).toISOString();
        data.profile = next;
        save();
        return { ok: true, profile: getProfile() };
    }

    // ---- Weekly practice plans (drafted by the Python LangGraph planner) ----

    function savePlan(plan) {
        if (!plan || typeof plan.week_start !== 'string' || !Array.isArray(plan.days)) {
            return { ok: false, error: 'invalid plan' };
        }
        data.plans = data.plans.filter(p => p.week_start !== plan.week_start);
        if (data.pendingPlanWeek === plan.week_start) data.pendingPlanWeek = null;
        push('plans', { ...plan, approvedAt: new Date(now()).toISOString() });
        return { ok: true };
    }

    function getPlanForWeek(weekStart) {
        return data.plans.find(p => p.week_start === weekStart) || null;
    }

    function setPendingPlanWeek(weekStart) {
        data.pendingPlanWeek = typeof weekStart === 'string' ? weekStart : null;
        save();
    }

    const getPendingPlanWeek = () => data.pendingPlanWeek;

    function getTodaySession() {
        return todaySession(getPlanForWeek(weekStartFor(now())), data, now());
    }

    // ---- Live coach (interventions and their verified outcomes) ----

    let ivCounter = 0;
    function recordIntervention(iv = {}) {
        const item = {
            id: `c${now().toString(36)}${(ivCounter++).toString(36)}`,
            type: cleanText(iv.type, 30),
            mudra: cleanMudra(iv.mudra) || 'unknown',
            strategy: cleanText(iv.strategy, 30),
            source: iv.source === 'llm' ? 'llm' : 'rules',
            message: cleanText(iv.message, 200),
            outcome: OUTCOMES.includes(iv.outcome) ? iv.outcome : 'n/a',
            latencyMs: Math.max(0, Math.round(Number(iv.latencyMs) || 0)),
            ts: Number.isFinite(iv.ts) ? iv.ts : now(),
        };
        if (FINGERS.includes(iv.finger)) item.finger = iv.finger;
        if (iv.issue === 'too_bent' || iv.issue === 'too_straight') item.issue = iv.issue;
        if (iv.confusedWith) item.confusedWith = cleanMudra(iv.confusedWith);
        const list = data.coach.interventions;
        list.push(item);
        if (list.length > CAPS.interventions) list.splice(0, list.length - CAPS.interventions);
        save();
        return { ...item };
    }

    function findIntervention(id) {
        return data.coach.interventions.find(i => i.id === id) || null;
    }

    function setInterventionOutcome(id, outcome) {
        const iv = findIntervention(id);
        if (!iv || !OUTCOMES.includes(outcome)) return { ok: false };
        iv.outcome = outcome;
        iv.resolvedAt = now();
        save();
        return { ok: true };
    }

    function markInterventionAction(id, action) {
        const iv = findIntervention(id);
        if (!iv) return { ok: false };
        iv.action = cleanText(action, 20);
        save();
        return { ok: true };
    }

    function getInterventions({ mudra = null, since = 0 } = {}) {
        const m = mudra ? cleanMudra(mudra) : null;
        return data.coach.interventions.filter(i => i.ts >= since && (!m || i.mudra === m)).map(i => ({ ...i }));
    }

    const isCoachEnabled = () => data.coach.enabled !== false;
    function setCoachEnabled(on) {
        data.coach.enabled = Boolean(on);
        save();
        return { ok: true, enabled: data.coach.enabled };
    }

    /** Per-mudra coach results for the last 7 days (shared with the tutor and the planner). */
    function coachSummary() {
        const since = now() - 7 * DAY_MS;
        const per = {};
        for (const i of data.coach.interventions) {
            if (i.ts < since || i.type === 'breakthrough' || i.type === 'replan') continue;
            const m = (per[i.mudra] ||= { cues: 0, helped: 0, notHelped: 0, issues: {}, failedStrategies: [] });
            m.cues++;
            if (i.outcome === 'helped') m.helped++;
            if (i.outcome === 'not_helped') {
                m.notHelped++;
                if (i.strategy && !m.failedStrategies.includes(i.strategy)) m.failedStrategies.push(i.strategy);
            }
            const issue = i.finger ? `${i.finger} ${(i.issue || 'off').replace('_', ' ')}`
                : i.confusedWith ? `turns into ${i.confusedWith}` : i.type.replace('_', ' ');
            m.issues[issue] = (m.issues[issue] || 0) + 1;
        }
        for (const m of Object.values(per)) {
            m.mainIssue = Object.entries(m.issues).sort((a, b) => b[1] - a[1])[0][0];
            delete m.issues;
        }
        return { enabled: isCoachEnabled(), perMudra: per };
    }

    /** Mudras the quick cues could not fix this week: the planner gives them priority. */
    function getCoachFlags(minNotHelped = 2) {
        return Object.entries(coachSummary().perMudra)
            .filter(([, m]) => m.notHelped >= minNotHelped)
            .sort((a, b) => b[1].notHelped - a[1].notHelped)
            .map(([name, m]) => ({ name, reason: `live coach: ${m.mainIssue}; quick cues did not help (${m.notHelped}x)` }));
    }

    function streakDays() {
        const days = new Set([...data.attempts, ...data.quizzes, ...data.activities].map(x => localDateKey(x.ts)));
        if (days.size === 0) return 0;
        let cursor = now();
        if (!days.has(localDateKey(cursor))) {
            cursor -= DAY_MS;
            if (!days.has(localDateKey(cursor))) return 0;
        }
        let streak = 0;
        while (days.has(localDateKey(cursor))) {
            streak++;
            cursor -= DAY_MS;
        }
        return streak;
    }

    function getSummary() {
        const perMudra = {};
        for (const a of data.attempts) {
            const m = (perMudra[a.mudra] ||= { attempts: 0, successes: 0, confSum: 0, lastPracticed: 0 });
            m.attempts++;
            if (a.success) m.successes++;
            m.confSum += a.bestConfidence;
            m.lastPracticed = Math.max(m.lastPracticed, a.ts);
        }
        for (const [name, m] of Object.entries(perMudra)) {
            perMudra[name] = {
                attempts: m.attempts,
                successes: m.successes,
                accuracy: Math.round((m.successes / m.attempts) * 100) / 100,
                avgBestConfidence: Math.round((m.confSum / m.attempts) * 100) / 100,
                lastPracticed: new Date(m.lastPracticed).toISOString(),
            };
        }
        const weakMudras = Object.entries(perMudra)
            .filter(([, m]) => m.attempts >= 3 && m.accuracy < 0.6)
            .sort((a, b) => a[1].accuracy - b[1].accuracy)
            .slice(0, 5)
            .map(([name]) => name);

        const learner = computeLearner(data, { singleHandNames, doubleHandNames, now: now() });
        const lastTs = Math.max(0, ...[...data.attempts, ...data.quizzes, ...data.activities].map(x => x.ts));
        const fmt = (x) => ({ ...x, ts: new Date(x.ts).toISOString() });
        return {
            profile: getProfile(),
            totalAttempts: data.attempts.length,
            totalActivities: data.activities.length,
            perMudra,
            weakMudras,
            notPracticed: singleHandNames.filter(n => !perMudra[n]),
            streakDays: streakDays(),
            lastActiveAt: lastTs ? new Date(lastTs).toISOString() : null,
            learner,
            recentActivity: data.activities.slice(-10).map(describeActivity),
            recentQuizzes: data.quizzes.slice(-3).map(fmt),
            recentNotes: data.notes.slice(-3).map(fmt),
            todaySession: getTodaySession(),
            planAwaitingApproval: data.pendingPlanWeek === weekStartFor(now()),
            coach: coachSummary(),
        };
    }

    return {
        recordAttempt, recordActivity, recordQuiz, recordStruggles, saveNote,
        getProfile, updateProfile, getSummary,
        savePlan, getPlanForWeek, setPendingPlanWeek, getPendingPlanWeek, getTodaySession,
        recordIntervention, setInterventionOutcome, markInterventionAction, getInterventions,
        isCoachEnabled, setCoachEnabled, getCoachFlags,
        _data: () => data,
    };
}

module.exports = { createProgressStore, CAPS, ACTIVITY_TYPES };
