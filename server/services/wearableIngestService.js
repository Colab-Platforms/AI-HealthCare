// One write path per metric family, shared by both ingestion routes
// (OS-health /os-sync bridge and the OpenWearables webhook) instead of each
// re-implementing dedup + rollup logic slightly differently. Every function:
//   1. Dedupes by sourceRecordId (application-level — time-series
//      collections don't support unique secondary indexes).
//   2. Writes the normalized record to its dedicated collection.
//   3. Updates that day's permanent rollup (min/max now carry a timestamp,
//      not just a value, so "when" survives past any raw-sample TTL).
//   4. Optionally mirrors the write onto a legacy WearableData doc so
//      existing embedded-array readers keep working during the migration
//      window — pass `wearable` to enable this; omit it once dual-write is
//      no longer needed.
//
// Callers own transaction/session and cache invalidation; these functions
// only touch data.

const DailyActivityMetric = require('../models/DailyActivityMetric');
const SleepSession = require('../models/SleepSession');
const Workout = require('../models/Workout');
const ExerciseLog = require('../models/ExerciseLog');
const { mapWorkoutTypeToCategory } = require('../utils/workoutTypeMapping');
const BodyCompositionSample = require('../models/BodyCompositionSample');
const BloodOxygenSample = require('../models/BloodOxygenSample');
const StressSample = require('../models/StressSample');
const VitalsSample = require('../models/VitalsSample');
const WearableMetricSample = require('../models/WearableMetricSample');
const WearableScoreSample = require('../models/WearableScoreSample');
const HeartRateSample = require('../models/HeartRateSample');
const HeartRateDailySummary = require('../models/HeartRateDailySummary');
const StressDailySummary = require('../models/StressDailySummary');
const VitalsDailySummary = require('../models/VitalsDailySummary');
const crypto = require('crypto');
const { getClient: getRedisClient } = require('../utils/redisClient');

// Cross-process lock for applyScores' find->delete->create sequence.
// inFlightWearableIds (wearableScoreSyncService.js) only serializes calls
// within ONE Node process; it does nothing across Render instances/workers,
// and a real two-connection race against this exact identity has been
// reproduced in staging (duplicate doc created). SET NX PX is atomic in
// Redis regardless of how many processes call it, which is what the
// in-memory Set can't give us. Falls back to running unlocked if Redis is
// down, same fail-open posture as utils/cache.js — losing the lock only
// reopens the same narrow window that already existed before this fix, it
// doesn't make anything worse.
const SCORE_LOCK_TTL_MS = 10000;
const SCORE_LOCK_RETRY_DELAY_MS = 100;
const SCORE_LOCK_MAX_WAIT_MS = 5000;
const SCORE_UNLOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

function scoreLockKey(userId, deviceType, category, timestamp) {
  return `lock:score:${userId}:${deviceType}:${category}:${new Date(timestamp).getTime()}`;
}

async function withScoreLock(key, fn) {
  const redis = getRedisClient();
  if (!redis) return fn();

  const token = crypto.randomUUID();
  const deadline = Date.now() + SCORE_LOCK_MAX_WAIT_MS;
  let acquired = false;
  while (Date.now() < deadline) {
    const result = await redis.set(key, token, 'NX', 'PX', SCORE_LOCK_TTL_MS);
    if (result === 'OK') { acquired = true; break; }
    await new Promise(r => setTimeout(r, SCORE_LOCK_RETRY_DELAY_MS));
  }
  if (!acquired) {
    throw new Error(`applyScores: could not acquire lock for ${key} within ${SCORE_LOCK_MAX_WAIT_MS}ms`);
  }

  try {
    return await fn();
  } finally {
    await redis.eval(SCORE_UNLOCK_SCRIPT, 1, key, token).catch(() => {});
  }
}

