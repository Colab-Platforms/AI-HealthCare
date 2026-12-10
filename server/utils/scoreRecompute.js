// Fire-and-forget triggers for the Health Score engine — called from log-write
// endpoints (meals, water, steps, sleep, smoke, alcohol) so the Daily Score
// stays current without ever slowing down the request that logged the data.

const triggerDailyScoreRecompute = (userId, dateStr) => {
  const { calculateDailyScore } = require('../services/dailyHealthScoreService');
  const date = dateStr || new Date().toISOString().split('T')[0];
  calculateDailyScore(userId, date).catch((e) =>
    console.error(`[HealthScore] Daily recompute failed for user ${userId}:`, e.message),
  );
  // Today's insight cards follow the same writes (1 Dec): every caller of
  // this trigger is a log write.
  triggerInsightRefresh(userId, date);
};

// Today's insight cards (services/insightRefreshQueue): only for a write that
// lands on today. `dateStr` is a UTC or IST day key depending on the caller;
// both count as today (they differ only between 00:00 and 05:30 IST).
// A past day's edit can't change today's cards.
const isToday = (dateStr) => {
  if (!dateStr) return true;
  const day = String(dateStr).slice(0, 10);
  const utc = new Date().toISOString().slice(0, 10);
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  return day === utc || day === ist;
};
const triggerInsightRefresh = (userId, dateStr) => {
  if (!userId || !isToday(dateStr)) return;
  require('../services/insightRefreshQueue').scheduleInsightRefresh(userId).catch((e) =>
    console.error(`[InsightRefresh] schedule failed for user ${userId}:`, e.message),
  );
};

// Long-Term score is heavier (reads the latest report + 30/90-day rolling
// windows) — only trigger it on report upload/analysis, not on every log write.
// The weekly cron (see server/services/notificationScheduler or a dedicated
// cron job) handles the routine recompute for everyone else.
const triggerLongTermScoreRecompute = (userId) => {
  const { calculateLongTermScore } = require('../services/longTermHealthScoreService');
  calculateLongTermScore(userId).catch((e) =>
    console.error(`[HealthScore] Long-term recompute failed for user ${userId}:`, e.message),
  );
};

// Recovery score depends on HR/stress/vitals/sleep/prior-day activity —
// fired from the same wearable write endpoints as triggerDailyScoreRecompute,
// same fire-and-forget contract (never blocks or fails the request).
const triggerRecoveryScoreRecompute = (userId, dateStr) => {
  const { calculateRecoveryScore } = require('../services/recoveryScoreService');
  const date = dateStr || new Date().toISOString().split('T')[0];
  calculateRecoveryScore(userId, date).catch((e) =>
    console.error(`[RecoveryScore] Recompute failed for user ${userId}:`, e.message),
  );
};

module.exports = { triggerDailyScoreRecompute, triggerLongTermScoreRecompute, triggerRecoveryScoreRecompute, triggerInsightRefresh, isToday };
