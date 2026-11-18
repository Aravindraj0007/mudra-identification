/**
 * Planner service used by the tutor tools and the chat widget's plan card.
 * Talks to the Python LangGraph service through the RPC client and keeps the
 * Electron progress store as the single writer of learner data.
 * Calls are serialised so a button click and a tutor tool call never interleave.
 */
const { weekStartFor } = require('./today');

function createPlannerService({ client, progress, knowledge, now = () => Date.now() }) {
    let chain = Promise.resolve();
    const serial = (fn) => {
        const run = chain.then(fn, fn);
        chain = run.catch(() => {});
        return run;
    };

    function afterResult(weekStart, result) {
        if (result.status === 'awaiting_approval') progress.setPendingPlanWeek(weekStart);
        else if (result.status === 'approved') progress.savePlan(result.plan);
        else if (result.status === 'cancelled') progress.setPendingPlanWeek(null);
        return result;
    }

    function start({ minutesPerDay, restart = false } = {}) {
        return serial(async () => {
            const weekStart = weekStartFor(now());
            const summary = progress.getSummary();
            const minutes = Number(minutesPerDay) || Number(summary.profile?.minutesPerDay) || 15;
            const result = await client.request('start', {
                week_start: weekStart,
                minutes_per_day: Math.max(5, Math.min(120, Math.round(minutes))),
                restart: Boolean(restart),
                profile: summary.profile || {},
                learner: {
                    byStatus: summary.learner.byStatus,
                    mudras: summary.learner.mudras,
                    reviewDue: summary.learner.reviewDue,
                    // Mudras the live coach could not fix with quick cues get priority
                    coachFlags: progress.getCoachFlags ? progress.getCoachFlags() : [],
                },
                catalog: { single: knowledge.listNames('single'), double: knowledge.listNames('double') },
            });
            return afterResult(weekStart, result);
        });
    }

    function resume({ action, feedback = '' } = {}) {
        return serial(async () => {
            const weekStart = weekStartFor(now());
            const result = await client.request('resume', { week_start: weekStart, action, feedback });
            return afterResult(weekStart, result);
        });
    }

    /** Pending draft for this week, without starting Python unless a draft actually exists. */
    function getPending() {
        return serial(async () => {
            const weekStart = weekStartFor(now());
            if (progress.getPendingPlanWeek() !== weekStart) return { status: 'none' };
            const result = await client.request('get_state', { week_start: weekStart });
            if (result.status !== 'awaiting_approval') progress.setPendingPlanWeek(null);
            return result;
        });
    }

    return { start, resume, getPending, today: () => progress.getTodaySession() };
}

module.exports = { createPlannerService };
