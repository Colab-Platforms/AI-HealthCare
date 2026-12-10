/**
 * Personal patterns (8 Dec): a real habit effect is found, random data or too
 * few days give nothing, and the wording never claims a cause.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { computePatterns, describePattern } = require('../modules/ai-coach/journal/patterns');

const key = (i) => new Date(Date.UTC(2026, 9, 1) + i * 86400000).toISOString().slice(0, 10);
const next = (k) => new Date(Date.parse(`${k}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
// deterministic pseudo-random so the test never flakes
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

function build(n, habitOn, effect) {
    const days = []; const outcomes = new Map();
    for (let i = 0; i < n; i++) {
        const k = key(i); const on = habitOn(i);
        days.push({ dateKey: k, alcohol: on, lateMeal: false, workout: null });
        outcomes.set(next(k), { sleepMin: 420 + Math.round((rnd() - 0.5) * 30) + (on ? effect : 0), recovery: 65 + Math.round((rnd() - 0.5) * 6) });
    }
    return { days, outcomes };
}

test('alcohol nights 50 min shorter -> one pattern with the real numbers; recovery unchanged -> not reported', () => {
    const { days, outcomes } = build(40, (i) => i % 4 === 0, -50);
    const p = computePatterns(days, outcomes);
    assert.equal(p.length, 1);
    assert.equal(p[0].habit, 'alcohol');
    assert.equal(p[0].metric, 'sleepMin');
    assert.ok(p[0].diff <= -40 && p[0].diff >= -60, String(p[0].diff));
    assert.equal(p[0].withDays, 10);
    assert.match(describePattern(p[0], true), /Jin dino alcohol liya, us raat neend aksar \d+ min kam rahi \(10 mein se \d+ baar\)/);
    assert.doesNotMatch(describePattern(p[0], false), /because|causes/i);
});

test('no real effect (noise only) -> no pattern; too few habit days -> no pattern; unknown days ignored', () => {
    assert.deepEqual(computePatterns(...Object.values(build(40, (i) => i % 4 === 0, 0))), []);
    assert.deepEqual(computePatterns(...Object.values(build(40, (i) => i < 4, -80))), []); // only 4 habit days
    const { days, outcomes } = build(40, (i) => i % 4 === 0, -50);
    assert.deepEqual(computePatterns(days.map((d) => ({ ...d, alcohol: null })), outcomes), []);
});
