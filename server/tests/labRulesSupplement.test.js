/**
 * Supplement do / don't from the user's own lab results (3 Dec), user Amish.
 * Through the real supplementRules.checkSupplement / checkStack + supplementFacts
 * (add to routine, My Stack re-check, AI suggestions).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkSupplement, checkStack, supplementFacts } = require('../modules/health-profile/services/activityGuard/supplementRules');

const recent = new Date(Date.now() - 10 * 86400000);
const finding = (key, value, status, extra = {}) => ({ key, name: key, value, unit: '', status, reportDate: recent, trend: 'new', ...extra });
const hp = (items, rest = {}) => ({ labFindings: { items }, ...rest });
const codes = (profile, name) => checkSupplement({ name }, supplementFacts(profile)).map((a) => a.code);
const conds = (name) => ({ conditions: { state: 'has_items', items: [{ name, status: 'active' }] } });

test('creatinine high: creatine, whey warn; a kidney condition in the profile says it once (sup_kidney)', () => {
    const p = hp([finding('Creatinine', 1.8, 'high')]);
    assert.deepEqual(codes(p, 'Creatine Monohydrate'), ['sup_lab_kidney']);
    assert.deepEqual(codes(p, 'Whey Protein'), ['sup_lab_kidney']);
    assert.deepEqual(codes(p, 'Vitamin C'), []);
    assert.deepEqual(codes(hp([finding('Creatinine', 1.8, 'high')], conds('Chronic kidney disease')), 'Creatine Monohydrate'), ['sup_kidney']);
});

test('potassium high: potassium supplement warns with the value; low potassium: no warning', () => {
    const [a] = checkSupplement({ name: 'Potassium Citrate' }, supplementFacts(hp([finding('Potassium', 5.9, 'high')])));
    assert.equal(a.code, 'sup_lab_potassium');
    assert.match(a.text.hinglish, /Potassium 5\.9 \(high\)/);
    assert.deepEqual(codes(hp([finding('Potassium', 3.1, 'low')]), 'Potassium Citrate'), []);
});

test('SGPT high: giloy / green tea extract warn; worsening -> important', () => {
    assert.deepEqual(codes(hp([finding('SGPT (ALT)', 95, 'high')]), 'Giloy Ghanvati'), ['sup_lab_liver']);
    const [w] = checkSupplement({ name: 'Green Tea Extract' }, supplementFacts(hp([finding('SGPT (ALT)', 140, 'high', { trend: 'worsening' })])));
    assert.equal(w.level, 'important');
});

test('CK high + creatine; TSH out of range + biotin; uric acid + niacin; low hemoglobin + calcium', () => {
    assert.deepEqual(codes(hp([finding('CPK', 900, 'high')]), 'Creatine'), ['sup_lab_ck']);
    assert.deepEqual(codes(hp([finding('TSH', 6.5, 'high')]), 'Biotin 10000 mcg'), ['sup_lab_thyroid']);
    assert.deepEqual(codes(hp([finding('Uric Acid', 8.5, 'high')]), 'Niacin'), ['sup_lab_uric_acid']);
    assert.deepEqual(codes(hp([finding('Hemoglobin', 10, 'low')]), 'Calcium + D3'), ['sup_lab_hemoglobin']);
});

test('My Stack re-check carries the lab alert per supplement; no labs -> nothing new', () => {
    const facts = supplementFacts(hp([finding('Creatinine', 1.8, 'high')]));
    const out = checkStack([{ id: 's1', name: 'Creatine' }, { id: 's2', name: 'Vitamin C' }], facts);
    assert.deepEqual(out.map((a) => a.code), ['sup_lab_kidney@s1']);
    assert.deepEqual(codes({}, 'Creatine'), []);
});
