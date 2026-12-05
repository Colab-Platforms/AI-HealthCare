/**
 * Today's insight cards follow every write (1 Dec): one queued job per user per
 * window, one run per user at a time, a write during a run is never lost, a
 * failure never blocks the next run, and only today's writes count.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const queue = require('../services/insightRefreshQueue');
const { scheduleInsightRefresh, runTodayRefresh, MAX_ROUNDS } = queue;
const { isToday, triggerInsightRefresh } = require('../utils/scoreRecompute');

const USER = '6abb647c545942b9e31f8a78';
const quiet = { error() {}, warn() {} };

// ── scheduling ─────────────────────────────────────────────────────────────

test('queued through QStash, no Redis: 2 s later, retried, one job per user per 10 s window', async () => {
    const sent = [];
    const client = { publishJSON: async (msg) => { sent.push(msg); } };
    const url = 'https://api.example.test/api/insights/internal/refresh-today';
    const t = 1_700_000_000_000;
    assert.equal(await scheduleInsightRefresh(USER, { client, url, now: t, redis: null }), 'queued');
    await scheduleInsightRefresh(USER, { client, url, now: t + 4000, redis: null });
    await scheduleInsightRefresh(USER, { client, url, now: t + 12000, redis: null });
    assert.equal(sent[0].url, url);
    assert.deepEqual(sent[0].body, { userId: USER, reason: 'data' });
    assert.equal(sent[0].delay, 2);
    assert.equal(sent[0].retries, 2);
    assert.equal(sent[0].deduplicationId, sent[1].deduplicationId); // same window: QStash keeps one
    assert.notEqual(sent[0].deduplicationId, sent[2].deduplicationId); // next window: a new job
});

// A tiny in-memory Redis for the queued marker.
function fakeRedis() {
    const store = new Map();
    return {
        store,
        set: async (k, v, ...opts) => { if (opts.includes('NX') && store.has(k)) return null; store.set(k, v); return 'OK'; },
        get: async (k) => store.get(k) ?? null,
        getdel: async (k) => { const v = store.get(k) ?? null; store.delete(k); return v; },
        del: async (k) => { store.delete(k); return 1; },
        exists: async (k) => (store.has(k) ? 1 : 0),
    };
}

test('with Redis (5 Dec race fix): writes before the job starts share it; a write after it started queues a new one', async () => {
    const sent = [];
    const client = { publishJSON: async (msg) => { sent.push(msg); } };
    const url = 'https://api.example.test/api/insights/internal/refresh-today';
    const redis = fakeRedis();
    const t = 1_700_000_000_000;
    assert.equal(await scheduleInsightRefresh(USER, { client, url, now: t, redis }), 'queued');
    assert.equal(await scheduleInsightRefresh(USER, { client, url, now: t + 2000, redis }), 'already_queued'); // job not started: it will read this write
    assert.equal(sent.length, 1);
    await runTodayRefresh(USER, { refresh: async () => ({}), redis }); // the job runs (and reads the data)
    // Same 10 s window as the first write: the old dedup id would have dropped this one.
    assert.equal(await scheduleInsightRefresh(USER, { client, url, now: t + 8000, redis }), 'queued');
    assert.equal(sent.length, 2);
    assert.notEqual(sent[0].deduplicationId, sent[1].deduplicationId);
});

test('with Redis: queue down -> marker freed and the refresh runs here', async () => {
    const redis = fakeRedis();
    const local = [];
    const down = { publishJSON: async () => { throw new Error('qstash down'); } };
    assert.equal(await scheduleInsightRefresh(USER, { client: down, url: 'https://x.test/p', redis, runLocal: (id) => local.push(id), logger: quiet }), 'local');
    assert.equal(redis.store.has(`queued:insight-today:${USER}`), false);
    assert.deepEqual(local, [USER]);
});

test('no QStash / no public URL / queue down -> runs in this process; no user -> nothing', async () => {
    const local = [];
    const runLocal = (id) => local.push(id);
    assert.equal(await scheduleInsightRefresh(USER, { client: null, url: 'https://x.test/p', runLocal }), 'local');
    assert.equal(await scheduleInsightRefresh(USER, { client: { publishJSON: async () => {} }, url: null, runLocal }), 'local');
    const down = { publishJSON: async () => { throw new Error('qstash down'); } };
    assert.equal(await scheduleInsightRefresh(USER, { client: down, url: 'https://x.test/p', runLocal, logger: quiet }), 'local');
    assert.deepEqual(local, [USER, USER, USER]);
    assert.equal(await scheduleInsightRefresh(null, { runLocal }), 'skipped');
});

test('workerUrl: only a real http(s) API_PUBLIC_URL, trailing slash trimmed', () => {
    const prev = process.env.API_PUBLIC_URL;
    try {
        process.env.API_PUBLIC_URL = 'https://api.take.test/';
        assert.equal(queue.workerUrl(), 'https://api.take.test/api/insights/internal/refresh-today');
        process.env.API_PUBLIC_URL = 'not a url';
        assert.equal(queue.workerUrl(), null);
        delete process.env.API_PUBLIC_URL;
        assert.equal(queue.workerUrl(), null);
    } finally {
        if (prev === undefined) delete process.env.API_PUBLIC_URL; else process.env.API_PUBLIC_URL = prev;
    }
});

// ── the worker ─────────────────────────────────────────────────────────────

test('a write during a run is not lost: the busy call marks dirty, the running worker goes once more', async () => {
    let calls = 0;
    let release;
    const firstRunStarted = new Promise((r) => { release = r; });
    let finishFirst;
    const refresh = async () => {
        calls++;
        if (calls === 1) { release(); await new Promise((r) => { finishFirst = r; }); }
        return { overall: 'updated' };
    };
    const running = runTodayRefresh(USER, { refresh, redis: null });
    await firstRunStarted;
    const second = await runTodayRefresh(USER, { refresh, redis: null }); // a write arrives mid-run
    assert.equal(second.status, 'busy');
    finishFirst();
    const done = await running;
    assert.equal(done.status, 'done');
    assert.equal(done.rounds, 2);
    assert.equal(calls, 2);
    // lock released: the next write runs right away
    assert.equal((await runTodayRefresh(USER, { refresh: async () => ({}), redis: null })).status, 'done');
});

test('rounds are bounded even if writes keep coming', async () => {
    let calls = 0;
    const refresh = async () => {
        calls++;
        await runTodayRefresh(USER, { refresh: async () => ({}), redis: null }); // always busy -> dirty
        return {};
    };
    const out = await runTodayRefresh(USER, { refresh, redis: null });
    assert.equal(out.rounds, MAX_ROUNDS);
    assert.equal(calls, MAX_ROUNDS);
});

test('a failing refresh reports error and does not keep the user locked', async () => {
    const out = await runTodayRefresh(USER, { refresh: async () => { throw new Error('db down'); }, redis: null, logger: quiet });
    assert.equal(out.status, 'error');
    assert.equal((await runTodayRefresh(USER, { refresh: async () => ({ ok: 1 }), redis: null })).status, 'done');
});

test('with Redis: lock with NX + expiry, dirty read once with GETDEL, lock deleted after', async () => {
    const store = new Map();
    const cmds = [];
    const redis = {
        set: async (k, v, ...opts) => { cmds.push(['set', k, ...opts]); if (opts.includes('NX') && store.has(k)) return null; store.set(k, v); return 'OK'; },
        getdel: async (k) => { const v = store.get(k) ?? null; store.delete(k); return v; },
        del: async (k) => { store.delete(k); return 1; },
    };
    const out = await runTodayRefresh(USER, { refresh: async () => ({}), redis });
    assert.equal(out.status, 'done');
    assert.deepEqual(cmds[0], ['set', `lock:insight-today:${USER}`, 'NX', 'PX', 120000]);
    assert.equal(store.has(`lock:insight-today:${USER}`), false);
});

// ── only today's writes ────────────────────────────────────────────────────

test('isToday: today (UTC or IST key) or no date counts; a past day does not', () => {
    const utc = new Date().toISOString().slice(0, 10);
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    assert.equal(isToday(utc), true);
    assert.equal(isToday(ist), true);
    assert.equal(isToday(undefined), true);
    assert.equal(isToday('2026-01-01'), false);
});

test('triggerInsightRefresh: schedules for today, never for a past-day edit', async () => {
    const orig = queue.scheduleInsightRefresh;
    const seen = [];
    queue.scheduleInsightRefresh = async (id) => { seen.push(String(id)); return 'queued'; };
    try {
        triggerInsightRefresh(USER, new Date().toISOString().slice(0, 10));
        triggerInsightRefresh(USER, '2026-01-01');
        triggerInsightRefresh(null);
        await new Promise((r) => setImmediate(r));
        assert.deepEqual(seen, [USER]);
    } finally {
        queue.scheduleInsightRefresh = orig;
    }
});

// ── "refreshing" flag for the app ──────────────────────────────────────────

test('refreshing: set by a data write, cleared when the worker finishes; an app open never sets it', async () => {
    const id = '6abb647c545942b9e31f8a99';
    const runLocal = () => {};
    assert.equal(await queue.isRefreshPending(id, null), false);
    await scheduleInsightRefresh(id, { client: null, url: null, runLocal, redis: null, reason: 'open' });
    assert.equal(await queue.isRefreshPending(id, null), false); // polling must not keep itself alive
    await scheduleInsightRefresh(id, { client: null, url: null, runLocal, redis: null });
    assert.equal(await queue.isRefreshPending(id, null), true);
    await runTodayRefresh(id, { refresh: async () => ({}), redis: null });
    assert.equal(await queue.isRefreshPending(id, null), false);
});
