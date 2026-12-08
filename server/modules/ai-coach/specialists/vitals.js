// Home readings the user logged: BP, blood sugar, HbA1c (8 Dec). "Mera BP
// kaisa hai?" used to get "I can't see BP here" (bp was marked unavailable)
// while the profile block already showed the 14-day average, so the answer
// contradicted itself. Reads the same rows the app's vitals screen shows.
//
// BP / sugar: last 14 days (the window vitalFindings uses), newest first.
// HbA1c: newest within 6 months. Numbers only from the rows, never estimated.

const { result, noData } = require('./common');

const DAY = 86400000;
const day = (d) => new Date(d).toISOString().slice(0, 10);
const CONTEXT = { fasting: 'fasting', after_meal: 'after a meal', random: 'random' };

async function defaultLoad(userId, now) {
    const HealthMetric = require('../../../models/HealthMetric');
    const since14 = new Date(now.getTime() - 14 * DAY);
    const since183 = new Date(now.getTime() - 183 * DAY);
    const q = (type, since, limit) => HealthMetric.find({ userId, type, recordedAt: { $gte: since } })
        .sort({ recordedAt: -1 }).limit(limit).select('value unit systolic diastolic readingContext recordedAt').lean().maxTimeMS(2000);
    const [bp, sugar, hba1c] = await Promise.all([q('blood_pressure', since14, 10), q('blood_sugar', since14, 10), q('hba1c', since183, 1)]);
    return { bp, sugar, hba1c };
}

const avg = (nums) => Math.round(nums.reduce((s, n) => s + n, 0) / nums.length);

async function vitalsSpecialist({ userId, now = new Date(), deps = {} }) {
    const load = deps.loadReadings || defaultLoad;
    const { bp = [], sugar = [], hba1c = [] } = await load(userId, now);
    if (!bp.length && !sugar.length && !hba1c.length) {
        return noData('vitals', ['blood_pressure', 'blood_sugar', 'hba1c'], 'No BP, sugar or HbA1c readings logged in the last 14 days (HbA1c: 6 months). Suggest logging one from the app or here in chat.');
    }
    const findings = [];
    if (bp.length) {
        const rows = bp.filter((r) => r.systolic && r.diastolic);
        findings.push(`BP readings, last 14 days, newest first: ${rows.map((r) => `${day(r.recordedAt)} ${r.systolic}/${r.diastolic}`).join('; ')}.`
            + (rows.length ? ` Average ${avg(rows.map((r) => r.systolic))}/${avg(rows.map((r) => r.diastolic))} over ${rows.length} readings.` : ''));
    } else findings.push('No BP readings in the last 14 days.');
    if (sugar.length) {
        findings.push(`Blood sugar readings, last 14 days, newest first: ${sugar.map((r) => `${day(r.recordedAt)} ${r.value} ${r.unit || 'mg/dL'}${CONTEXT[r.readingContext] ? ` (${CONTEXT[r.readingContext]})` : ''}`).join('; ')}.`);
    } else findings.push('No blood sugar readings in the last 14 days.');
    if (hba1c.length) findings.push(`Latest HbA1c: ${hba1c[0].value}% on ${day(hba1c[0].recordedAt)}.`);
    return result('vitals', {
        findings,
        data_used: [bp.length && 'blood_pressure', sugar.length && 'blood_sugar', hba1c.length && 'hba1c'].filter(Boolean),
        confidence: 'high',
    });
}

module.exports = { vitalsSpecialist };
