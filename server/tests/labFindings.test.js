/**
 * HealthProfile.labFindings builder (3 Dec), user Amish.
 * Only out-of-range markers; newest by REPORT date; last 3 values in the same
 * unit; trend; range beats a wrong AI status.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLabFindings, sameFindings, rangeOf, statusOf } = require('../modules/health-profile/services/labFindings');

let n = 0;
const report = (date, metrics, createdAt = date) => ({ _id: `r${++n}`, reportDate: new Date(date), createdAt: new Date(createdAt), aiAnalysis: { metrics } });
const m = (value, status, normalRange, unit = 'mg/dL') => ({ value, status, normalRange, unit });
const find = (out, key) => out.items.find((i) => i.key.toLowerCase().includes(key));

test('LDL 140 -> 160 -> 180: high, worsening, last 3 values oldest first', () => {
    const out = buildLabFindings([
        report('2026-01-10', { 'LDL Cholesterol': m(140, 'high', '0-100') }),
        report('2026-12-01', { 'LDL Cholesterol': m(180, 'high', '0-100') }),
        report('2026-06-10', { 'LDL Cholesterol': m(160, 'high', '0-100') }),
    ]);
    const ldl = find(out, 'ldl');
    assert.equal(ldl.value, 180);
    assert.equal(ldl.status, 'high');
    assert.equal(ldl.trend, 'worsening');
    assert.deepEqual(ldl.history.map((h) => h.value), [140, 160, 180]);
});

test('TSH 6.5 -> 4.9 (still high): improving; back to normal: dropped', () => {
    const tsh = (v, d) => report(d, { TSH: m(v, v > 4.5 ? 'high' : 'normal', '0.5-4.5', 'mIU/L') });
    assert.equal(find(buildLabFindings([tsh(6.5, '2026-01-01'), tsh(4.9, '2026-06-01')]), 'tsh').trend, 'improving');
    assert.equal(find(buildLabFindings([tsh(6.5, '2026-01-01'), tsh(3.2, '2026-06-01')]), 'tsh'), undefined);
});

test('thyroid -> CBC -> thyroid: TSH survives the CBC and compares with the old TSH', () => {
    const out = buildLabFindings([
        report('2026-01-01', { TSH: m(6.5, 'high', '0.5-4.5', 'mIU/L') }),
        report('2026-03-01', { Hemoglobin: m(11, 'low', '13-17', 'g/dL') }),
    ]);
    assert.equal(find(out, 'tsh').value, 6.5);
    assert.equal(find(out, 'hemoglobin').status, 'low');
    const later = buildLabFindings([
        report('2026-01-01', { TSH: m(6.5, 'high', '0.5-4.5', 'mIU/L') }),
        report('2026-03-01', { Hemoglobin: m(14, 'normal', '13-17', 'g/dL') }),
        report('2026-06-01', { TSH: m(8, 'high', '0.5-4.5', 'mIU/L') }),
    ]);
    assert.deepEqual(find(later, 'tsh').history.map((h) => h.value), [6.5, 8]);
    assert.equal(find(later, 'tsh').trend, 'worsening');
    assert.equal(find(later, 'hemoglobin'), undefined);
});

test('an old report uploaded today does not replace a newer value', () => {
    const out = buildLabFindings([
        report('2026-11-01', { 'Uric Acid': m(8.5, 'high', '3.5-7.2') }, '2026-11-02'),
        report('2023-05-01', { 'Uric Acid': m(5, 'normal', '3.5-7.2') }, '2026-12-03'), // uploaded later
    ]);
    assert.equal(find(out, 'uric').value, 8.5);
});

test('different unit never mixes into the history', () => {
    const out = buildLabFindings([
        report('2026-01-01', { Glucose: m(7.5, 'high', '3.9-5.5', 'mmol/L') }),
        report('2026-06-01', { Glucose: m(140, 'high', '70-100', 'mg/dL') }),
    ]);
    const g = find(out, 'glucose');
    assert.deepEqual(g.history.map((h) => h.value), [140]);
    assert.equal(g.trend, 'new');
});

test('the printed range beats a wrong AI status; unparseable range keeps the status', () => {
    assert.equal(statusOf(m(95, 'high', '70-100'), 95), 'normal');
    assert.equal(statusOf(m(65, 'normal', '70 - 100 mg/dL'), 65), 'low');
    assert.equal(statusOf(m(210, 'high', '< 200 desirable'), 210), 'high');
    assert.equal(rangeOf('Below 140 (Normal); 140-199 (Pre-diabetic)'), null);
    assert.deepEqual(rangeOf('3.5 to 5.0'), { lo: 3.5, hi: 5 });
});

test('small move is "same"; non-numeric value ignored; empty input', () => {
    const out = buildLabFindings([
        report('2026-01-01', { Creatinine: m(1.5, 'high', '0.7-1.3'), Urine: { value: 'Positive', status: 'abnormal' } }),
        report('2026-06-01', { Creatinine: m(1.52, 'high', '0.7-1.3') }),
    ]);
    assert.equal(find(out, 'creatinine').trend, 'same');
    assert.equal(out.items.length, 1);
    assert.deepEqual(buildLabFindings([]), { items: [], latestReportDate: null });
});

test('sameFindings: unchanged -> true (no write), moved value -> false', () => {
    const a = buildLabFindings([report('2026-01-01', { LDL: m(160, 'high', '0-100') })]);
    const b = JSON.parse(JSON.stringify(a));
    assert.equal(sameFindings(a, b), true);
    b.items[0].value = 170;
    assert.equal(sameFindings(a, b), false);
});