function dateOnlyUTC(value) {
  const d = new Date(value);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

// Generic "roll one numeric reading into today's running avg/min/max" —
// same incremental-average math WearableData.heartRateDailySummary already
// used, now shared and now tracking when min/max occurred.
async function upsertNumericDailySummary(Model, key, value, timestamp, avgField, session) {
  const numValue = Number(value);
  if (!Number.isFinite(numValue)) return;

  const doc = await Model.findOne(key).session(session || null);
  if (!doc) {
    await Model.create([{
      ...key,
      [avgField]: numValue,
      min: { value: numValue, timestamp },
      max: { value: numValue, timestamp },
      readingCount: 1
    }], { session });
    return;
  }

  const newCount = (doc.readingCount || 0) + 1;
  doc[avgField] = Math.round((((doc[avgField] || 0) * (doc.readingCount || 0)) + numValue) / newCount);
  if (doc.min?.value == null || numValue < doc.min.value) doc.min = { value: numValue, timestamp };
  if (doc.max?.value == null || numValue > doc.max.value) doc.max = { value: numValue, timestamp };
  doc.readingCount = newCount;
  await doc.save({ session });
}

// --- Heart rate ------------------------------------------------------------

async function applyHeartRateSamples(userId, deviceType, source, readings, { session, wearable } = {}) {
  for (const reading of readings) {
    // Don't default an unlabeled reading to 'resting' — that's what caused
    // the restingBpm contamination bug (see classifyHeartRateContext in
    // wearableController.js). Callers that know a reading is genuinely at
    // rest must say so explicitly via reading.type.
    const type = reading.type || 'unspecified';
    const filter = { user: userId, deviceType };
    if (reading.sourceRecordId) filter.sourceRecordId = reading.sourceRecordId;
    const exists = reading.sourceRecordId ? await HeartRateSample.exists(filter).session(session || null) : null;
    if (exists) continue;

    await HeartRateSample.create([{
      user: userId,
      deviceType,
      timestamp: reading.timestamp,
      bpm: Number(reading.bpm),
      type,
      source,
      sourceRecordId: reading.sourceRecordId
    }], { session });

    const date = dateOnlyUTC(reading.timestamp);
    await upsertNumericDailySummary(
      HeartRateDailySummary,
      { user: userId, deviceType, date },
      reading.bpm,
      reading.timestamp,
      'avgBpm',
      session
    );
    if (type === 'resting') {
      const summary = await HeartRateDailySummary.findOne({ user: userId, deviceType, date }).session(session || null);
      if (summary && (summary.restingBpm?.value == null || Number(reading.bpm) < summary.restingBpm.value)) {
        summary.restingBpm = { value: Number(reading.bpm), timestamp: reading.timestamp };
        await summary.save({ session });
      }
    }

    if (wearable) {
      wearable.heartRate.push({ timestamp: reading.timestamp, bpm: Number(reading.bpm), type, source, sourceRecordId: reading.sourceRecordId });
      wearable.markModified('heartRate');
    }
  }
}

// --- Sleep -------------------------------------------------------------

// One wake-up day can hold several sleeps (a nap, two sleeps on a rotating
// shift). Before 2 Dec each one was $set over the last, so a 1 h nap replaced
// a 7 h night and the day showed 1 h. Now (pure, tested):
//   - each sleep is kept in `records`, keyed by the provider's record id
//     (a re-sent record replaces itself: no double count)
//   - the day's minutes (total / deep / light / REM / awake) are the SUM
//   - score, bed time, wake time and sourceRecordId come from the longest sleep
const SLEEP_SUM_FIELDS = ['totalSleepMinutes', 'deepSleepMinutes', 'lightSleepMinutes', 'remSleepMinutes', 'awakeMinutes'];
const SLEEP_RECORD_FIELDS = [...SLEEP_SUM_FIELDS, 'sleepScore', 'bedTime', 'wakeTime'];

function toSleepRecord(entry) {
  const r = { sourceRecordId: String(entry.sourceRecordId) };
  for (const k of SLEEP_RECORD_FIELDS) if (entry[k] !== undefined && entry[k] !== null) r[k] = entry[k];
  return r;
}

// existing: the stored day (lean) or null; entry: one incoming sleep with a sourceRecordId.
function mergeSleepDay(existing, entry) {
  let records = Array.isArray(existing?.records) ? existing.records.map((r) => ({ ...r })) : [];
  // A day written before records existed: keep its sleep as a record so it is not lost.
  if (!records.length && existing && existing.totalSleepMinutes != null) {
    records.push(toSleepRecord({ ...existing, sourceRecordId: existing.sourceRecordId || 'legacy' }));
  }
  const incoming = toSleepRecord(entry);
  const at = records.findIndex((r) => r.sourceRecordId === incoming.sourceRecordId);
  if (at >= 0) records[at] = incoming;
  else records.push(incoming);
  records = records.sort((a, b) => new Date(a.bedTime || 0) - new Date(b.bedTime || 0));

  const main = records.reduce((best, r) => ((r.totalSleepMinutes || 0) > (best.totalSleepMinutes || 0) ? r : best), records[0]);
  const values = { records, sessionCount: records.length };
  for (const k of SLEEP_SUM_FIELDS) {
    const known = records.map((r) => r[k]).filter((v) => typeof v === 'number' && Number.isFinite(v));
    values[k] = known.length ? known.reduce((s, v) => s + v, 0) : null;
  }
  values.sleepScore = main.sleepScore ?? null;
  values.bedTime = main.bedTime ?? null;
  values.wakeTime = main.wakeTime ?? null;
  values.sourceRecordId = main.sourceRecordId;
  return values;
}

// Read, merge, write only if nobody changed the day in between (webhook and
// the REST sync can deliver the same day at once); retried, so no sleep is lost.
async function upsertSleepRecord(userId, deviceType, date, source, entry, session) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await SleepSession.findOne({ user: userId, deviceType, date }).session(session || null).lean();
    const values = { ...mergeSleepDay(existing, entry), source };
    if (!existing) {
      try {
        await SleepSession.create([{ user: userId, deviceType, date, ...values }], { session });
        return;
      } catch (err) {
        if (err && err.code === 11000) continue; // created by the other writer just now: merge into it
        throw err;
      }
    }
    const res = await SleepSession.updateOne(
      { _id: existing._id, updatedAt: existing.updatedAt },
      { $set: values },
      { session }
    );
    if (res.matchedCount === 1) return;
  }
  throw new Error('sleep day kept changing while merging; try again');
}

