// "Your report shows high sugar. Has a doctor told you that you have diabetes?" (4 Dec)
//
// A report never changes the user's conditions on its own. When a value of
// the user's OWN new report is out of range and the profile has no matching
// condition, the report carries a question; only a "yes" adds the condition
// (through ProfileWriteService, source 'report'). We never diagnose: the
// question asks what a doctor said, and the user picks the words.
//
// Pure. suggestionsFor(hp, reportId, { declinedKeys }) -> [{ key, group, marker, value, unit, status, options, question }]
//   key          = the condition key (safetyConstraints) the answer would add
//   declinedKeys = condition keys the user said "no" to recently: not asked again

const { buildSafetyConstraints } = require('./safetyConstraints');
const { GROUPS } = require('./activityGuard/labRules');

const DECLINE_SNOOZE_DAYS = 180;

// lab group (+ side) -> the condition it may point to. Only findings a doctor
// usually names as a condition; vitamin D / B12 / CK / potassium are left to
// the do / don't notes.
const MAP = [
    { group: 'sugar', status: 'high', key: 'diabetes', options: ['Type 2 Diabetes', 'Prediabetes'],
        en: 'Has a doctor told you that you have diabetes or prediabetes?', hi: 'Kya doctor ne kaha hai ki aapko diabetes ya prediabetes hai?' },
    { group: 'cholesterol', status: 'high', key: 'cholesterol', options: ['High cholesterol'],
        en: 'Has a doctor told you that you have high cholesterol?', hi: 'Kya doctor ne kaha hai ki aapka cholesterol high hai?' },
    { group: 'triglycerides', status: 'high', key: 'cholesterol', options: ['High cholesterol'],
        en: 'Has a doctor told you that you have high cholesterol or triglycerides?', hi: 'Kya doctor ne kaha hai ki aapka cholesterol ya triglycerides high hai?' },
    { group: 'uric_acid', status: 'high', key: 'gout', options: ['High uric acid', 'Gout'],
        en: 'Has a doctor told you that you have high uric acid or gout?', hi: 'Kya doctor ne kaha hai ki aapka uric acid high hai ya gout hai?' },
    { group: 'kidney', status: null, key: 'kidney', options: ['Kidney disease'],
        en: 'Has a doctor told you that you have a kidney condition?', hi: 'Kya doctor ne kaha hai ki aapko kidney ki problem hai?' },
    { group: 'liver', status: 'high', key: 'fatty_liver', options: ['Fatty liver'],
        en: 'Has a doctor told you that you have fatty liver or another liver condition?', hi: 'Kya doctor ne kaha hai ki aapko fatty liver ya liver ki koi problem hai?' },
    { group: 'thyroid', status: 'high', key: 'thyroid', options: ['Hypothyroidism'],
        en: 'Has a doctor told you that you have an underactive thyroid (hypothyroidism)?', hi: 'Kya doctor ne kaha hai ki aapka thyroid kam kaam karta hai (hypothyroidism)?' },
    { group: 'thyroid', status: 'low', key: 'thyroid', options: ['Hyperthyroidism'],
        en: 'Has a doctor told you that you have an overactive thyroid (hyperthyroidism)?', hi: 'Kya doctor ne kaha hai ki aapka thyroid zyada kaam karta hai (hyperthyroidism)?' },
    { group: 'hemoglobin', status: 'low', key: 'anaemia', options: ['Anaemia'],
        en: 'Has a doctor told you that you have anaemia?', hi: 'Kya doctor ne kaha hai ki aapko anaemia (khoon ki kami) hai?' },
];

const groupOf = (finding) => GROUPS.find((g) => g.re.test(String(finding.key || '')) && (g.dir === 'any' || g.dir === finding.status));

function suggestionsFor(hp, reportId, { declinedKeys = [] } = {}) {
    const items = hp?.labFindings?.items || [];
    const have = new Set(buildSafetyConstraints(hp || {}).conditionKeys);
    const skip = new Set(declinedKeys);
    const out = [];
    for (const f of items) {
        if (String(f.reportId) !== String(reportId)) continue; // only what THIS report found
        const g = groupOf(f);
        if (!g) continue;
        // TSH decides the thyroid side; a T3 / T4 alone does not.
        if (g.id === 'thyroid' && !/^tsh$/i.test(String(f.key))) continue;
        const m = MAP.find((x) => x.group === g.id && (!x.status || x.status === f.status));
        if (!m || have.has(m.key) || skip.has(m.key) || out.some((o) => o.key === m.key)) continue;
        out.push({
            key: m.key, group: g.id, marker: f.name || f.key, value: f.value, unit: f.unit || '', status: f.status,
            options: m.options, question: { english: m.en, hinglish: m.hi },
        });
    }
    return out;
}

module.exports = { suggestionsFor, DECLINE_SNOOZE_DAYS, MAP };
