// Report vs earlier reports, test by test, like a doctor reads them (4 Dec).
// Pure, no AI. Used by GET /reports/:id/compare and by the comparison saved
// after upload, so both always say the same thing.
//
// Each test of the current report is compared with the LAST reading of the
// SAME test (canonical name, same unit) in the user's earlier OWN reports,
// whatever those reports were called: thyroid -> CBC -> thyroid compares TSH
// with the first thyroid report. "Earlier" is by the date printed on the
// report, so an old report uploaded late never compares with newer ones.
// Values flagged as possibly misread (valueChecks 'suspect') take no part.
//
//   compareWithEarlier(current, earlier) -> {
//     markers: [{ name, unit, currentValue, previousValue, previousDate, previousReportId,
//                 delta, percentChange, currentStatus, previousStatus, change }],
//     improvedCount, worsenedCount, sameCount, sharedMetricCount, overallTrend, latestPreviousReport
//   }
//   change: 'better' | 'worse' | 'same'
//     back in range = better; went out of range = worse; both out on the same
//     side = closer to / farther from the range; moved under 5% = same

const { canonicalMetricName } = require('../../../utils/metricNormalizer');
const { rangeOf, statusOf } = require('./labFindings');

const SAME_PCT = 5;

const dateOf = (r) => {
    const d = new Date(r.reportDate || r.createdAt);
    return Number.isNaN(d.getTime()) ? new Date(0) : d;
};
const unitKey = (u) => String(u || '').toLowerCase().replace(/\s+/g, '').replace(/µ/g, 'u');
const numberOf = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const m = String(v ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
};
const suspectKeys = (r) => new Set((r.valueChecks || []).filter((c) => c.status === 'suspect').map((c) => c.key));

// Readings of a report: canonical key -> { name, value, unit, metric }
function readings(report) {
    const skip = suspectKeys(report);
    const out = new Map();
    for (const [name, metric] of Object.entries(report.aiAnalysis?.metrics || {})) {
        const key = canonicalMetricName(name);
        const value = numberOf(metric?.value ?? metric?.result);
        if (!key || skip.has(key) || value === null || out.has(key)) continue;
        out.set(key, { name, value, unit: metric?.unit || '', metric });
    }
    return out;
}

function distance(value, status, range) {
    if (!range) return null;
    if (status === 'high') return Math.max(0, value - range.hi);
    if (status === 'low') return Math.max(0, range.lo - value);
    return 0;
}

function changeOf(prev, cur, range) {
    const ps = statusOf(prev.metric, prev.value);
    const cs = statusOf(cur.metric, cur.value);
    const moved = Math.abs(cur.value - prev.value) > Math.abs(prev.value) * (SAME_PCT / 100);
    if (!moved) return 'same';
    if (ps !== 'normal' && cs === 'normal') return 'better';
    if (ps === 'normal' && cs !== 'normal') return 'worse';
    if (ps === 'normal' && cs === 'normal') return 'same';
    if (ps !== cs) return 'worse'; // high -> low or low -> high: still out of range, other side
    const before = distance(prev.value, ps, range);
    const now = distance(cur.value, cs, range);
    if (before === null || now === null) {
        // No printed range: for a 'high' value lower is better, for 'low' higher is better.
        if (cs === 'high') return cur.value < prev.value ? 'better' : 'worse';
        if (cs === 'low') return cur.value > prev.value ? 'better' : 'worse';
        return 'same';
    }
    if (now < before) return 'better';
    if (now > before) return 'worse';
    return 'same';
}

function compareWithEarlier(current, earlier = []) {
    const at = dateOf(current);
    const older = earlier
        .filter((r) => String(r._id) !== String(current._id) && dateOf(r) < at)
        .sort((a, b) => dateOf(b) - dateOf(a)); // newest first
    const olderReadings = older.map((r) => ({ report: r, map: readings(r) }));

    const markers = [];
    let latestPreviousReport = null;
    for (const [key, cur] of readings(current)) {
        const hit = olderReadings.find((o) => o.map.has(key) && unitKey(o.map.get(key).unit) === unitKey(cur.unit));
        if (!hit) continue;
        const prev = hit.map.get(key);
        const range = rangeOf(cur.metric?.normalRange) || rangeOf(prev.metric?.normalRange);
        const delta = cur.value - prev.value;
        markers.push({
            name: key,
            unit: cur.unit || prev.unit,
            currentValue: cur.value,
            previousValue: prev.value,
            previousDate: dateOf(hit.report),
            previousReportId: hit.report._id,
            delta: Number(delta.toFixed(4)),
            percentChange: prev.value !== 0 ? Number(((delta / Math.abs(prev.value)) * 100).toFixed(1)) : null,
            currentStatus: statusOf(cur.metric, cur.value),
            previousStatus: statusOf(prev.metric, prev.value),
            change: changeOf(prev, cur, range),
        });
        if (!latestPreviousReport || dateOf(hit.report) > dateOf(latestPreviousReport)) latestPreviousReport = hit.report;
    }
    const count = (c) => markers.filter((m) => m.change === c).length;
    const improvedCount = count('better');
    const worsenedCount = count('worse');
    return {
        markers,
        improvedCount,
        worsenedCount,
        sameCount: count('same'),
        sharedMetricCount: markers.length,
        overallTrend: improvedCount > worsenedCount ? 'improving' : worsenedCount > improvedCount ? 'declining' : 'stable',
        latestPreviousReport,
    };
}

module.exports = { compareWithEarlier, changeOf };