async function applySleepSessions(userId, deviceType, source, sessions, { session, wearable } = {}) {
  for (const entry of sessions) {
    const date = dateOnlyUTC(entry.date);
    if (entry.sourceRecordId) {
      await upsertSleepRecord(userId, deviceType, date, source, entry, session);
    } else {
      // A whole-day total with no record id (OS-health bridge): the day IS this value.
      const values = {
        totalSleepMinutes: entry.totalSleepMinutes,
        deepSleepMinutes: entry.deepSleepMinutes,
        lightSleepMinutes: entry.lightSleepMinutes,
        remSleepMinutes: entry.remSleepMinutes,
        awakeMinutes: entry.awakeMinutes,
        sleepScore: entry.sleepScore,
        bedTime: entry.bedTime,
        wakeTime: entry.wakeTime,
        source,
        sourceRecordId: entry.sourceRecordId
      };
      await SleepSession.findOneAndUpdate(
        { user: userId, deviceType, date },
        { $set: values, $unset: { records: '', sessionCount: '' } },
        { upsert: true, new: true, session }
      );
    }

    if (wearable && !wearable.sleepData.some(s => entry.sourceRecordId && s.sourceRecordId === entry.sourceRecordId)) {
      wearable.sleepData.push({ ...entry, date, source });
      wearable.markModified('sleepData');
    }
  }
}

// --- Daily activity (steps/calories/etc.) -------------------------------

async function applyDailyActivity(userId, deviceType, source, records, { session, wearable, additive = false } = {}) {
  for (const record of records) {
    const date = dateOnlyUTC(record.date);
    const fields = ['steps', 'caloriesBurned', 'activeMinutes', 'distance', 'floorsClimbed'];
    const update = {};
    for (const field of fields) {
      if (record[field] === undefined) continue;
      update[field] = additive ? undefined : Number(record[field]);
    }

    if (additive) {
      const existing = await DailyActivityMetric.findOne({ user: userId, deviceType, date }).session(session || null);
      for (const field of fields) {
        if (record[field] === undefined) continue;
        update[field] = (existing?.[field] || 0) + Number(record[field]);
      }
    }

    await DailyActivityMetric.findOneAndUpdate(
      { user: userId, deviceType, date },
      { $set: { ...update, source, sourceRecordId: record.sourceRecordId } },
      { upsert: true, new: true, session }
    );

    if (wearable) {
      const sameDay = wearable.dailyMetrics.find(m => dateOnlyUTC(m.date).getTime() === date.getTime());
      if (sameDay) Object.assign(sameDay, update);
      else wearable.dailyMetrics.push({ date, source, sourceRecordId: record.sourceRecordId, ...update });
      wearable.markModified('dailyMetrics');
    }
  }
}

