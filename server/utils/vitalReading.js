// Checks one manual vital reading before it is saved (4 Dec). Pure.
// Bounds are "can a living person show this on a home device", not normal
// ranges: a real but very abnormal value (sugar 450, BP 200/120) is accepted;
// a typo (BP 1600/90, sugar -5, HbA1c 71) is refused with a 400.
//
//   checkVitalReading(type, { value, unit, systolic, diastolic })
//     -> { ok: true, reading: { value, unit, systolic?, diastolic? } } | { ok: false, message }

const BOUNDS = {
    weight: { kg: [2, 500] },
    blood_sugar: { 'mg/dl': [20, 800], 'mmol/l': [1.1, 44.4] },
    hba1c: { '%': [3, 20] },
    heart_rate: { bpm: [20, 250] },
};
const BP = { systolic: [50, 300], diastolic: [30, 200] };
const UNIT_ALIASES = { kgs: 'kg', lb: 'lb', lbs: 'lb', 'mg/dl': 'mg/dl', mgdl: 'mg/dl', 'mmol/l': 'mmol/l', mmol: 'mmol/l', '%': '%', percent: '%', bpm: 'bpm', 'beats/min': 'bpm', mmhg: 'mmhg' };
const SHOW_UNIT = { kg: 'kg', 'mg/dl': 'mg/dL', 'mmol/l': 'mmol/L', '%': '%', bpm: 'bpm' };

const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const normUnit = (u) => {
    const k = String(u || '').trim().toLowerCase().replace(/\s+/g, '');
    return UNIT_ALIASES[k] || k;
};
const inRange = (v, [lo, hi]) => Number.isFinite(v) && v >= lo && v <= hi;

function checkVitalReading(type, input = {}) {
    if (type === 'blood_pressure') {
        const systolic = num(input.systolic ?? input.value);
        const diastolic = num(input.diastolic);
        if (!inRange(systolic, BP.systolic) || !inRange(diastolic, BP.diastolic)) {
            return { ok: false, message: `Blood pressure looks wrong: systolic ${BP.systolic.join('-')}, diastolic ${BP.diastolic.join('-')} mmHg expected.` };
        }
        if (systolic <= diastolic) return { ok: false, message: 'Systolic (upper) must be higher than diastolic (lower).' };
        return { ok: true, reading: { value: systolic, unit: 'mmHg', systolic, diastolic } };
    }
    const bounds = BOUNDS[type];
    if (!bounds) return { ok: false, message: `Unknown reading type "${type}".` };
    let value = num(input.value);
    let unit = normUnit(input.unit || Object.keys(bounds)[0]);
    if (type === 'weight' && unit === 'lb') { value = Number((value * 0.45359237).toFixed(2)); unit = 'kg'; }
    const range = bounds[unit];
    if (!range) return { ok: false, message: `Unit for ${type} must be one of: ${Object.keys(bounds).map((u) => SHOW_UNIT[u]).join(', ')}.` };
    if (!inRange(value, range)) return { ok: false, message: `${type} ${input.value} ${SHOW_UNIT[unit]} looks wrong (expected ${range[0]}-${range[1]}).` };
    return { ok: true, reading: { value, unit: SHOW_UNIT[unit] } };
}

module.exports = { checkVitalReading, BOUNDS, BP };
