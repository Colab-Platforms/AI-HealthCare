// Personal patterns (8 Dec, WHOOP-style): what the user's own days show about
// a habit and the night / morning after it. Pure: days in, patterns out.
//
//   days:     [{ dateKey, alcohol, lateMeal, workout, smoke, stressHigh, caffeineLate }]  (true / false / null = unknown)
//   outcomes: Map(dateKey -> { sleepMin, recovery })  keyed by the MORNING the night ended
//             (a habit on day D is compared with the night ending D + 1)
//
// A pattern is reported only when the data holds it up:
//   - at least MIN_DAYS days with the habit and MIN_DAYS without, in the window
//   - a difference that matters (sleep >= 25 min, recovery >= 8 points)
//   - most habit days on the same side (>= 65% below / above the other days' median)
// Correlation, not cause: the wording says "tends to", never "because".

const MIN_DAYS = 5;
const MIN_SLEEP_DIFF = 25;      // minutes
const MIN_RECOVERY_DIFF = 8;    // points (0-100)
const MIN_CONSISTENCY = 0.65;

const HABITS = {
    alcohol: { en: 'you had alcohol', hi: 'alcohol liya' },
    lateMeal: { en: 'you ate after 9:30 pm', hi: 'raat 9:30 ke baad khana khaya' },
    workout: { en: 'you worked out', hi: 'workout kiya' },
    smoke: { en: 'you smoked', hi: 'cigarette pi' },
    stressHigh: { en: 'you said stress was high', hi: 'stress zyada bataya' },
    caffeineLate: { en: 'you had tea / coffee in the evening', hi: 'shaam ko chai / coffee li' },
};
const OUTCOMES = {
    sleepMin: { min: MIN_SLEEP_DIFF, en: 'sleep', unit: 'min' },
    recovery: { min: MIN_RECOVERY_DIFF, en: 'next-morning recovery', unit: 'points' },
};

const nextDay = (key) => new Date(Date.parse(`${key}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function computePatterns(days = [], outcomes = new Map()) {
    const out = [];
    for (const habit of Object.keys(HABITS)) {
        for (const [metric, rule] of Object.entries(OUTCOMES)) {
            const withH = [];
            const without = [];
            for (const d of days) {
                if (d[habit] !== true && d[habit] !== false) continue;
                const o = outcomes.get(nextDay(d.dateKey));
                const v = o?.[metric];
                if (typeof v !== 'number' || !Number.isFinite(v)) continue;
                (d[habit] ? withH : without).push(v);
            }
            if (withH.length < MIN_DAYS || without.length < MIN_DAYS) continue;
            const diff = mean(withH) - mean(without);
            if (Math.abs(diff) < rule.min) continue;
            const mid = median(without);
            const sameSide = withH.filter((v) => (diff < 0 ? v < mid : v > mid)).length;
            const consistency = sameSide / withH.length;
            if (consistency < MIN_CONSISTENCY) continue;
            out.push({
                habit, metric,
                diff: Math.round(diff),
                withAvg: Math.round(mean(withH)), withoutAvg: Math.round(mean(without)),
                withDays: withH.length, withoutDays: without.length,
                sameSide, consistency: Math.round(consistency * 100) / 100,
            });
        }
    }
    // Biggest effects first (relative to what matters for that metric).
    return out.sort((a, b) => Math.abs(b.diff) / OUTCOMES[b.metric].min - Math.abs(a.diff) / OUTCOMES[a.metric].min);
}

// One plain line per pattern, for the chat and the insight cards.
function describePattern(p, hinglish = false) {
    const h = HABITS[p.habit];
    const o = OUTCOMES[p.metric];
    const amount = `${Math.abs(p.diff)} ${o.unit}`;
    const dir = p.diff < 0 ? (hinglish ? 'kam' : 'lower') : (hinglish ? 'zyada' : 'higher');
    const what = p.metric === 'sleepMin' ? (hinglish ? 'neend' : 'your sleep') : (hinglish ? 'agli subah ka recovery' : 'your next-morning recovery');
    return hinglish
        ? `Jin dino ${h.hi}, us raat ${what} aksar ${amount} ${dir} rahi (${p.withDays} mein se ${p.sameSide} baar).`
        : `On days ${h.en}, ${what} tended to be ${amount} ${dir} (${p.sameSide} of ${p.withDays} times).`;
}

module.exports = { computePatterns, describePattern, HABITS, MIN_DAYS, MIN_SLEEP_DIFF, MIN_RECOVERY_DIFF };
