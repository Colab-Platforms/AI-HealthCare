/**
 * Real MongoDB check for several sleeps on one day (2 Dec): applySleepSessions
 * against the staging database, including two sleeps written at the same
 * moment (webhook + REST sync). A throwaway user id; its rows are removed.
 *
 * Skipped unless USE_STAGING_DB=true.
 * Run: USE_STAGING_DB=true node --test tests/sleepDayMerge.staging.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dotenv').config();
const shouldRun = process.env.USE_STAGING_DB === 'true';

test('night + nap, re-sent sleep, and two sleeps at once: the day keeps every sleep once', { skip: !shouldRun }, async () => {
    const mongoose = require('mongoose');
    await require('../config/db')();
    assert.match(mongoose.connection.name, /staging$/, 'refusing to run outside staging');
    const SleepSession = require('../models/SleepSession');
    const { applySleepSessions } = require('../services/wearableIngestService');
    const user = new mongoose.Types.ObjectId();
    const date = '2026-12-02';
    const s = (id, minutes, score, bedIso) => ({ date, sourceRecordId: id, totalSleepMinutes: minutes, sleepScore: score, bedTime: new Date(bedIso), wakeTime: new Date(new Date(bedIso).getTime() + minutes * 60000) });
    try {
        await applySleepSessions(user, 'whoop', 'test', [s('night', 420, 82, '2026-12-01T17:30:00Z')]);
        await applySleepSessions(user, 'whoop', 'test', [s('nap', 60, 40, '2026-12-02T08:30:00Z')]);
        let day = await SleepSession.findOne({ user, deviceType: 'whoop' }).lean();
        assert.equal(day.totalSleepMinutes, 480, 'nap must add to the night, not replace it');
        assert.equal(day.sleepScore, 82);

        await applySleepSessions(user, 'whoop', 'test', [s('night', 420, 82, '2026-12-01T17:30:00Z')]); // re-sent
        day = await SleepSession.findOne({ user, deviceType: 'whoop' }).lean();
        assert.equal(day.totalSleepMinutes, 480, 're-sent sleep must not count twice');

        // two different sleeps for a new day, at the same moment
        const user2 = new mongoose.Types.ObjectId();
        await Promise.all([
            applySleepSessions(user2, 'whoop', 'test', [s('a', 240, 70, '2026-12-02T01:30:00Z')]),
            applySleepSessions(user2, 'whoop', 'test', [s('b', 180, 65, '2026-12-02T12:30:00Z')]),
        ]);
        const days = await SleepSession.find({ user: user2 }).lean();
        assert.equal(days.length, 1, 'one row per day');
        assert.equal(days[0].totalSleepMinutes, 420, 'both concurrent sleeps kept');
        assert.equal(days[0].sessionCount, 2);
        await SleepSession.deleteMany({ user: user2 });
    } finally {
        await SleepSession.deleteMany({ user });
        await mongoose.disconnect();
    }
});
