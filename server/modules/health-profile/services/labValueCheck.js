// Catch report values the AI may have misread (4 Dec): "7.1" read as "71".
// Pure and synchronous, no AI call. A suspect value is kept on the report but
// never used (labFindings, warnings, comparison, condition questions) until
// the user confirms or corrects it.
//
//   checkValues(metrics, { extractedText, previous }) -> [{ key, name, value, unit, reasons: [...] }]
//     metrics:       the report's normalised aiAnalysis.metrics
//     extractedText: the PDF's own text layer ('' for scans / photos)
//     previous:      Map(canonical key -> { value, unit }) from the user's earlier OWN reports
//
// Reasons (any one marks the value suspect):
//   impossible            outside what a living person can have (very wide bounds, unit-aware)
//   far_outside_range     more than 8x beyond the range printed on the report    } only tests the body keeps in a
//   jump_from_previous    8x up or down from the user's last value in the same unit } narrow band (TIGHT); TSH, CK,
//                         liver enzymes, creatinine can truly move 10x+ in disease, so only 'impossible' applies to them
//   not_in_report_text    the PDF text names the test but no number near it equals the value

const { canonicalMetricName } = require('../../../utils/metricNormalizer');
const { rangeOf } = require('./labFindings');

const FACTOR = 8;

// Tests a living body keeps in a narrow band: a value 8x off is a misread, not disease.
const TIGHT = /^hba1c$|glycated|^h(a)?emoglobin$|^sodium$|potassium|^calcium$|cholesterol|^ldl|^hdl|uric acid/i;

// Deliberately wide: only values no living person has. unit: regex the
// report's unit must match for the bounds to apply (else skipped, never guessed).
const PLAUSIBLE = [
    { re: /^hba1c$|glycated/i, unit: /%|^$/, min: 3, max: 20 },
    { re: /blood sugar|glucose/i, unit: /mg\/?dl|^$/i, min: 15, max: 1500 },
    { re: /blood sugar|glucose/i, unit: /mmol/i, min: 1, max: 85 },
    { re: /^hemoglobin$|^haemoglobin$/i, unit: /g\/?dl|^$/i, min: 2, max: 25 },
    { re: /^tsh$/i, unit: /.*/, min: 0, max: 200 },
    { re: /^(ldl|total) cholesterol$|^ldl/i, unit: /mg\/?dl|^$/i, min: 5, max: 1000 },
    { re: /^hdl/i, unit: /mg\/?dl|^$/i, min: 3, max: 250 },
    { re: /triglycer/i, unit: /mg\/?dl|^$/i, min: 5, max: 10000 },
    { re: /^creatinine$/i, unit: /mg\/?dl|^$/i, min: 0.05, max: 30 },
    { re: /uric acid/i, unit: /mg\/?dl|^$/i, min: 0.2, max: 25 },
    { re: /potassium/i, unit: /mmol|meq|^$/i, min: 1, max: 10 },
    { re: /^sodium$/i, unit: /mmol|meq|^$/i, min: 90, max: 200 },
    { re: /^calcium$/i, unit: /mg\/?dl|^$/i, min: 2, max: 20 },
    { re: /sgpt|sgot|\(alt\)|\(ast\)/i, unit: /u\/?l|iu|^$/i, min: 0, max: 20000 },
    { re: /vitamin d/i, unit: /ng\/?ml|^$/i, min: 1, max: 300 },
    { re: /b12/i, unit: /pg\/?ml|^$/i, min: 20, max: 10000 },
    { re: /^cpk$|creatine kinase/i, unit: /u\/?l|iu|^$/i, min: 1, max: 500000 },
];

const numberOf = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const m = String(v ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
};
const unitKey = (u) => String(u || '').toLowerCase().replace(/\s+/g, '').replace(/µ/g, 'u');
const ratio = (a, b) => (a > 0 && b > 0 ? Math.max(a / b, b / a) : 0);

// Numbers printed within ~160 characters after the test name in the PDF text.
// null = the name is not found (scan, different spelling): no verdict.
function numbersNear(text, names) {
    const hay = String(text || '');
    if (!hay) return null;
    const lower = hay.toLowerCase();
    for (const n of names) {
        const needle = String(n || '').toLowerCase().trim();
        if (needle.length < 3) continue;
        let at = lower.indexOf(needle);
        if (at < 0) continue;
        const found = [];
        while (at >= 0) {
            const window = hay.slice(at + needle.length, at + needle.length + 160).replace(/,/g, '');
            for (const m of window.matchAll(/-?\d+(?:\.\d+)?/g)) found.push(Number(m[0]));
            at = lower.indexOf(needle, at + needle.length);
        }
        return found;
    }
    return null;
}

function checkValues(metrics = {}, { extractedText = '', previous = new Map() } = {}) {
    const out = [];
    for (const [name, metric] of Object.entries(metrics || {})) {
        const value = numberOf(metric?.value ?? metric?.result);
        if (value === null) continue;
        const key = canonicalMetricName(name);
        const unit = metric?.unit || '';
        const reasons = [];

        const bound = PLAUSIBLE.find((p) => p.re.test(key) && p.unit.test(unitKey(unit)));
        if (bound && (value < bound.min || value > bound.max)) reasons.push('impossible');

        const range = rangeOf(metric?.normalRange);
        const tight = TIGHT.test(key);
        if (tight && range && ((range.hi > 0 && value > range.hi * FACTOR) || (range.lo > 0 && value < range.lo / FACTOR))) reasons.push('far_outside_range');

        const prev = previous.get(key);
        if (tight && prev && unitKey(prev.unit) === unitKey(unit) && ratio(value, prev.value) >= FACTOR) reasons.push('jump_from_previous');

        const near = numbersNear(extractedText, [name, key]);
        if (near && near.length && !near.some((n) => Math.abs(n - value) < 1e-9)) reasons.push('not_in_report_text');

        if (reasons.length) out.push({ key, name, value, unit, reasons });
    }
    return out;
}

module.exports = { checkValues, numbersNear, PLAUSIBLE, FACTOR, TIGHT };
