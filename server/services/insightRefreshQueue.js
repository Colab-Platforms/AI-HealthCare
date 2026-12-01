// Today's insight cards follow the data as it arrives (1 Dec).
//
// Every log write already calls utils/scoreRecompute.triggerDailyScoreRecompute
// (meals, water, steps, sleep, workouts, smoking, alcohol, wearable syncs). That
// trigger now also asks for today's insights to be refreshed:
//
//   scheduleInsightRefresh(userId)   called on every write; cheap (~10 ms), never throws
//        |  QStash job (API_PUBLIC_URL set): retried, survives a serverless
//        |  function ending after its response (Vercel); one job per user per
//        |  10 s window (deduplicationId), sent 5 s later so a burst of writes
//        |  (a meal + its water) is read in one go
//        |  no QStash / no URL: run in this process (local dev, Render)
//        v
//   runTodayRefresh(userId)          the worker: one run per user at a time
//        |  Redis lock; a request that finds it busy marks the user dirty, and
//        |  the running worker does one more round after it, so the last write
//        |  is never missed and two runs never write the same card at once
//        v
//   dailyInsightService.refreshTodayInsights(userId)
//        rebuilds the band labels (no LLM) and rewrites only the cards whose
//        band changed (water 250 -> 500 ml crosses just_started -> low: the
//        hydration + overall cards change; 500 -> 750 does not: nothing runs).
//
// Set API_PUBLIC_URL (the API's own public base URL, e.g. the Render URL) on
// BOTH Vercel and Render, with QSTASH_TOKEN and the signing keys.

const WORKER_PATH = '/api/insights/internal/refresh-today';
const DEDUP_WINDOW_MS = 10 * 1000;
const SEND_DELAY_SECONDS = 5;
const LOCK_MS = 2 * 60 * 1000;   // longer than a worst-case run (several LLM calls)
const DIRTY_MS = 5 * 60 * 1000;
const MAX_ROUNDS = 3;            // bounded even if writes keep arriving

const workerUrl = () => {
    const base = String(process.env.API_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    return /^https?:\/\//.test(base) ? `${base}${WORKER_PATH}` : null;
};

let qstash = null;
function qstashClient() {
    if (!process.env.QSTASH_TOKEN) return null;
    if (!qstash) {
        const { Client } = require('@upstash/qstash');
        qstash = new Client({ token: process.env.QSTASH_TOKEN });
    }
    return qstash;
}

// ── lock + dirty flag (Redis, or this process without Redis) ───────────────
const localLocks = new Set();
const localDirty = new Set();
const redisClient = () => require('../utils/redisClient').getClient();

async function acquire(key, redis) {
    if (redis) return (await redis.set(key, '1', 'NX', 'PX', LOCK_MS)) === 'OK';
    if (localLocks.has(key)) return false;
    localLocks.add(key);
    return true;
}
async function release(key, redis) {
    if (redis) await redis.del(key).catch(() => {});
    else localLocks.delete(key);
}
async function markDirty(key, redis) {
    if (redis) await redis.set(key, '1', 'PX', DIRTY_MS).catch(() => {});
    else localDirty.add(key);
}
// true once per mark (reading clears it)
async function takeDirty(key, redis) {
    if (redis) return Boolean(await redis.getdel(key).catch(() => null));
    const had = localDirty.has(key);
    localDirty.delete(key);
    return had;
}

/**
 * The worker. Never throws.
 * @returns {{ status: 'done'|'busy'|'error', rounds?: number, result?: object }}
 */
async function runTodayRefresh(userId, {
    refresh = (id) => require('./dailyInsightService').refreshTodayInsights(id),
    redis = redisClient(),
    logger = console,
} = {}) {
    const id = String(userId);
    const lockKey = `lock:insight-today:${id}`;
    const dirtyKey = `dirty:insight-today:${id}`;
    try {
        if (!(await acquire(lockKey, redis))) {
            // Someone is refreshing this user right now: make them go once more.
            await markDirty(dirtyKey, redis);
            return { status: 'busy' };
        }
    } catch (err) {
        logger.error(`[InsightRefresh] lock failed for user ${id}: ${err.message}`);
        return { status: 'error' };
    }
    let rounds = 0;
    let result;
    try {
        do {
            rounds++;
            await takeDirty(dirtyKey, redis); // writes from now on count for the next round
            result = await refresh(id);
        } while (rounds < MAX_ROUNDS && await takeDirty(dirtyKey, redis));
        return { status: 'done', rounds, result };
    } catch (err) {
        logger.error(`[InsightRefresh] refresh failed for user ${id}: ${err.message}`);
        return { status: 'error', rounds };
    } finally {
        await release(lockKey, redis);
    }
}

/**
 * Ask for today's cards to follow new data. Call after any write of the
 * user's data; never throws, never blocks on the refresh itself.
 * @returns {Promise<'queued'|'local'|'skipped'>}
 */
async function scheduleInsightRefresh(userId, {
    reason = 'data',
    now = Date.now(),
    client = qstashClient(),
    url = workerUrl(),
    runLocal = (id) => setImmediate(() => { runTodayRefresh(id).catch(() => {}); }),
    logger = console,
} = {}) {
    if (!userId) return 'skipped';
    const id = String(userId);
    if (client && url) {
        try {
            await client.publishJSON({
                url,
                body: { userId: id, reason },
                delay: SEND_DELAY_SECONDS,
                deduplicationId: `insight-today-${id}-${Math.floor(now / DEDUP_WINDOW_MS)}`,
                retries: 2,
            });
            return 'queued';
        } catch (err) {
            logger.warn(`[InsightRefresh] queue failed for user ${id}, running here: ${err.message}`);
        }
    }
    runLocal(id);
    return 'local';
}

module.exports = { scheduleInsightRefresh, runTodayRefresh, workerUrl, WORKER_PATH, MAX_ROUNDS };