// --- Body composition ------------------------------------------------------

async function applyBodyComposition(userId, deviceType, source, samples, { session, wearable } = {}) {
  for (const sample of samples) {
    if (sample.sourceRecordId) {
      const exists = await BodyCompositionSample.exists({ user: userId, deviceType, sourceRecordId: sample.sourceRecordId }).session(session || null);
      if (exists) continue;
    }
    await BodyCompositionSample.create([{
      user: userId,
      deviceType,
      timestamp: sample.timestamp,
      weightKg: sample.weightKg,
      bodyFatPercentage: sample.bodyFatPercentage,
      bmi: sample.bmi,
      leanBodyMassKg: sample.leanBodyMassKg,
      source,
      sourceRecordId: sample.sourceRecordId
    }], { session });

    if (wearable && !wearable.bodyComposition.some(b => sample.sourceRecordId && b.sourceRecordId === sample.sourceRecordId)) {
      wearable.bodyComposition.push({ ...sample, source });
      wearable.markModified('bodyComposition');
    }

    // User.profile.weight (the calorie/MET-calc, nutrition-goal, and dashboard
    // "current weight") used to only ever get set by the manual weigh-in log —
    // a device-only user's weight here silently stayed whatever they typed in
    // at signup forever, since nothing wrote the device's readings back to it.
    // Only touch it when this sample is actually the most recent weight
    // reading on file (manual or device), so an out-of-order/backfilled sync
    // can't overwrite a more current value with an old one.
    if (sample.weightKg != null) {
      await syncProfileWeightIfLatest(userId, sample.weightKg, sample.timestamp, session);
    }
  }
}

async function syncProfileWeightIfLatest(userId, weightKg, timestamp, session) {
  const HealthMetric = require('../models/HealthMetric');
  const [newerDeviceReading, newerManualReading] = await Promise.all([
    BodyCompositionSample.exists({ user: userId, weightKg: { $ne: null }, timestamp: { $gt: timestamp } }).session(session || null),
    HealthMetric.exists({ userId, type: 'weight', recordedAt: { $gt: timestamp } }).session(session || null),
  ]);
  if (newerDeviceReading || newerManualReading) return;
  // Through HealthProfile (mirrored to User.profile.weight), inside the same
  // session. A reading outside the valid range is skipped, never fails the
  // sync. With a session, the caller clears profile caches after its commit.
  await require('../modules/health-profile/services/profileSync')
    .setDeviceWeight(userId, weightKg, { session: session || undefined });
}

// --- Workouts ------------------------------------------------------------

async function applyWorkouts(userId, deviceType, provider, workouts, { session, wearable } = {}) {
  for (const w of workouts) {
    await Workout.findOneAndUpdate(
      { user: userId, deviceType, workoutId: w.workoutId },
      { $set: { ...w, provider } },
      { upsert: true, new: true, session }
    );

    if (wearable) {
      wearable.workouts.push({ ...w, provider });
      wearable.markModified('workouts');
    }
  }
}

