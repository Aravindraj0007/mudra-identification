/**
 * Learner model: turns raw progress data into a per-mudra learning status and
 * a compact "student snapshot" the tutor sees at the start of every turn.
 *
 * Status ladder:  new -> seen -> learning -> practiced -> mastered
 *   seen       only looked at it (library, live detection)
 *   learning   has tried it (camera practice or recognition games)
 *   practiced  >= 2 correct with >= 60% accuracy (camera or recognition)
 *   mastered   recognises it reliably (>= 2 correct, >= 80%) AND, for single-hand
 *              mudras, performs it on camera (>= 3 successes, last 5 >= 75%)
 * Practiced/mastered mudras not touched for REVIEW_AFTER_DAYS are flagged for review.
 *
 * Pure module: no Electron or fs.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const REVIEW_AFTER_DAYS = 7;
const STATUSES = ['new', 'seen', 'learning', 'practiced', 'mastered'];
const RECOGNITION_TYPES = new Set(['flashcard', 'quiz_question', 'sequence']);
const VIEW_TYPES = new Set(['library_view', 'live_detect']);

const round2 = (x) => Math.round(x * 100) / 100;

function emptyStats() {
    return {
        views: 0,
        camera: { attempts: 0, successes: 0, recent: [] },
        recognition: { attempts: 0, correct: 0 },
        lastActivity: 0,
    };
}

function computeMudraStats(data) {
    const stats = {};
    const get = (name) => (stats[name] ||= emptyStats());

    for (const a of data.attempts) {
        const s = get(a.mudra);
        s.camera.attempts++;
        if (a.success) s.camera.successes++;
        s.camera.recent.push(Boolean(a.success));
        s.lastActivity = Math.max(s.lastActivity, a.ts);
    }
    for (const act of data.activities || []) {
        for (const m of act.mudras || []) {
            const s = get(m);
            if (VIEW_TYPES.has(act.type)) s.views++;
            if (RECOGNITION_TYPES.has(act.type) && typeof act.correct === 'boolean') {
                s.recognition.attempts++;
                if (act.correct) s.recognition.correct++;
            }
            s.lastActivity = Math.max(s.lastActivity, act.ts);
        }
    }
    for (const s of Object.values(stats)) s.camera.recent = s.camera.recent.slice(-5);
    return stats;
}

function statusFor(s, cameraCapable) {
    if (!s) return 'new';
    const cam = s.camera;
    const rec = s.recognition;
    if (cam.attempts === 0 && rec.attempts === 0) return s.views > 0 ? 'seen' : 'new';

    const camAcc = cam.attempts ? cam.successes / cam.attempts : 0;
    const recAcc = rec.attempts ? rec.correct / rec.attempts : 0;
    const recentCamAcc = cam.recent.length ? cam.recent.filter(Boolean).length / cam.recent.length : 0;

    const recognises = rec.correct >= 2 && recAcc >= 0.8;
    const performs = cam.successes >= 3 && recentCamAcc >= 0.75;
    if (recognises && (!cameraCapable || performs)) return 'mastered';

    const practicedCam = cam.successes >= 2 && camAcc >= 0.6;
    const practicedRec = rec.correct >= 2 && recAcc >= 0.6;
    if (practicedCam || practicedRec) return 'practiced';
    return 'learning';
}

function topStruggles(struggles = {}, mudra, limit = 2) {
    return Object.entries(struggles[mudra] || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([key, count]) => {
            const [finger, status] = key.split(':');
            return { finger, issue: status === 'too_bent' ? 'too bent' : 'too straight', count };
        });
}

/**
 * @param {object} data raw store data
 * @param {{ singleHandNames: string[], doubleHandNames: string[], now: number }} opts
 */
function computeLearner(data, { singleHandNames = [], doubleHandNames = [], now = Date.now() } = {}) {
    const stats = computeMudraStats(data);
    const single = new Set(singleHandNames);
    const allNames = [...new Set([...singleHandNames, ...doubleHandNames, ...Object.keys(stats)])];

    const mudras = {};
    const byStatus = Object.fromEntries(STATUSES.map(s => [s, []]));
    const reviewDue = [];

    for (const name of allNames) {
        const s = stats[name];
        const status = statusFor(s, single.has(name));
        byStatus[status].push(name);
        if (!s) continue;

        const daysSince = s.lastActivity ? Math.floor((now - s.lastActivity) / DAY_MS) : null;
        if ((status === 'practiced' || status === 'mastered') && daysSince >= REVIEW_AFTER_DAYS) reviewDue.push(name);

        mudras[name] = {
            status,
            hand: single.has(name) ? 'single' : 'double',
            camera: s.camera.attempts ? `${s.camera.successes}/${s.camera.attempts}` : null,
            recognition: s.recognition.attempts ? `${s.recognition.correct}/${s.recognition.attempts}` : null,
            views: s.views,
            struggles: topStruggles(data.struggles, name),
            lastActivity: new Date(s.lastActivity).toISOString(),
            daysSinceActivity: daysSince,
        };
    }

    return {
        statusCounts: Object.fromEntries(STATUSES.map(s => [s, byStatus[s].length])),
        byStatus,
        mudras,
        reviewDue,
    };
}

