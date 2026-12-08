// Chat -> app logs for workouts and readings (7 Dec): "aaj 30 min run kiya",
// "BP 140/90 aaya", "sugar 130 khali pet", "weight 78".
//
// Same rules as water / sleep (activityLogTools): the classifier extracts
// `healthLogs`; `prepare` turns them into exact entries or questions; the coach
// shows the entries ("Log: Running 30 min? yes / no") and saves only on "yes",
// through the code the app's screens use (exerciseController.logExerciseInternal,
// vitalLogService.saveVitalReading). Nothing is guessed:
//   required and missing -> ask (one question)     workout: which activity, how long
//   impossible number    -> ask again              BP: both numbers
//   optional and missing -> default, shown on card sugar: value + fasting / after a meal
//                                                  HbA1c / weight: the value
// Sugar context is never defaulted: vitalFindings averages fasting readings
// only, so an after-meal 180 saved as fasting would make a false "high".
// A workout is checked against the HealthProfile (BP, injury, medicines) with
// the same pure rules as the exercise screen; the warning goes on the card.

const { checkVitalReading } = require('../../../utils/vitalReading');

const HEALTH_KINDS = ['exercise', 'bp', 'sugar', 'hba1c', 'weight'];
const VERY_HIGH_BP = { sys: 180, dia: 120 };

function activityLabel(id) {
    const { ACTIVITY_LABEL } = require('../../../config/activityCatalog');
    return ACTIVITY_LABEL[id] || id;
}

// One log from the classifier -> { entry } | { need: { kind, ask } }.
function toEntry(log) {
    if (log.kind === 'exercise') {
        const { isValidActivityId } = require('../../../config/activityCatalog');
        if (log.activity === 'unknown' || !isValidActivityId(log.activity)) return { need: { kind: 'exercise', ask: 'activity' } };
        if (!(log.minutes > 0)) return { need: { kind: 'exercise', ask: 'minutes', activity: log.activity } };
        if (log.minutes > 600) return { need: { kind: 'exercise', ask: 'minutes_wrong', activity: log.activity } };
        const intensity = log.intensity === 'unknown' ? 'medium' : log.intensity;
        return {
            entry: {
                kind: 'exercise', activityType: log.activity, duration: Math.round(log.minutes), intensity,
                intensityGuessed: log.intensity === 'unknown',
                label: `${activityLabel(log.activity)} ${Math.round(log.minutes)} min (${intensity}${log.intensity === 'unknown' ? ', change if needed' : ''})`,
            },
        };
    }
    if (log.kind === 'bp') {
        if (!(log.systolic > 0) || !(log.diastolic > 0)) return { need: { kind: 'bp', ask: 'both' } };
        const check = checkVitalReading('blood_pressure', { systolic: log.systolic, diastolic: log.diastolic });
        if (!check.ok) return { need: { kind: 'bp', ask: 'wrong', message: check.message } };
        const { systolic, diastolic } = check.reading;
        return { entry: { kind: 'bp', type: 'blood_pressure', value: systolic, unit: 'mmHg', systolic, diastolic, label: `BP ${systolic}/${diastolic} mmHg` } };
    }
    if (log.kind === 'sugar') {
        if (!(log.value > 0)) return { need: { kind: 'sugar', ask: 'value' } };
        const unit = log.unit === 'mmol/l' ? 'mmol/L' : 'mg/dL';
        const check = checkVitalReading('blood_sugar', { value: log.value, unit });
        if (!check.ok) return { need: { kind: 'sugar', ask: 'wrong', message: check.message } };
        if (log.sugarContext === 'unknown') return { need: { kind: 'sugar', ask: 'context', value: log.value, unit } };
        const ctx = { fasting: 'fasting', after_meal: 'after a meal', random: 'random' }[log.sugarContext];
        return { entry: { kind: 'sugar', type: 'blood_sugar', value: check.reading.value, unit: check.reading.unit, readingContext: log.sugarContext, label: `Sugar ${check.reading.value} ${check.reading.unit} (${ctx})` } };
    }
    if (log.kind === 'hba1c') {
        if (!(log.value > 0)) return { need: { kind: 'hba1c', ask: 'value' } };
        const check = checkVitalReading('hba1c', { value: log.value, unit: '%' });
        if (!check.ok) return { need: { kind: 'hba1c', ask: 'wrong', message: check.message } };
        return { entry: { kind: 'hba1c', type: 'hba1c', value: check.reading.value, unit: '%', label: `HbA1c ${check.reading.value}%` } };
    }
    if (log.kind === 'weight') {
        if (!(log.value > 0)) return { need: { kind: 'weight', ask: 'value' } };
        const check = checkVitalReading('weight', { value: log.value, unit: log.unit === 'lb' ? 'lb' : 'kg' });
        if (!check.ok) return { need: { kind: 'weight', ask: 'wrong', message: check.message } };
        return { entry: { kind: 'weight', type: 'weight', value: check.reading.value, unit: 'kg', label: `Weight ${check.reading.value} kg` } };
    }
    return {};
}

