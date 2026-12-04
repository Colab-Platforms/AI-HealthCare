/**
 * Test-by-test report comparison (4 Dec), user Amish.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareWithEarlier } = require('../modules/health-profile/services/reportCompare');

let n = 0;
const rep = (date, metrics, extra = {}) => ({ _id: `r${++n}`, reportType: 'Report', reportDate: new Date(date), aiAnalysis: { metrics }, ...extra });
const m = (value, normalRange, unit = 'mg/dL', status) => ({ value, unit, normalRange, status });
const byName = (r) => Object.fromEntries(r.markers.map((x) => [x.name, x]));

test('thyroid -> CBC -> thyroid: TSH compared with the first thyroid report, not the CBC', () => {
    const thyroid1 = rep('2026-01-10', { TSH: m(6.5, '0.5-4.5', 'mIU/L') });
    const cbc = rep('2026-03-10', { Hemoglobin: m(13.5, '13-17', 'g/dL') });
    const thyroid2 = rep('2026-06-10', { TSH: m(4.0, '0.5-4.5', 'mIU/L') });
    const r = compareWithEarlier(thyroid2, [cbc, thyroid1]);
    assert.equal(r.sharedMetricCount, 1);
    const tsh = byName(r).TSH;
    assert.deepEqual([tsh.previousValue, tsh.currentValue, tsh.change], [6.5, 4.0, 'better']);
    assert.equal(String(tsh.previousReportId), String(thyroid1._id));
    assert.equal(r.overallTrend, 'improving');
});

test('each test takes its own last reading (different earlier reports)', () => {
    const lipid = rep('2026-02-01', { 'LDL Cholesterol': m(150, '0-100') });
    const sugar = rep('2026-04-01', { HbA1c: m(6.0, '4-5.6', '%') });
    const now = rep('2026-07-01', { 'LDL Cholesterol': m(180, '0-100'), HbA1c: m(5.5, '4-5.6', '%') });
    const r = byName(compareWithEarlier(now, [lipid, sugar]));
    assert.equal(r['LDL Cholesterol'].change, 'worse');
    assert.equal(r.HbA1c.change, 'better');
});

test('an old report uploaded late compares only with reports dated before it', () => {
    const recent = rep('2026-11-01', { 'Uric Acid': m(8.5, '3.5-7.2') });
    const old = rep('2023-05-01', { 'Uric Acid': m(5, '3.5-7.2') });
    assert.equal(compareWithEarlier(old, [recent]).sharedMetricCount, 0);
    assert.equal(byName(compareWithEarlier(recent, [old]))['Uric Acid'].change, 'worse');
});

test('same unit only; a possibly misread value takes no part; under 5% is "same"', () => {
    const mmol = rep('2026-01-01', { Glucose: m(7.5, '3.9-5.5', 'mmol/L') });
    const mgdl = rep('2026-06-01', { Glucose: m(140, '70-100') });
    assert.equal(compareWithEarlier(mgdl, [mmol]).sharedMetricCount, 0);

    const prev = rep('2026-01-01', { HbA1c: m(71, '4-5.6', '%') }, { valueChecks: [{ key: 'HbA1c', status: 'suspect' }] });
    assert.equal(compareWithEarlier(rep('2026-06-01', { HbA1c: m(7.0, '4-5.6', '%') }), [prev]).sharedMetricCount, 0);

    const a = rep('2026-01-01', { Creatinine: m(1.50, '0.7-1.3') });
    const b = rep('2026-06-01', { Creatinine: m(1.52, '0.7-1.3') });
    assert.equal(byName(compareWithEarlier(b, [a])).Creatinine.change, 'same');
});

test('normal -> out of range is worse; both normal is same; no printed range uses the status side', () => {
    const r1 = byName(compareWithEarlier(rep('2026-06-01', { Hemoglobin: m(11, '13-17', 'g/dL') }), [rep('2026-01-01', { Hemoglobin: m(14, '13-17', 'g/dL') })]));
    assert.equal(r1.Hemoglobin.change, 'worse');
    const r2 = byName(compareWithEarlier(rep('2026-06-01', { Hemoglobin: m(15, '13-17', 'g/dL') }), [rep('2026-01-01', { Hemoglobin: m(14, '13-17', 'g/dL') })]));
    assert.equal(r2.Hemoglobin.change, 'same');
    const r3 = byName(compareWithEarlier(rep('2026-06-01', { 'Vitamin D': m(25, '', 'ng/mL', 'low') }), [rep('2026-01-01', { 'Vitamin D': m(12, '', 'ng/mL', 'low') })]));
    assert.equal(r3['Vitamin D'].change, 'better');
});
