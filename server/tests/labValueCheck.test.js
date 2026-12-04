/**
 * Misread report values (4 Dec): "7.1" read as "71" must be caught; real
 * (even very abnormal) values must not be.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkValues, numbersNear } = require('../modules/health-profile/services/labValueCheck');

const m = (value, unit, normalRange, status = 'high') => ({ value, unit, normalRange, status });
const reasonsOf = (metrics, opts) => Object.fromEntries(checkValues(metrics, opts).map((c) => [c.name, c.reasons]));

test('HbA1c 71 % (should be 7.1): impossible and far outside the printed range', () => {
    assert.deepEqual(reasonsOf({ HbA1c: m(71, '%', '4-5.6') }), { HbA1c: ['impossible', 'far_outside_range'] });
});

test('real but very abnormal values are NOT flagged', () => {
    assert.deepEqual(checkValues({
        HbA1c: m(13.5, '%', '4-5.6'),
        'Fasting Blood Sugar': m(420, 'mg/dL', '70-100'),
        TSH: m(48, 'mIU/L', '0.5-4.5'),
        CPK: m(4500, 'U/L', '30-200'),
        Hemoglobin: m(6.2, 'g/dL', '13-17', 'low'),
    }), []);
});

test('unit decides the bounds: glucose 7.1 mmol/L is fine, 7.1 mg/dL is impossible', () => {
    assert.deepEqual(checkValues({ Glucose: m(7.1, 'mmol/L', '3.9-5.5') }), []);
    assert.deepEqual(reasonsOf({ Glucose: m(7.1, 'mg/dL', '') }), { Glucose: ['impossible'] });
});

test('8x jump from the last own value in the same unit; another unit is not compared', () => {
    const previous = new Map([['HbA1c', { value: 6.8, unit: '%' }]]);
    assert.deepEqual(reasonsOf({ HbA1c: m(0.7, '%', '') }, { previous }), { HbA1c: ['impossible', 'jump_from_previous'] });
    assert.deepEqual(checkValues({ HbA1c: m(7.4, '%', '') }, { previous }), []);
    const ldl = new Map([['LDL Cholesterol', { value: 3.2, unit: 'mmol/L' }]]);
    assert.deepEqual(checkValues({ 'LDL Cholesterol': m(130, 'mg/dL', '0-100') }, { previous: ldl }), []);
});

test('PDF text: the number next to the test name must equal the value', () => {
    const text = 'HbA1c (Glycated Hemoglobin)   7.1   %   4.0 - 5.6\nTSH 2.3 mIU/L 0.5-4.5';
    assert.deepEqual(reasonsOf({ HbA1c: m(17.1, '%', '') }, { extractedText: text }), { HbA1c: ['not_in_report_text'] });
    assert.deepEqual(checkValues({ HbA1c: m(7.1, '%', '4.0 - 5.6') }, { extractedText: text }), []);
    // scan / photo (no text) or name not found: no verdict
    assert.deepEqual(checkValues({ HbA1c: m(17.1, '%', '') }, { extractedText: '' }), []);
    assert.equal(numbersNear(text, ['Vitamin D']), null);
});

test('tests that truly move 10x in disease (TSH, CK, creatinine) are never flagged for a big jump', () => {
    const previous = new Map([['TSH', { value: 2, unit: 'mIU/L' }], ['Creatinine', { value: 0.9, unit: 'mg/dL' }]]);
    assert.deepEqual(checkValues({ TSH: m(48, 'mIU/L', '0.5-4.5'), Creatinine: m(9.5, 'mg/dL', '0.7-1.3') }, { previous }), []);
});
