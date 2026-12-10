/**
 * HealthProfile.vitalFindings from home readings (4 Dec), user Amish.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildVitalFindings, sameVitals, rebuildVitalFindings } = require('../modules/health-profile/services/vitalFindings');

const NOW = new Date('2026-12-04T10:00:00Z');
const ago = (days) => new Date(NOW.getTime() - days * 86400000);
const bp = (s, d, days) => ({ type: 'blood_pressure', systolic: s, diastolic: d, value: s, unit: 'mmHg', recordedAt: ago(days) });
const sugar = (v, days, unit = 'mg/dL', ctx = 'fasting') => ({ type: 'blood_sugar', value: v, unit, readingContext: ctx, recordedAt: ago(days) });

test('BP 150/95, 155/98, 148/92 in 14 days -> high (avg 151/95)', () => {
    const f = buildVitalFindings([bp(150, 95, 1), bp(155, 98, 3), bp(148, 92, 6)], NOW);
    assert.deepEqual([f.bp.status, f.bp.avgSystolic, f.bp.avgDiastolic, f.bp.readings, f.bp.highReadings], ['high', 151, 95, 3, 3]);
});

test('one or two high readings are not a finding; readings older than 14 days are not counted', () => {
    assert.equal(buildVitalFindings([bp(170, 100, 1), bp(165, 99, 2)], NOW).bp, undefined);
    assert.equal(buildVitalFindings([bp(170, 100, 1), bp(165, 99, 2), bp(160, 98, 20)], NOW).bp, undefined);
});

test('BP levels: only the diastolic past the line still counts; 182/110 avg is very high', () => {
    assert.equal(buildVitalFindings([bp(132, 92, 1), bp(134, 91, 2), bp(130, 93, 3)], NOW).bp.status, 'high');
    assert.equal(buildVitalFindings([bp(182, 110, 1), bp(185, 112, 2), bp(180, 108, 3)], NOW).bp.status, 'very_high');
    assert.equal(buildVitalFindings([bp(118, 76, 1), bp(120, 78, 2), bp(116, 74, 3)], NOW).bp.status, 'normal');
});

test('fasting sugar: only fasting readings, mmol/L converted; after-meal ignored', () => {
    const f = buildVitalFindings([sugar(7.5, 1, 'mmol/L'), sugar(130, 2), sugar(128, 4), sugar(220, 1, 'mg/dL', 'after_meal')], NOW);
    assert.deepEqual([f.fastingSugar.status, f.fastingSugar.avg, f.fastingSugar.readings], ['high', 131, 3]);
    assert.equal(buildVitalFindings([sugar(110, 1), sugar(105, 2), sugar(112, 3)], NOW).fastingSugar.status, 'prediabetes');
});

test('HbA1c: newest within 6 months, one reading is enough', () => {
    const f = buildVitalFindings([
        { type: 'hba1c', value: 7.4, recordedAt: ago(90) },
        { type: 'hba1c', value: 8.2, recordedAt: ago(5) },
    ], NOW);
    assert.deepEqual([f.hba1c.value, f.hba1c.status], [8.2, 'high']);
    assert.equal(buildVitalFindings([{ type: 'hba1c', value: 8, recordedAt: ago(300) }], NOW).hba1c, undefined);
});

test('same findings -> no write; computedAt and an empty stored object do not count as a change', () => {
    const a = buildVitalFindings([bp(150, 95, 1), bp(155, 98, 3), bp(148, 92, 6)], NOW);
    assert.equal(sameVitals({ ...a, computedAt: ago(1) }, { ...a, computedAt: NOW }), true);
    assert.equal(sameVitals({ bp: {}, fastingSugar: {} }, { windowDays: 14 }), true);
    assert.equal(sameVitals(a, { windowDays: 14 }), false);
});

test('rebuild reads the readings and hands the summary to the profile writer', async () => {
    let written = null;
    const rows = [bp(150, 95, 1), bp(155, 98, 3), bp(148, 92, 6)];
    const HealthMetric = { find: () => ({ select: () => ({ lean: () => ({ maxTimeMS: async () => rows }) }) }) };
    await rebuildVitalFindings('u1', { HealthMetric, writer: { setVitalFindings: async (id, f) => { written = [id, f]; } }, now: NOW });
    assert.equal(written[0], 'u1');
    assert.equal(written[1].bp.status, 'high');
});