// Structured workout sessions (Apple Watch Workout app via HealthKit,
// Android Health Connect's ExerciseSessionRecord) from the /os-sync bridge —
// a separate path from applyWorkouts() above, which only ever receives
// Open Wearables' webhook data (third-party devices like WHOOP/Garmin).
// Before this existed, /os-sync had no `workouts` field at all: a device
// workout like a logged "Core Training" session had no way to reach the
// server, and even Open Wearables' Workout collection was never read by
// the Activity Score. ExerciseLog already had source:'wearable_sync' and
// every field a workout needs (duration, category, heart rate, distance,
// elevation) sitting unused for exactly this — so a synced workout writes
// there directly instead of into a second collection nothing else reads,
// and the existing cardio-minutes / rolling-7-day-strength-count logic in
// dailyHealthScoreService.js picks it up with no further wiring.
async function applyExerciseWorkouts(userId, deviceType, source, workouts, { session } = {}) {
  let saved = 0;
  for (const w of workouts) {
    if (w.sourceRecordId) {
      const exists = await ExerciseLog.exists({ userId, sourceRecordId: w.sourceRecordId }).session(session || null);
      if (exists) continue;
    }

    const durationMinutes = Math.round((Number(w.durationSeconds) || 0) / 60);
    if (durationMinutes <= 0) continue; // a 0-duration/malformed record isn't a real session

    await ExerciseLog.create([{
      userId,
      activityType: w.type || 'other',
      category: mapWorkoutTypeToCategory(w.type),
      duration: durationMinutes,
      distance: w.distanceMeters != null ? w.distanceMeters / 1000 : undefined,
      avgHeartRate: w.avgHeartRateBpm,
      maxHeartRate: w.maxHeartRateBpm,
      elevationGain: w.elevationGainMeters,
      caloriesBurned: Math.round(Number(w.caloriesKcal) || 0),
      startTime: w.startTime,
      endTime: w.endTime,
      // Mirrors the real session time, not the sync time — a workout synced
      // hours later must still score against the day it actually happened.
      timestamp: w.startTime || new Date(),
      source: 'wearable_sync',
      sourceRecordId: w.sourceRecordId,
    }], { session });
    saved += 1;
  }
  return saved;
}

// --- Blood oxygen ----------------------------------------------------------

// No session param — BloodOxygenSample is a Mongo time-series collection,
// and time-series inserts cannot join a multi-document transaction (this bit
// us in practice: MongoDB rejects it outright). Callers must not run this
// inside session.withTransaction()'s callback either — that callback can be
// retried by the driver on transient errors, and a non-transactional write
// re-run on retry risks a duplicate insert (the sourceRecordId check below
// is best-effort, not atomic with the insert).
async function applyBloodOxygenSamples(userId, deviceType, source, samples, { wearable } = {}) {
  for (const sample of samples) {
    if (sample.sourceRecordId) {
      const exists = await BloodOxygenSample.exists({ user: userId, 'meta.deviceType': deviceType, sourceRecordId: sample.sourceRecordId });
      if (exists) continue;
    }
    await BloodOxygenSample.create({
      user: userId,
      meta: { deviceType, source },
      timestamp: sample.timestamp,
      percentage: Number(sample.percentage),
      sourceRecordId: sample.sourceRecordId
    });

    if (wearable && !wearable.bloodOxygen.some(o => sample.sourceRecordId && o.sourceRecordId === sample.sourceRecordId)) {
      wearable.bloodOxygen.push({ timestamp: sample.timestamp, percentage: Number(sample.percentage), source, sourceRecordId: sample.sourceRecordId });
      wearable.markModified('bloodOxygen');
    }
  }
}

// --- Stress (greenfield — no legacy mirror) ---------------------------------

async function applyStressSamples(userId, deviceType, source, samples) {
  for (const sample of samples) {
    if (sample.sourceRecordId) {
      const exists = await StressSample.exists({ user: userId, 'meta.deviceType': deviceType, sourceRecordId: sample.sourceRecordId });
      if (exists) continue;
    }
    await StressSample.create({
      user: userId,
      meta: { deviceType, source },
      timestamp: sample.timestamp,
      level: sample.level,
      category: sample.category,
      hrv: sample.hrv,
      sourceRecordId: sample.sourceRecordId
    });

    const date = dateOnlyUTC(sample.timestamp);
    await upsertNumericDailySummary(
      StressDailySummary,
      { user: userId, deviceType, date },
      sample.level,
      sample.timestamp,
      'avgLevel'
    );
    if (sample.category === 'high') {
      await StressDailySummary.updateOne({ user: userId, deviceType, date }, { $inc: { highStressMinutes: 1 } });
    }
    // HRV rides on the same sample but is a running average of its own field
    // (avgHrvMs/hrvReadingCount) — not routed through upsertNumericDailySummary,
    // which would clobber avgLevel's min/max with HRV's.
    const hrvValue = Number(sample.hrv);
    if (Number.isFinite(hrvValue)) {
      // upsert: true — an HRV-only sample (no sample.level) never reaches the
      // upsertNumericDailySummary call above, which bails out on a non-finite
      // level and never creates the doc. Relying on that doc already existing
      // here silently dropped every level-less HRV reading (see os-sync HRV bug).
      const doc = await StressDailySummary.findOneAndUpdate(
        { user: userId, deviceType, date },
        { $setOnInsert: { avgHrvMs: 0, hrvReadingCount: 0 } },
        { upsert: true, new: true }
      );
      const newCount = (doc.hrvReadingCount || 0) + 1;
      doc.avgHrvMs = Math.round((((doc.avgHrvMs || 0) * (doc.hrvReadingCount || 0)) + hrvValue) / newCount);
      doc.hrvReadingCount = newCount;
      await doc.save();
    }
  }
}

