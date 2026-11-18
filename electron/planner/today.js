/**
 * Date helpers and "today's session" for an approved weekly plan. Pure functions.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (n) => String(n).padStart(2, '0');
const localIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Monday of the week containing `ts`, as a local YYYY-MM-DD string. */
function weekStartFor(ts) {
    const d = new Date(ts);
    d.setHours(12, 0, 0, 0); // midday avoids DST edge cases
    const offset = (d.getDay() + 6) % 7; // Monday = 0
    return localIso(new Date(d.getTime() - offset * DAY_MS));
}

/** 1-7 position of `ts` inside the week that starts on `weekStart`. */
function dayIndex(weekStart, ts) {
    const start = new Date(`${weekStart}T12:00:00`);
    const d = new Date(ts);
    d.setHours(12, 0, 0, 0);
    return Math.round((d - start) / DAY_MS) + 1;
}

const sameLocalDay = (a, b) => localIso(new Date(a)) === localIso(new Date(b));

// Which recorded events count as doing a plan item
const ACTIVITY_MATCH = {
    quiz: 'quiz_question',
    flashcard: 'flashcard',
    sequence: 'sequence',
    library: 'library_view',
};

/**
 * @param {object|null} plan approved plan ({ week_start, days: [{ day, note, items }] })
 * @param {{ attempts: object[], activities: object[] }} data raw progress data
 * @returns {object|null} today's items with done flags, or null if no plan covers today
 */
function todaySession(plan, data, now = Date.now()) {
    if (!plan || !Array.isArray(plan.days) || !plan.week_start) return null;
    const idx = dayIndex(plan.week_start, now);
    if (idx < 1 || idx > 7) return null;
    const day = plan.days.find(d => d.day === idx) || { day: idx, note: '', items: [] };

    const todayAttempts = (data.attempts || []).filter(a => sameLocalDay(a.ts, now));
    const todayActs = (data.activities || []).filter(a => sameLocalDay(a.ts, now));

    const items = (day.items || []).filter(i => i && typeof i === 'object').map(raw => {
        const item = { ...raw, mudras: Array.isArray(raw.mudras) ? raw.mudras : [] };
        const touches = (list) => list.some(m => item.mudras.includes(m));
        let done;
        if (item.activity === 'ghost') {
            done = todayAttempts.some(a => a.source === 'ghost' && item.mudras.includes(a.mudra));
        } else {
            const type = ACTIVITY_MATCH[item.activity];
            done = todayActs.some(a => a.type === type && touches(a.mudras || []));
        }
        return { ...item, done };
    });

    return {
        weekStart: plan.week_start,
        day: idx,
        note: day.note || '',
        items,
        doneCount: items.filter(i => i.done).length,
        total: items.length,
    };
}

module.exports = { weekStartFor, dayIndex, todaySession };
