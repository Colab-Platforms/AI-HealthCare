/**
 * "Mera BP kaisa hai?" (8 Dec): the chat reads the logged readings instead of
 * saying "I can't see BP here" next to the profile's average.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { vitalsSpecialist } = require('../modules/ai-coach/specialists/vitals');
const { specialistsForMetrics, scopeData, UNAVAILABLE_METRICS } = require('../modules/ai-coach/orchestrator/replyMode');

const NOW = new Date('2026-12-08T09:00:00Z');
const at = (d) => new Date(NOW.getTime() - d * 86400000);

test('bp -> vitals; sugar -> lab reports AND home readings; bp is no longer "unavailable"', () => {
    assert.deepEqual(specialistsForMetrics(['bp']), ['vitals']);
    assert.deepEqual(specialistsForMetrics(['sugar']), ['medical_lab', 'vitals']);
    assert.equal(UNAVAILABLE_METRICS.has('bp'), false);
    const s = scopeData({ classification: { replyMode: 'specific', askedMetrics: ['bp'] }, specialistResults: [{ specialist: 'vitals' }, { specialist: 'sleep' }] });
    assert.deepEqual(s.specialistResults.map((r) => r.specialist), ['vitals']);
    assert.deepEqual(s.unavailableMetrics, []);
});

test('readings come back newest first with the average; sugar keeps fasting / after a meal; nothing logged -> no_data', async () => {
    const r = await vitalsSpecialist({ now: NOW, deps: { loadReadings: async () => ({
        bp: [{ systolic: 150, diastolic: 96, recordedAt: at(1) }, { systolic: 140, diastolic: 90, recordedAt: at(3) }],
        sugar: [{ value: 130, unit: 'mg/dL', readingContext: 'fasting', recordedAt: at(1) }],
        hba1c: [{ value: 6.8, recordedAt: at(40) }],
    }) } });
    assert.equal(r.status, 'completed');
    assert.match(r.findings[0], /2026-12-07 150\/96; 2026-12-05 140\/90\. Average 145\/93 over 2 readings/);
    assert.match(r.findings[1], /130 mg\/dL \(fasting\)/);
    assert.match(r.findings[2], /HbA1c: 6.8%/);
    const none = await vitalsSpecialist({ now: NOW, deps: { loadReadings: async () => ({}) } });
    assert.equal(none.status, 'no_data');
});