function createHealthLogTools({
    // The same pure HealthProfile rules as POST /api/exercise/check.
    checkWorkoutHealth = async (userId, entry) => {
        const { loadProfile } = require('../../health-profile/services/profileReadService');
        const { checkExercise, exerciseFacts } = require('../../health-profile/services/activityGuard/exerciseRules');
        const hp = await loadProfile(userId);
        if (!hp) return [];
        return checkExercise({ activityType: entry.activityType, duration: entry.duration, intensity: entry.intensity }, exerciseFacts(hp));
    },
    saveWorkout = (userId, entry, now) => require('../../../controllers/exerciseController')
        .logExerciseInternal({ _id: userId }, { activityType: entry.activityType, duration: entry.duration, intensity: entry.intensity, timestamp: now, notes: 'Logged via AI coach' }, { guard: false }),
    saveReading = (userId, entry, now) => require('../../../services/vitalLogService')
        .saveVitalReading(userId, { type: entry.type, value: entry.value, unit: entry.unit, systolic: entry.systolic, diastolic: entry.diastolic, readingContext: entry.readingContext, recordedAt: now, notes: 'Logged via AI coach' }),
    // "undo" (8 Dec): the same delete code as the app's screens.
    deleteWorkout = (userId, id) => require('../../../controllers/exerciseController').deleteExerciseLogInternal(userId, id),
    deleteReading = (userId, id) => require('../../../services/vitalLogService').deleteVitalReading(userId, id),
    logger = console,
} = {}) {
    // -> { entries: [...], needs: [{ kind, ask, ... }] }
    async function prepare(userId, logs = []) {
        const entries = [];
        const needs = [];
        for (const log of logs) {
            const { entry, need } = toEntry(log);
            if (need) needs.push(need);
            if (!entry) continue;
            entry.warnings = [];
            if (entry.kind === 'exercise') {
                try {
                    const alerts = await checkWorkoutHealth(userId, entry);
                    entry.warnings = (alerts || []).slice(0, 2).map((a) => ({ code: a.code, level: a.level, english: a.text?.english || a.message || '' })).filter((w) => w.english);
                } catch (err) {
                    logger.warn(`[AICoach] workout health check failed: ${err.message}`);
                }
            }
            if (entry.kind === 'bp' && (entry.systolic >= VERY_HIGH_BP.sys || entry.diastolic >= VERY_HIGH_BP.dia)) {
                entry.warnings.push({ code: 'bp_reading_very_high', level: 'important', english: `${entry.systolic}/${entry.diastolic} is a very high reading. Sit quietly for 5 minutes and measure again; if it stays this high, or with chest pain, a bad headache, blurred vision or weakness, get medical help right away.` });
            }
            entries.push(entry);
        }
        return { entries, needs };
    }

    async function save(userId, entries = [], { now = new Date() } = {}) {
        const results = [];
        for (const e of entries) {
            try {
                const out = e.kind === 'exercise' ? await saveWorkout(userId, e, now) : await saveReading(userId, e, now);
                const id = out?.exerciseLog?._id || out?.metric?._id || null;
                results.push({ kind: e.kind, label: e.label, ok: Boolean(out?.ok), detail: out?.ok ? null : out?.message || null, id: id ? String(id) : null });
            } catch (err) {
                logger.error(`[AICoach] ${e.kind} log not saved: ${err.message}`);
                results.push({ kind: e.kind, label: e.label, ok: false, detail: null });
            }
        }
        return results;
    }

    // Undo saved logs: -> [{ kind, label, ok }]. Weight is not undone here
    // (it moved the profile weight); the reply sends them to the weight screen.
    async function undo(userId, items = []) {
        const out = [];
        for (const it of items) {
            if (!it?.id || it.kind === 'weight') { out.push({ kind: it?.kind, label: it?.label, ok: false }); continue; }
            try {
                const gone = it.kind === 'exercise' ? await deleteWorkout(userId, it.id) : await deleteReading(userId, it.id);
                out.push({ kind: it.kind, label: it.label, ok: Boolean(gone) });
            } catch (err) {
                logger.error(`[AICoach] undo ${it.kind} failed: ${err.message}`);
                out.push({ kind: it.kind, label: it.label, ok: false });
            }
        }
        return out;
    }

    return { prepare, save, undo };
}

// What to ask for a missing / wrong detail (English; the reply model speaks the user's language).
function needQuestion(n) {
    const act = n.activity ? activityLabel(n.activity).toLowerCase() : 'workout';
    switch (`${n.kind}:${n.ask}`) {
        case 'exercise:activity': return 'which workout they did (run, walk, gym, yoga...) and for how many minutes';
        case 'exercise:minutes': return `how many minutes the ${act} was`;
        case 'exercise:minutes_wrong': return `how many minutes the ${act} really was (that duration looks wrong)`;
        case 'bp:both': return 'both BP numbers, upper and lower (e.g. 130/85)';
        case 'sugar:value': return 'the sugar reading number';
        case 'sugar:context': return `whether the sugar ${n.value} was fasting (empty stomach) or after a meal`;
        case 'hba1c:value': return 'the HbA1c value (in %)';
        case 'weight:value': return 'their weight number (kg)';
        default: return `the ${n.kind} reading again (${n.message || 'that number looks wrong'})`;
    }
}

module.exports = { createHealthLogTools, toEntry, needQuestion, HEALTH_KINDS };
