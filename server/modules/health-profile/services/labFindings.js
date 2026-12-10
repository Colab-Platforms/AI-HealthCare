// Out-of-range markers from the user's OWN reports -> HealthProfile.labFindings (3 Dec).
//
// Every module (food, exercise, supplements, coach, diet plan) reads the do /
// don't inputs from here instead of searching reports.
//
// Always REBUILT from all own reports, never patched, so delete / "this is my
// father's" / re-analysis / an old report uploaded late can never leave a
// stale row:
//   - one row per marker (canonical name), its newest value by REPORT date
//     (upload date ignored: a 2023 report uploaded today does not replace a
//     Dec 2026 value; a thyroid value stays when a later CBC has no TSH)
//   - only markers whose newest value is out of range; back in range -> gone
//   - history: last 3 values in the SAME unit (mg/dL vs mmol/L never mixed)
//   - trend: new / improving / worsening / same (moved under 5%)
//   - status re-checked against a simple printed range ("70-100"): the
//     range wins over a wrong AI "high" / "low"
//
// buildLabFindings(reports) is pure; rebuildLabFindings(userId) reads + writes.

const { canonicalMetricName } = require('../../../utils/metricNormalizer');
const { OWN_REPORT_FILTER } = require('./reportOwnership');

const HISTORY = 3;
const SAME_PCT = 5;
const MAX_REPORTS = 40;

const unitKey = (u) => String(u || '').toLowerCase().replace(/\s+/g, '').replace(/µ/g, 'u');

function numberOf(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const m = String(v ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
}

// "70-100", "70 – 100 mg/dL", "3.5 to 5.0". Anything else (cut-offs, category
// lists, "< 200") -> null: then the report's own status is used.
function rangeOf(text) {
    const m = String(text || '').replace(/,/g, '').match(/^\s*(-?\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(-?\d+(?:\.\d+)?)\s*[a-zA-Zµ/%^0-9.\s]*$/);
    if (!m) return null;
    const lo = Number(m[1]); const hi = Number(m[2]);
    return lo < hi ? { lo, hi } : null;
}

function statusOf(metric, value) {
    const range = rangeOf(metric?.normalRange);
    if (range && value !== null) {
        if (value > range.hi) return 'high';
        if (value < range.lo) return 'low';
        return 'normal';
    }
    const s = String(metric?.status || '').toLowerCase();
    if (/high|elevated|raised/.test(s)) return 'high';
    if (/low|deficien|decreased/.test(s)) return 'low';
    if (/abnormal|critical|positive|borderline/.test(s)) return 'abnormal';
    return 'normal';
}

// How far outside the range (0 = inside). Without a parseable range, the raw
// value: higher is worse for 'high', lower is worse for 'low'.
function distance(value, status, range) {
    if (range) return status === 'low' ? Math.max(0, range.lo - value) : Math.max(0, value - range.hi);
    return status === 'low' ? -value : value;
}

function trendOf(history, status, range) {
    if (history.length < 2 || status === 'abnormal') return 'new';
    const prev = history[history.length - 2].value;
    const last = history[history.length - 1].value;
    if (Math.abs(last - prev) <= Math.abs(prev) * (SAME_PCT / 100)) return 'same';
    const before = distance(prev, status, range);
    const now = distance(last, status, range);
    if (now < before) return 'improving';
    if (now > before) return 'worsening';
    return 'same';
}

const dateOf = (r) => {
    const d = new Date(r.reportDate || r.createdAt);
    return Number.isNaN(d.getTime()) ? new Date(0) : d;
};

function buildLabFindings(reports = []) {
    // newest report first; same report date -> the later upload first
    const sorted = [...reports].sort((a, b) => (dateOf(b) - dateOf(a)) || (new Date(b.createdAt || 0) - new Date(a.createdAt || 0)));
    const byKey = new Map(); // key -> readings, newest first

    for (const r of sorted) {
        const seen = new Set(); // one reading per marker per report
        // A value the AI may have misread is never used until the user confirms or corrects it.
        const suspect = new Set((r.valueChecks || []).filter((c) => c.status === 'suspect').map((c) => c.key));
        for (const [rawName, metric] of Object.entries(r.aiAnalysis?.metrics || {})) {
            const key = canonicalMetricName(rawName);
            if (!key || seen.has(key) || suspect.has(key)) continue;
            const value = numberOf(metric?.value ?? metric?.result);
            if (value === null) continue;
            seen.add(key);
            if (!byKey.has(key)) byKey.set(key, []);
            byKey.get(key).push({ name: rawName, value, metric, report: r, reportDate: dateOf(r) });
        }
    }

    const items = [];
    for (const [key, readings] of byKey) {
        const [latest] = readings;
        const status = statusOf(latest.metric, latest.value);
        if (status === 'normal') continue;
        const unit = latest.metric?.unit || '';
        const history = readings
            .filter((x) => unitKey(x.metric?.unit) === unitKey(unit))
            .slice(0, HISTORY)
            .reverse()
            .map((x) => ({ value: x.value, reportDate: x.reportDate }));
        items.push({
            key,
            name: latest.name,
            value: latest.value,
            unit,
            status,
            normalRange: latest.metric?.normalRange || undefined,
            reportId: latest.report._id,
            reportDate: latest.reportDate,
            history,
            trend: trendOf(history, status, rangeOf(latest.metric?.normalRange)),
        });
    }
    items.sort((a, b) => a.key.localeCompare(b.key));
    const latestReportDate = sorted.length ? dateOf(sorted[0]) : null;
    return { items, latestReportDate };
}

// Same findings as stored? (no write, no version bump when nothing moved)
function sameFindings(stored, next) {
    const plain = (f) => JSON.stringify((f?.items || []).map((i) => [
        i.key, i.value, i.unit, i.status, String(i.reportId || ''), new Date(i.reportDate || 0).getTime(), i.trend,
        (i.history || []).map((h) => [h.value, new Date(h.reportDate || 0).getTime()]),
    ]));
    return plain(stored) === plain(next);
}

async function rebuildLabFindings(userId, {
    HealthReport = require('../../../models/HealthReport'),
    writer = require('./profileWriteService'),
} = {}) {
    const reports = await HealthReport.find({ user: userId, status: 'completed', ...OWN_REPORT_FILTER })
        .sort({ reportDate: -1, createdAt: -1 })
        .limit(MAX_REPORTS)
        .select('reportDate createdAt aiAnalysis.metrics valueChecks')
        .lean();
    return writer.setLabFindings(userId, buildLabFindings(reports));
}

// Never throws: a findings error must not fail the report upload.
async function rebuildLabFindingsSafe(userId, deps) {
    try {
        return await rebuildLabFindings(userId, deps);
    } catch (err) {
        console.error(`[labFindings] rebuild failed for ${userId}:`, err.message);
        return null;
    }
}

module.exports = { buildLabFindings, sameFindings, rebuildLabFindings, rebuildLabFindingsSafe, rangeOf, statusOf };
