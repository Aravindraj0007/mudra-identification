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

const CAPS = { attempts: 2000, quizzes: 200, notes: 100, activities: 3000, plans: 20 };
const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVITY_TYPES = ['library_view', 'live_detect', 'flashcard', 'quiz_question', 'sequence'];
const LEVELS = ['beginner', 'intermediate', 'advanced'];
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];

const emptyData = () => ({
    version: 3, attempts: [], quizzes: [], notes: [], activities: [], struggles: {}, profile: {},
    plans: [], pendingPlanWeek: null,
});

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
        };
    }

    return {
        recordAttempt, recordActivity, recordQuiz, recordStruggles, saveNote,
        getProfile, updateProfile, getSummary,
        savePlan, getPlanForWeek, setPendingPlanWeek, getPendingPlanWeek, getTodaySession,
        _data: () => data,
    };
}

module.exports = { createProgressStore, CAPS, ACTIVITY_TYPES };
