// Health facts for the diet plan and supplements, all from HealthProfile (4 Dec).
// One place so "generate", "auto plan after a report" and "supplements" read the
// same conditions, diabetes, medicines, allergies, lab results and deficiencies.
// Pure: the caller loads the profile.
//
//   dietHealthFacts(hp, legacyProfile?) -> {
//     conditions, medicines, allergies, labConditions, diabetesInfo,
//     labReports, deficiencies, snapshot
//   }
//   planHealthChanges(planSnapshot, currentSnapshot) -> [{ code, added, removed }]
//
// Before this the plan read profile.medicalConditions (never existed) and
// medicalHistory.conditions (always empty), missed onboarding conditions, and
// took deficiencies from the AI text of the last 5 reports (old, already fixed
// or misread values included).

const { labFacts, labConditionLabels } = require('./activityGuard/labRules');
const { vitalFacts, vitalConditionLabels } = require('./activityGuard/vitalRules');

const NONE = /^none( of these)?$/i;
// Low markers that mean "eat more of this" (deficiency), as in labFindings keys.
const DEFICIENCY = /vitamin d|b12|cobalamin|folate|folic|ferritin|^iron$|serum iron|^h(a)?emoglobin$|calcium|magnesium|zinc/i;

const clean = (list) => [...new Set((list || []).map((s) => String(s || '').trim()).filter((s) => s && !NONE.test(s)))];
const sortedLower = (list) => [...new Set((list || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean))].sort();

function dietHealthFacts(hp, legacyProfile = {}) {
    const p = legacyProfile || {};
    const hasHp = Boolean(hp);

    // A resolved condition no longer shapes the diet; a stopped medicine is not taken.
    const conditions = hasHp
        ? clean((hp.conditions?.items || []).filter((c) => c.status !== 'resolved').map((c) => c.name))
        : clean([...(p.healthConditions || []), ...(p.chronicConditions || [])]);
    const medicines = hasHp
        ? clean((hp.medications?.items || []).filter((m) => m.active !== false).map((m) => m.name))
        : clean(p.medicalHistory?.currentMedications || []);
    const allergies = hasHp
        ? clean((hp.allergies?.items || []).map((a) => a.allergen))
        : clean(p.allergies || []);

    const d = (hasHp ? hp.diabetes : p.diabetesProfile) || {};
    const isPrediabetic = d.type === 'Prediabetes' || conditions.some((c) => /prediabet/i.test(c));
    const isDiabetic = !isPrediabetic && (Boolean(d.type) || conditions.some((c) => /diabet/i.test(c)));
    const diabetesInfo = isDiabetic || isPrediabetic ? {
        isDiabetic,
        isPrediabetic,
        diabetesType: d.type || (isPrediabetic ? 'Prediabetes' : 'Type 2'),
        diabetesStatus: d.status || 'detected',
        hba1c: d.hba1c,
        fastingGlucose: d.fastingGlucose,
        postMealGlucose: d.postMealGlucose,
        onMedication: d.onMedication,
        medicationType: d.medicationType || [],
    } : null;

    // labFindings: own reports only, newest value per marker, out of range only,
    // misread values left out (services/labFindings.js).
    const items = hp?.labFindings?.items || [];
    // + home readings (vitalFindings, 4 Dec): "High blood pressure (home readings)"
    const vitals = vitalFacts(hp);
    const labConditions = [...labConditionLabels(labFacts(hp)), ...vitalConditionLabels(vitals)];
    const labReports = items.map((i) => ({
        parameter: i.name || i.key, value: i.value, unit: i.unit || '', status: i.status, trend: i.trend, reportId: i.reportId,
    }));
    const deficiencies = items
        .filter((i) => i.status === 'low' && DEFICIENCY.test(String(i.key || '')))
        .map((i) => ({
            nutrient: i.name || i.key,
            severity: i.trend === 'worsening' ? 'worsening' : 'low',
            labValue: `${i.value}${i.unit ? ` ${i.unit}` : ''}`,
            reportId: i.reportId,
            reportDate: i.reportDate,
        }));

    return {
        conditions,
        medicines,
        allergies,
        labConditions,
        diabetesInfo,
        labReports,
        deficiencies,
        snapshot: {
            conditions: sortedLower(conditions),
            medicines: sortedLower(medicines),
            allergies: sortedLower(allergies),
            // marker + status + value: a new report with a different value counts as new.
            labs: sortedLower(items.map((i) => `${i.key}|${i.status}|${i.value}`)),
            // finding + level only: a new reading that keeps BP "high" is not a change.
            vitals: sortedLower([...vitals].map(([g, f]) => `${g}|${f.status || 'high'}`)),
        },
    };
}

const diff = (before = [], now = []) => ({
    added: now.filter((x) => !before.includes(x)),
    removed: before.filter((x) => !now.includes(x)),
});

// Plans saved before 4 Dec have no snapshot: nothing to compare, never stale for this.
function planHealthChanges(planSnapshot, current) {
    if (!planSnapshot || !current) return [];
    const reasons = [];
    const health = ['conditions', 'allergies', 'medicines']
        .map((k) => ({ k, ...diff(planSnapshot[k], current[k]) }))
        .filter((x) => x.added.length || x.removed.length);
    if (health.length) {
        reasons.push({
            code: 'HEALTH_CHANGED',
            changes: health.map(({ k, added, removed }) => ({ field: k, added, removed })),
        });
    }
    const keyOf = (s) => s.split('|')[0];
    // Older snapshots have no `vitals`: treated as none, so only a real finding flags.
    const vit = diff(planSnapshot.vitals || [], current.vitals || []);
    if (vit.added.length || vit.removed.length) {
        reasons.push({ code: 'NEW_VITAL_READING', added: vit.added, removed: vit.removed });
    }
    const labs = diff(planSnapshot.labs, current.labs);
    if (labs.added.length || labs.removed.length) {
        reasons.push({
            code: 'NEW_LAB_RESULT',
            added: [...new Set(labs.added.map(keyOf))],
            removed: [...new Set(labs.removed.map(keyOf).filter((k) => !labs.added.some((a) => keyOf(a) === k)))],
        });
    }
    return reasons;
}

module.exports = { dietHealthFacts, planHealthChanges };