const ACTIVITY_LABELS = {
    library_view: 'read about',
    live_detect: 'showed on camera',
    flashcard: 'flashcard',
    quiz_question: 'quiz question on',
    sequence: 'sequence game with',
};

function describeActivity(act) {
    const label = ACTIVITY_LABELS[act.type] || act.type;
    const result = typeof act.correct === 'boolean' ? (act.correct ? ' (correct)' : ' (wrong)') : '';
    return `${label} ${(act.mudras || []).join(', ')}${result}`;
}

/**
 * Short plain-text summary injected into the tutor's system prompt every turn,
 * so replies are personal without the model having to call a tool first.
 */
function buildSnapshot(summary, { now = Date.now() } = {}) {
    const p = summary.profile || {};
    const L = summary.learner;
    const lines = [];

    const who = [p.name ? `Name: ${p.name}` : 'Name: unknown (ask once, naturally)',
        p.level ? `level: ${p.level}` : 'level: unknown',
        p.goals ? `goals: ${p.goals}` : null,
        p.language && p.language !== 'English' ? `prefers: ${p.language}` : null].filter(Boolean);
    lines.push(who.join(' | '));

    const totalActivity = summary.totalAttempts + (summary.totalActivities || 0);
    if (totalActivity === 0) {
        lines.push('Brand-new student: no activity recorded yet.');
        appendCoachLines(lines, summary);
        appendPlanLines(lines, summary);
        return lines.join('\n');
    }

    const c = L.statusCounts;
    lines.push(`Mudras: ${c.mastered} mastered, ${c.practiced} practiced, ${c.learning} learning, ${c.seen} only seen, ${c.new} not started. Streak: ${summary.streakDays} day(s).`);

    const learning = L.byStatus.learning.slice(0, 5).map(name => {
        const m = L.mudras[name];
        const bits = [m.camera && `camera ${m.camera}`, m.recognition && `recognition ${m.recognition}`].filter(Boolean);
        const st = m.struggles.map(s => `${s.finger} ${s.issue}`).join(', ');
        return `${name} (${bits.join(', ')}${st ? `; struggles: ${st}` : ''})`;
    });
    if (learning.length) lines.push(`Currently learning: ${learning.join('; ')}`);
    if (L.byStatus.mastered.length) lines.push(`Mastered: ${L.byStatus.mastered.slice(0, 10).join(', ')}`);
    if (L.reviewDue.length) lines.push(`Due for review (not practiced for ${REVIEW_AFTER_DAYS}+ days): ${L.reviewDue.slice(0, 5).join(', ')}`);

    if (summary.lastActiveAt) {
        const days = Math.floor((now - new Date(summary.lastActiveAt).getTime()) / DAY_MS);
        lines.push(`Last active: ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}.`);
    }
    if (summary.recentActivity?.length) lines.push(`Recent: ${summary.recentActivity.slice(-5).join('; ')}`);
    const note = summary.recentNotes?.[summary.recentNotes.length - 1];
    if (note) lines.push(`Last session note: ${note.summary}`);
    appendCoachLines(lines, summary);
    appendPlanLines(lines, summary);
    return lines.join('\n');
}

/** What the live coach saw this week, so the tutor can follow up without asking. */
function appendCoachLines(lines, summary) {
    const per = summary.coach?.perMudra || {};
    const items = Object.entries(per).sort((a, b) => b[1].cues - a[1].cues).slice(0, 4).map(([name, m]) => {
        const failed = m.failedStrategies.length ? `; did not work: ${m.failedStrategies.join(', ')}` : '';
        return `${name}: ${m.mainIssue} (${m.cues} cue(s), ${m.helped} helped${failed})`;
    });
    if (items.length) lines.push(`Live coach this week: ${items.join('; ')}. If they ask about these, try a different explanation than the ones that did not work.`);
}

function appendPlanLines(lines, summary) {
    const t = summary.todaySession;
    if (t) {
        const items = t.items.map(i => `${i.activity} ${i.mudras.join('/')} ${i.minutes}min${i.done ? ' (done)' : ''}`);
        lines.push(`Weekly plan, day ${t.day}/7 — today: ${items.join('; ') || 'rest day'} [${t.doneCount}/${t.total} done]`);
    } else if (summary.planAwaitingApproval) {
        lines.push('A weekly plan draft is waiting for the student to approve (use plan_practice to show it again).');
    } else {
        lines.push('No weekly plan this week (offer one with plan_practice if they want structure).');
    }
}

module.exports = { computeLearner, buildSnapshot, describeActivity, statusFor, STATUSES, REVIEW_AFTER_DAYS };