// --- Vitals (greenfield — no legacy mirror) --------------------------------

async function applyVitalsSamples(userId, deviceType, source, samples) {
  for (const sample of samples) {
    if (sample.sourceRecordId) {
      const exists = await VitalsSample.exists({ user: userId, 'meta.deviceType': deviceType, sourceRecordId: sample.sourceRecordId });
      if (exists) continue;
    }
    await VitalsSample.create({
      user: userId,
      meta: { deviceType, source },
      timestamp: sample.timestamp,
      respiratoryRate: sample.respiratoryRate,
      skinTemperatureCelsius: sample.skinTemperatureCelsius,
      bloodPressureSystolic: sample.bloodPressureSystolic,
      bloodPressureDiastolic: sample.bloodPressureDiastolic,
      ecgClassification: sample.ecgClassification,
      sourceRecordId: sample.sourceRecordId
    });

    const date = dateOnlyUTC(sample.timestamp);
    const doc = await VitalsDailySummary.findOneAndUpdate(
      { user: userId, deviceType, date },
      { $setOnInsert: { readingCount: 0, respiratoryRateCount: 0, skinTemperatureCount: 0 } },
      { upsert: true, new: true }
    );
    // Each field's average is divided by how many samples actually reported
    // THAT field, not by the total samples processed that day — a sample
    // with only skinTemperature must not dilute avgRespiratoryRate as if it
    // were a respiratoryRate reading of 0.
    if (sample.respiratoryRate != null) {
      const newRrCount = (doc.respiratoryRateCount || 0) + 1;
      doc.avgRespiratoryRate = Math.round((((doc.avgRespiratoryRate || 0) * (doc.respiratoryRateCount || 0)) + sample.respiratoryRate) / newRrCount);
      doc.respiratoryRateCount = newRrCount;
    }
    if (sample.skinTemperatureCelsius != null) {
      const newTempCount = (doc.skinTemperatureCount || 0) + 1;
      doc.avgSkinTemperatureCelsius = (((doc.avgSkinTemperatureCelsius || 0) * (doc.skinTemperatureCount || 0)) + sample.skinTemperatureCelsius) / newTempCount;
      doc.skinTemperatureCount = newTempCount;
    }
    if (sample.bloodPressureSystolic != null && sample.bloodPressureDiastolic != null) {
      if (!doc.bloodPressure?.min?.systolic || sample.bloodPressureSystolic < doc.bloodPressure.min.systolic) {
        doc.bloodPressure = doc.bloodPressure || {};
        doc.bloodPressure.min = { systolic: sample.bloodPressureSystolic, diastolic: sample.bloodPressureDiastolic, timestamp: sample.timestamp };
      }
      if (!doc.bloodPressure?.max?.systolic || sample.bloodPressureSystolic > doc.bloodPressure.max.systolic) {
        doc.bloodPressure = doc.bloodPressure || {};
        doc.bloodPressure.max = { systolic: sample.bloodPressureSystolic, diastolic: sample.bloodPressureDiastolic, timestamp: sample.timestamp };
      }
    }
    doc.readingCount = (doc.readingCount || 0) + 1;
    await doc.save();
  }
}

// --- Generic catch-all (replaces WearableData.metrics[]) -------------------

