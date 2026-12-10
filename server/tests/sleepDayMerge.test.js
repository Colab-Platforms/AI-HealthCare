/**
 * Several sleeps on one wake-up day (2 Dec): a nap or a second shift sleep is
 * ADDED to the day, never written over the main sleep. Before, a 1 h nap after
 * a 7 h night made the day show 1 h.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeSleepDay } = require('../services/wearableIngestService');

const night = { sourceRecordId: 'n1', totalSleepMinutes: 420, deepSleepMinutes: 90, lightSleepMinutes: 240, remSleepMinutes: 90, awakeMinutes: 20, sleepScore: 82,
    bedTime: new Date('2026-12-01T17:30:00Z'), wakeTime: new Date('2026-12-02T00:30:00Z') };
const nap = { sourceRecordId: 'p1', totalSleepMinutes: 60, deepSleepMinutes: 10, lightSleepMinutes: 45, remSleepMinutes: 5, awakeMinutes: 5, sleepScore: 40,
    bedTime: new Date('2026-12-02T08:30:00Z'), wakeTime: new Date('2026-12-02T09:35:00Z') };

test('night then nap: the day is 8 h, score and times from the night', () => {
    const d1 = mergeSleepDay(null, night);
    const d2 = mergeSleepDay(d1, nap);
    assert.equal(d2.totalSleepMinutes, 480);
    assert.deepEqual([d2.deepSleepMinutes, d2.lightSleepMinutes, d2.remSleepMinutes, d2.awakeMinutes], [100, 285, 95, 25]);
    assert.equal(d2.sleepScore, 82);
    assert.equal(d2.wakeTime.toISOString(), night.wakeTime.toISOString());
    assert.equal(d2.sourceRecordId, 'n1');
    assert.equal(d2.sessionCount, 2);
});

test('nap arrives first, night later: same result (order does not matter)', () => {
    const d = mergeSleepDay(mergeSleepDay(null, nap), night);
    assert.equal(d.totalSleepMinutes, 480);
    assert.equal(d.sleepScore, 82);
    assert.deepEqual(d.records.map((r) => r.sourceRecordId), ['n1', 'p1']); // in bed-time order
});

test('the same sleep sent again (webhook + sync): replaced, not counted twice', () => {
    let d = mergeSleepDay(mergeSleepDay(null, night), nap);
    d = mergeSleepDay(d, { ...night });
    d = mergeSleepDay(d, { ...nap, totalSleepMinutes: 65 }); // refreshed value from the provider
    assert.equal(d.totalSleepMinutes, 485);
    assert.equal(d.sessionCount, 2);
});

test('rotating shift: two sleeps (4 h + 3 h) make a 7 h day', () => {
    const a = { sourceRecordId: 'a', totalSleepMinutes: 240, sleepScore: 70, bedTime: new Date('2026-12-02T01:30:00Z'), wakeTime: new Date('2026-12-02T05:30:00Z') };
    const b = { sourceRecordId: 'b', totalSleepMinutes: 180, sleepScore: 65, bedTime: new Date('2026-12-02T12:30:00Z'), wakeTime: new Date('2026-12-02T15:30:00Z') };
    const d = mergeSleepDay(mergeSleepDay(null, a), b);
    assert.equal(d.totalSleepMinutes, 420);
    assert.equal(d.sleepScore, 70); // the longer one
    assert.equal(d.deepSleepMinutes, null); // no stage data at all: unknown, not 0
});

test('a day stored before this fix keeps its sleep when a nap arrives', () => {
    const legacy = { totalSleepMinutes: 420, sleepScore: 80, sourceRecordId: 'old', bedTime: night.bedTime, wakeTime: night.wakeTime };
    const d = mergeSleepDay(legacy, nap);
    assert.equal(d.totalSleepMinutes, 480);
    assert.equal(d.sleepScore, 80);
    assert.equal(d.sessionCount, 2);
});
