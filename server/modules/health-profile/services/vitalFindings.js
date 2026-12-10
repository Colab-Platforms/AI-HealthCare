// HealthProfile.vitalFindings (4 Dec): what the user's own home readings say,
// so food / exercise / diet plan can act on a high BP even when the profile has
// no "Hypertension". Derived like labFindings: only ProfileWriteService.
// setVitalFindings writes it; it never adds a condition (that needs the user's yes).
//
//   buildVitalFindings(metrics, now) -> { bp, fastingSugar, hba1c, windowDays }   (pure)
//   rebuildVitalFindings(userId)      -> reads HealthMetric, writes the profile
//
// Rules
// - BP and fasting sugar: average of the last 14 days, and only with 3+
//   readings. One high reading (tea, stress, a rush) is not a finding.
// - BP (average): >= 180 / >= 120 very_high (see a doctor now), >= 140 / >= 90
//   high, >= 130 / >= 80 elevated, else normal. 140/90 is the home / office
//   hypertension line of ESH 2023 and ISH 2020; 180/120 is the severe level of
//   ACC/AHA 2017. Either number past the line counts.
// - Fasting sugar (average, mg/dL; mmol/L x 18): >= 126 high, 100-125
//   prediabetes range, < 70 low, else normal (ADA Standards of Care).
// - HbA1c: newest reading of the last 183 days, one is enough (a lab-type
//   test): >= 6.5 high, 5.7-6.4 prediabetes range, else normal (ADA).

const DAY = 86400000;
const WINDOW_DAYS = 14;
const MIN_READINGS = 3;
const HBA1C_DAYS = 183;
const MMOL_TO_MGDL = 18.016;

const round = (v, d = 0) => Number(v.toFixed(d));
const avg = (list) => list.reduce((s, v) => s + v, 0) / list.length;

function bpStatus(sys, dia) {
    if (sys >= 180 || dia >= 120) return 'very_high';
    if (sys >= 140 || dia >= 90) return 'high';
    if (sys >= 130 || dia >= 80) return 'elevated';
    return 'normal';
}
const sugarStatus = (mg) => (mg >= 126 ? 'high' : mg >= 100 ? 'prediabetes' : mg < 70 ? 'low' : 'normal');
const hba1cStatus = (v) => (v >= 6.5 ? 'high' : v >= 5.7 ? 'prediabetes' : 'normal');

const toMgdl = (m) => (/mmol/i.test(String(m.unit || '')) ? m.value * MMOL_TO_MGDL : m.value);
const isFasting = (m) => /fast/i.test(String(m.readingContext || ''));

function buildVitalFindings(metrics = [], now = new Date()) {
    const since = now.getTime() - WINDOW_DAYS * DAY;
    const at = (m) => new Date(m.recordedAt).getTime();
    const recent = metrics.filter((m) => at(m) >= since && at(m) <= now.getTime() + DAY);
    const out = { windowDays: WINDOW_DAYS };

    const bp = recent.filter((m) => m.type === 'blood_pressure' && Number.isFinite(m.systolic) && Number.isFinite(m.diastolic));
    if (bp.length >= MIN_READINGS) {
        const sys = round(avg(bp.map((m) => m.systolic)));
        const dia = round(avg(bp.map((m) => m.diastolic)));
        out.bp = {
            status: bpStatus(sys, dia),
            avgSystolic: sys,
            avgDiastolic: dia,
            readings: bp.length,
            highReadings: bp.filter((m) => m.systolic >= 140 || m.diastolic >= 90).length,
            lastAt: new Date(Math.max(...bp.map(at))),
        };
    }

    const sugar = recent.filter((m) => m.type === 'blood_sugar' && isFasting(m) && Number.isFinite(m.value));
    if (sugar.length >= MIN_READINGS) {
        const mg = round(avg(sugar.map(toMgdl)));
        out.fastingSugar = { status: sugarStatus(mg), avg: mg, unit: 'mg/dL', readings: sugar.length, lastAt: new Date(Math.max(...sugar.map(at))) };
    }

    const a1c = metrics
        .filter((m) => m.type === 'hba1c' && Number.isFinite(m.value) && at(m) >= now.getTime() - HBA1C_DAYS * DAY && at(m) <= now.getTime() + DAY)
        .sort((a, b) => at(b) - at(a))[0];
    if (a1c) out.hba1c = { status: hba1cStatus(a1c.value), value: a1c.value, recordedAt: new Date(a1c.recordedAt) };

    return out;
}

// Same findings as stored (computedAt ignored)? Then no write, no version bump.
function sameVitals(stored, next) {
    const plain = (f) => JSON.stringify(['bp', 'fastingSugar', 'hba1c'].map((k) => {
        const x = f?.[k];
        if (!x || !x.status) return null; // an empty stored sub-object = none
        return Object.keys(x).sort().map((key) => [key, x[key] instanceof Date || key.endsWith('At') ? new Date(x[key]).getTime() : x[key]]);
    }));
    return plain(stored) === plain(next);
}

async function rebuildVitalFindings(userId, {
    HealthMetric = require('../../../models/HealthMetric'),
    writer = require('./profileWriteService'),
    now = new Date(),
} = {}) {
    const metrics = await HealthMetric.find({
        userId,
        $or: [
            { type: { $in: ['blood_pressure', 'blood_sugar'] }, recordedAt: { $gte: new Date(now.getTime() - WINDOW_DAYS * DAY) } },
            { type: 'hba1c', recordedAt: { $gte: new Date(now.getTime() - HBA1C_DAYS * DAY) } },
        ],
    }).select('type value unit systolic diastolic readingContext recordedAt').lean().maxTimeMS(10000);
    return writer.setVitalFindings(userId, buildVitalFindings(metrics, now));
}

// Never throws: a findings error must not fail saving the reading.
async function rebuildVitalFindingsSafe(userId, deps) {
    let result = null;
    try {
        result = await rebuildVitalFindings(userId, deps);
    } catch (err) {
        console.error(`[vitalFindings] rebuild failed for ${userId}:`, err.message);
        return null;
    }
    // "Has a doctor told you ...?" opened / closed from the new findings (never throws).
    if (!deps) await require('./vitalProfileQuestions').syncVitalQuestionsSafe(userId);
    return result;
}

module.exports = { buildVitalFindings, sameVitals, rebuildVitalFindings, rebuildVitalFindingsSafe, bpStatus, WINDOW_DAYS, MIN_READINGS };