async function applyGenericMetric(userId, deviceType, provider, samples, { wearable } = {}) {
  let savedCount = 0;
  for (const sample of samples) {
    // OpenWearables emits a "group" event (e.g. heart_rate.created) and a
    // "granular" event (e.g. series.resting_heart_rate.created) for the same
    // underlying sample, and neither carries a sourceRecordId — so dedupe on
    // the sample's own identity (same user+device+series+time+value) instead.
    const exists = await WearableMetricSample.exists({
      user: userId,
      'meta.deviceType': deviceType,
      'meta.seriesType': sample.seriesType,
      timestamp: sample.timestamp,
      value: sample.value
    });
    if (exists) continue;

    await WearableMetricSample.create({
      user: userId,
      meta: { deviceType, seriesType: sample.seriesType, provider, device: sample.device },
      timestamp: sample.timestamp,
      value: sample.value,
      unit: sample.unit,
      isDailyTotal: sample.isDailyTotal || undefined
    });
    savedCount += 1;

    if (wearable && !wearable.metrics.some(m =>
      m.seriesType === sample.seriesType &&
      new Date(m.timestamp).getTime() === new Date(sample.timestamp).getTime() &&
      m.value === sample.value
    )) {
      wearable.metrics.push({ seriesType: sample.seriesType, value: sample.value, unit: sample.unit, timestamp: sample.timestamp, provider, device: sample.device });
    }
  }
  return savedCount;
}

// --- Health scores (Recovery / Strain / Sleep performance) -----------------
// Pulled, not pushed — see wearableScoreSyncService.js.
//
// Dedup/identity is (user, deviceType, category, timestamp) — NOT
// externalId. Confirmed from Open Wearables' own source
// (event_record_service.py's _recompute_sleep_scores): every sleep-session
// save/merge deletes and recreates that date's sleep HealthScore row with a
// brand-new id, specifically because its own unique constraint keys on
// recorded_at, not id ("a second convention here produces a duplicate score
// instead of replacing the existing one" — their docstring). externalId
// therefore churns on every recompute while the real identity (timestamp)
// doesn't; deduping on externalId let the same logical score re-insert as a
// new document on every sync, which is the exact bug this fixes (confirmed
// live: 24 duplicate Mongo rows for one sleep score, one row in Postgres).
// deviceType scopes this per-provider, so two providers legitimately
// computing a score in the same category at a coincidentally-identical
// instant still can't collide; Strain's multiple-per-day entries keep their
// own genuinely-distinct timestamps, so they're unaffected.
//
// Time-series collections can't update a single document in place (verified
// empirically: findOneAndUpdate/updateOne/updateMany+upsert are all
// rejected) but do support delete — so a changed value is applied via
// delete-old + insert-new under the same logical identity, not a true atomic
// upsert. This is a small, accepted race window, consistent with every other
// dedup in this file (time-series collections can't carry a unique index).
async function applyScores(userId, deviceType, provider, scores) {
  let savedCount = 0;
  for (const score of scores) {
    const identity = {
      user: userId,
      'meta.deviceType': deviceType,
      'meta.category': score.category,
      timestamp: score.timestamp
    };
    const lockKey = scoreLockKey(userId, deviceType, score.category, score.timestamp);

    const changed = await withScoreLock(lockKey, async () => {
      const existing = await WearableScoreSample.findOne(identity).lean();

      if (existing) {
        const valueChanged = existing.value !== score.value;
        const componentsChanged = JSON.stringify(existing.components || null) !== JSON.stringify(score.components || null);
        if (!valueChanged && !componentsChanged) return false; // genuinely the same score, nothing to do

        await WearableScoreSample.deleteOne({ _id: existing._id });
        await WearableScoreSample.create({
          user: userId,
          meta: { deviceType, category: score.category, provider },
          externalId: score.externalId,
          timestamp: score.timestamp,
          value: score.value,
          qualifier: score.qualifier,
          components: score.components
        });
        return true; // a real change — caller's cache invalidation must still fire
      }

      await WearableScoreSample.create({
        user: userId,
        meta: { deviceType, category: score.category, provider },
        externalId: score.externalId,
        timestamp: score.timestamp,
        value: score.value,
        qualifier: score.qualifier,
        components: score.components
      });
      return true;
    });

    if (changed) savedCount += 1;
  }
  return savedCount;
}

module.exports = {
  applyHeartRateSamples,
  applySleepSessions,
  mergeSleepDay,
  applyDailyActivity,
  applyBodyComposition,
  applyWorkouts,
  applyExerciseWorkouts,
  applyBloodOxygenSamples,
  applyStressSamples,
  applyVitalsSamples,
  applyGenericMetric,
  applyScores
};
