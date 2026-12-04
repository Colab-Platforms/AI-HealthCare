/**
 * Manual vital readings: typos refused, real abnormal values kept (4 Dec).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkVitalReading } = require('../utils/vitalReading');

test('blood pressure: 1600/90 and 80/120 refused; 200/120 (real, very high) kept', () => {
    assert.equal(checkVitalReading('blood_pressure', { systolic: 1600, diastolic: 90 }).ok, false);
    assert.equal(checkVitalReading('blood_pressure', { systolic: 80, diastolic: 120 }).ok, false);
    assert.equal(checkVitalReading('blood_pressure', { systolic: 140 }).ok, false, 'diastolic needed');
    assert.deepEqual(checkVitalReading('blood_pressure', { systolic: '200', diastolic: 120 }).reading, { value: 200, unit: 'mmHg', systolic: 200, diastolic: 120 });
});

test('sugar: unit decides the bounds; -5 and 7.1 mg/dL refused; 450 mg/dL and 7.1 mmol/L kept', () => {
    assert.equal(checkVitalReading('blood_sugar', { value: -5, unit: 'mg/dL' }).ok, false);
    assert.equal(checkVitalReading('blood_sugar', { value: 7.1, unit: 'mg/dL' }).ok, false);
    assert.deepEqual(checkVitalReading('blood_sugar', { value: 450, unit: 'mg/dl' }).reading, { value: 450, unit: 'mg/dL' });
    assert.deepEqual(checkVitalReading('blood_sugar', { value: 7.1, unit: 'mmol/L' }).reading, { value: 7.1, unit: 'mmol/L' });
    assert.equal(checkVitalReading('blood_sugar', { value: 100, unit: 'g' }).ok, false);
});

test('HbA1c 71 refused, 8.2 kept; weight in lb becomes kg; empty value refused', () => {
    assert.equal(checkVitalReading('hba1c', { value: 71, unit: '%' }).ok, false);
    assert.equal(checkVitalReading('hba1c', { value: 8.2, unit: '%' }).ok, true);
    assert.deepEqual(checkVitalReading('weight', { value: 154, unit: 'lbs' }).reading, { value: 69.85, unit: 'kg' });
    assert.equal(checkVitalReading('weight', { value: '', unit: 'kg' }).ok, false);
    assert.equal(checkVitalReading('steps', { value: 5 }).ok, false);
});
