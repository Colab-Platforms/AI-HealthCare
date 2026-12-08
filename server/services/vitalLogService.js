// Save one manual reading (weight, BP, sugar, HbA1c, heart rate) the way the
// app's POST /api/metrics does. Shared by that route and the AI coach chat
// ("BP 140/90 aaya") so both save the same way (7 Dec).
//
//   saveVitalReading(userId, { type, value, unit, systolic, diastolic, readingContext, recordedAt, notes })
//     -> { ok: false, status: 400, code, message } | { ok: true, metric }

const HealthMetric = require('../models/HealthMetric');
const ActivityLog = require('../models/ActivityLog');
const cache = require('../utils/cache');
const { checkVitalReading } = require('../utils/vitalReading');
const { rebuildVitalFindingsSafe } = require('../modules/health-profile/services/vitalFindings');

const VITAL_TYPES = new Set(['blood_pressure', 'blood_sugar', 'hba1c']);

async function saveVitalReading(userId, input = {}) {
    const { type, value, unit, readingContext, recordedAt, notes } = input;
    if (!type || value === undefined || !unit) {
        return { ok: false, status: 400, message: 'Missing required fields: type, value, unit' };
    }
    const check = checkVitalReading(type, input);
    if (!check.ok) return { ok: false, status: 400, code: 'INVALID_READING', message: check.message };

    // Weight: the one weight writer (graph + HealthProfile weight + BMI + goal).
    if (type === 'weight') {
        const { metric } = await require('./weightLogService')
            .logWeight({ userId, weightKg: check.reading.value, date: recordedAt, notes });
        return { ok: true, metric };
    }

    const metric = await new HealthMetric({
        userId,
        type,
        value: check.reading.value,
        unit: check.reading.unit,
        systolic: check.reading.systolic,
        diastolic: check.reading.diastolic,
        readingContext,
        recordedAt: recordedAt ? new Date(recordedAt) : Date.now(),
        notes,
    }).save({ maxTimeMS: 30000 });
    if (VITAL_TYPES.has(type)) await rebuildVitalFindingsSafe(userId); // HealthProfile.vitalFindings

    if (type === 'blood_sugar') {
        await ActivityLog.create({
            user: userId,
            action: `Logged glucose reading: ${value} ${unit}`,
            category: 'glucose',
            metadata: { metricType: type, value, unit, readingContext, notes },
            timestamp: new Date(),
        }).catch((err) => console.error('Error logging activity:', err.message));
        // "Glucose spike" push for a high after-meal reading — fire-and-forget.
        require('./lifecycleNotificationService').notifyGlucoseReading(metric);
    }

    await cache.delete(`dashboard:${userId}`);
    return { ok: true, metric };
}

// Delete a BP / sugar / HbA1c reading and rebuild vitalFindings (8 Dec, the
// coach's "undo"). Weight is not deleted here: it also moved the profile
// weight, BMI and goal, so it is changed from the weight screen.
// -> the deleted reading, or null when not this user's / not one of these types.
async function deleteVitalReading(userId, id) {
    const metric = await HealthMetric.findOneAndDelete({ _id: id, userId, type: { $in: [...VITAL_TYPES] } });
    if (!metric) return null;
    await rebuildVitalFindingsSafe(userId);
    await cache.delete(`dashboard:${userId}`);
    return metric;
}

module.exports = { saveVitalReading, deleteVitalReading, VITAL_TYPES };
