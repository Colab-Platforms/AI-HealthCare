const UserMetricBaseline = require('../models/UserMetricBaseline');
const DailyHealthScore = require('../models/DailyHealthScore');
const NutritionSummary = require('../models/NutritionSummary');
const DailyActivityMetric = require('../models/DailyActivityMetric');
const SleepSession = require('../models/SleepSession');
const ExerciseLog = require('../models/ExerciseLog');
const RecoveryDailySummary = require('../models/RecoveryDailySummary');
const User = require('../models/User');
const HealthGoal = require('../models/HealthGoal');
const {
  gaussian, plateauRange, saturatingToGoal, scoreSmoking, scoreAlcohol, updateRunningBaseline, blendedBaseline,
  smokingPenalty, alcoholPenalty, DEFAULT_LIFESTYLE_PENALTIES,
} = require('./healthScoreFormulas');
const { toPlainAlcoholLog } = require('../utils/alcoholLog');
const { calculateDietQualityScore } = require('./dietQualityScoreService');
// HealthGoal is the only stored goal and calorie target (User.nutritionGoal removed 26 Nov).
const calorieGoalOf = (goal) => (goal?.dailyCalorieTarget > 0 ? goal.dailyCalorieTarget : undefined);
const { getExerciseGuidance } = require('./exerciseGuidanceService');
const { scoreActivity } = require('./activityScoreFormula');
const { mergeDeviceRows, maxAcrossRows, filterPlausibleSleep } = require('../utils/wearableMerge');
const { getSleepGoal } = require('../utils/sleepGoal');
const { getStepGoal } = require('../utils/stepGoal');

// Sleep genuinely varies person-to-person (real physiological variation), so
// it uses the population-to-personal baseline blend below. Hydration is
// different: this app already shows the user a single fixed goal elsewhere
// (Nutrition.jsx target: 8 glasses) — using a *self-learning* baseline for it
// would let the score quietly adapt to match the user's actual (possibly
// poor) habit and reward it with 100, instead of measuring against the goal
// they actually see in the app. Fixed goal here, matching that exactly.
//
// (A goal the user set themselves still wins — see utils/stepGoal.js.)
// Steps used to be fixed at 10,000 for every user here too, but that number
// has no age-based backing (unlike the WHO/ACSM/CDC minutes-based guidance
// below) — it's not even a health guideline at all, it originated from a
// 1965 Japanese pedometer ad ("manpo-kei" = "10,000-step meter"). It's now
// age-banded via getExerciseGuidance()'s stepsGoal, sourced from a 2025
// peer-reviewed steps/day translation of WHO's MVPA guideline (see that
// file's comment) — a real target, not a self-learning one, so the
// "don't reward a bad habit" concern above doesn't apply to it.
const POPULATION_NORMS = { sleepHours: 7.5 };
// Water is stored and goal-set in ml; glasses are display-only (250 ml, the
// same glass size waterAnalyticsService uses).
const ML_PER_GLASS = 250;
const DEFAULT_WATER_GOAL_ML = 2000;
const waterGoalMlOf = (user) => {
  const goal = Number(user?.profile?.lifestyle?.waterGoalMl);
  return Number.isFinite(goal) && goal > 0 ? goal : DEFAULT_WATER_GOAL_ML;
};

// The four weighted pillars of the Daily Score (config v2+). Everything else
// in `components` (hydration, smoking, alcohol) is display-only.
const PILLARS = ['sleep', 'nutrition', 'activity', 'recovery'];
const DEFAULT_NUTRITION_WEIGHTS = { logging: 0.25, quality: 0.41, calories: 0.17, hydration: 0.17 };

const { getActiveScoreConfig } = require('../utils/scoreConfig');
const { withProfile } = require('../modules/health-profile/services/profileReadService'); // health facts from HealthProfile (only source)
``
// Reads (and lazily creates) the user's per-metric running baseline doc,
// updates the given metric with today's value, and returns the personalized
// (population-blended) target for that metric.
//
// IMPORTANT: calculateDailyScore can be triggered many times in one day
// (a meal log, a water log, a sleep log all fire independent recomputes),
// and each recompute re-reads today's already-logged value for every
// metric — not just the one that changed. Without a same-day guard, the
// SAME day's value gets folded into the running baseline once per trigger
// instead of once per day, artificially inflating `n` and yanking the
// personal baseline toward that value far faster than real usage warrants
// (e.g. hydration jumping from a 26 to a 98 score with zero new water
// logged, purely from unrelated same-day triggers re-running this).
// Guard: only fold a metric into the baseline once per calendar date.
async function updateAndBlend(userId, metricKey, todayValue, populationNorm, tau, dateStr) {
  let doc = await UserMetricBaseline.findOne({ userId });
  if (!doc) doc = new UserMetricBaseline({ userId, metrics: {} });

  const existing = doc.metrics.get(metricKey);
  const alreadyUpdatedToday = existing?.lastUpdated
    && new Date(existing.lastUpdated).toISOString().split('T')[0] === dateStr;

  if (!alreadyUpdatedToday) {
    const updated = updateRunningBaseline(existing, todayValue);
    doc.metrics.set(metricKey, updated);
    await doc.save();
    return blendedBaseline(updated, populationNorm, tau);
  }

  return blendedBaseline(existing, populationNorm, tau);
}

// `ctx.config` lets a caller that has already loaded the active config (the
// score endpoint loads it once for both engines) pass it in rather than have it
// fetched again. Omitting it keeps the previous behaviour exactly, so existing
// callers — the recompute triggers and the weekly cron — are unaffected.
async function calculateDailyScore(userId, dateStr, ctx = {}) {
  const config = ctx.config || await getActiveScoreConfig();
  if (!config) throw new Error('No active HealthScoreConfig found — run the seed script first');

  const dayStart = new Date(`${dateStr}T00:00:00.000Z`);

  // Fallbacks so an older config version (one predating these fields) that
  // gets reactivated degrades to the previous behaviour instead of throwing
  // or producing NaN part-way through the score.
  const sleepBounds = config.sleepTargetBounds || { min: 0, max: Infinity };
  // Hydration weight is new in v2 — an older config without it still gets the
  // same ~17% share inside nutrition rather than none at all.
  const nw = {
    ...DEFAULT_NUTRITION_WEIGHTS,
    ...(config.nutritionWeights || {}),
  };
  if (typeof config.nutritionWeights?.hydration !== 'number') nw.hydration = DEFAULT_NUTRITION_WEIGHTS.hydration;
  const penaltyCfg = config.lifestylePenalties?.alcohol?.dailyLimit
    ? config.lifestylePenalties
    : DEFAULT_LIFESTYLE_PENALTIES;

  const dayEnd = new Date(dayStart);
  dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);

  const recoveryWindowStart = new Date(dayStart);
  recoveryWindowStart.setUTCDate(recoveryWindowStart.getUTCDate() - ((config.recoveryApplicableWindowDays || 14) - 1));
  const recoveryWindowStartStr = recoveryWindowStart.toISOString().split('T')[0];

  const [
    nutritionSummary, activityMetrics, sleepRows, user, exerciseLogs, healthGoal, strengthLogsLast7Days,
    recoveryDoc, recentRecoveryDoc,
  ] = await Promise.all([
    NutritionSummary.findOne({ userId, date: dayStart }).lean(),
    // DailyActivityMetric, not the legacy WearableData.dailyMetrics[] array —
    // that array is no longer reliably kept in sync (WHOOP and some other
    // sync paths write only to DailyActivityMetric now), so a user could have
    // today's steps correctly synced and visible on the Activity tab while
    // this score silently dropped the whole activity component because the
    // legacy array had a gap for that day. One doc per user+deviceType+day,
    // same model activityAnalyticsService.js already reads — merged below
    // the same way it merges multiple connected devices for one day.
    DailyActivityMetric.find({ user: userId, date: dayStart }).select('deviceType steps activeMinutes').lean(),
    // SleepSession, not WearableData.sleepData[] — that legacy embedded array
    // never deduplicates same-day pushes the way SleepSession does (via
    // sourceRecordId). One row per user+deviceType+day, same as
    // DailyActivityMetric above — a user with two connected devices (or one
    // mid-day switch) can have more than one row for the same date, merged
    // below via mergeDeviceRows. A plain findOne() here used to just grab
    // whichever row Mongo happened to return first, which could silently be
    // a bad reading from one device (confirmed live: a Health Connect sync
    // once reported ~14.7h for a night WHOOP correctly measured at 7.8h —
    // findOne had no way to prefer the real device over the broken one).
    SleepSession.find({ user: userId, date: dayStart }).select('deviceType totalSleepMinutes sleepScore').lean(),
    User.findById(userId)
      .select('smokeLog alcoholLog profile.age profile.gender profile.weight profile.chronicConditions profile.lifestyle')
      .lean().then(withProfile),
    ExerciseLog.find({ userId, timestamp: { $gte: dayStart, $lt: dayEnd } })
      .select('duration caloriesBurned category').lean(),
    // age + goalType for getExerciseGuidance() below; currentWeight added for
    // the Nutrition AMDR protein-range personalization (see
    // nutrientTargets.getAmdrRanges) — not the full doc. Falls back to
    // User.profile.age/weight (already fetched above) and no goal-type
    // override if the user hasn't set an active goal yet.
    // From HealthProfile with GOALS_IN_PROFILE on (plan step 6), else the stored goal.
    require('../modules/health-profile/services/goalReader').loadActiveGoal(userId, { select: 'age goalType currentWeight dailyCalorieTarget' }),
    // Rolling 7-day window, not "did they train today" — strength guidance is
    // 2-3 sessions/WEEK, not daily, so a single day's yes/no reads a correctly-
    // spaced rest day as a failure. A trailing week gives every day of a
    // consistent weekly routine the same accurate "on track" answer instead of
    // oscillating 100/0/100/0 through the week. Same rolling-window principle
    // recoveryScoreService.js already uses for HRV/RHR baselines.
    // Durations, not just a count: strength is scored in minutes.
    ExerciseLog.find({
      userId,
      category: 'strength',
      timestamp: { $gte: new Date(dayEnd.getTime() - 7 * 86400000), $lt: dayEnd },
    }).select('duration').lean(),
    // Recovery: ONLY the physiology sub-score (HRV+RHR+RR) — see the Recovery
    // section below for why never the full recoveryScore.
    RecoveryDailySummary.findOne({ user: userId, date: dateStr })
      .select('metricDetails.physiology.score')
      .lean(),
    // Is recovery applicable to this user at all? Yes if their device produced
    // a physiology score at least once in the trailing window — see
    // HealthScoreConfig.recoveryApplicableWindowDays.
    RecoveryDailySummary.findOne({
      user: userId,
      date: { $gte: recoveryWindowStartStr, $lte: dateStr },
      'metricDetails.physiology.score': { $ne: null },
    })
      .select('_id')
      .lean(),
  ]);

  const components = {};
  // Raw inputs behind each component — not part of the scoring math, just
  // surfaced back to the API/app so the UI (and support/debugging) can show
  // "8000 steps" next to "activity: 87" instead of the number alone.
  const raw = {};

  // Age/goal-personalized steps/cardio/strength targets — real, published
  // (WHO/ACSM/CDC) guidance, not self-learning (see exerciseGuidanceService.js).
  // Falls back to User.profile.age when there's no active HealthGoal yet
  // (getExerciseGuidance defaults goalType to no override in that case).
  // HealthProfile targets (exerciseTargets), same numbers as adherence and the
  // goal screen; the formula only for a profile without an age.
  const guidance = (await require('../modules/health-profile/services/goalReader').loadExerciseTargets(userId))
    || getExerciseGuidance(
      healthGoal?.age ?? user?.profile?.age,
      healthGoal?.goalType ?? null,
    );
  const dailyCardioTarget = guidance.cardioMinutesPerWeek / 7;
  const stepGoal = getStepGoal(user, healthGoal?.age ?? user?.profile?.age).goalSteps;

  // --- Sleep ---
  // Always max across rows, never sum — two devices for the same date measure
  // the SAME night's sleep, not two sequential sessions (unlike steps, a
  // device doesn't get swapped mid-sleep). See utils/wearableMerge.js.
  const sleepSession = sleepRows.length ? maxAcrossRows(filterPlausibleSleep(sleepRows), ['totalSleepMinutes']) : null;
  if (sleepSession?.totalSleepMinutes) {
    const hours = sleepSession.totalSleepMinutes / 60;
    raw.sleepHours = Math.round(hours * 10) / 10;
    const blended = await updateAndBlend(userId, 'sleepHours', hours, POPULATION_NORMS.sleepHours, config.personalBaselineTau.sleep, dateStr);
    // Clamp the personalised target into the clinically endorsed range.
    // Unbounded, someone habitually sleeping 5 hours drifts their own target
    // down to 5 (tau is 10 nights, so it's ~95% personal within a month) and
    // then scores ~100 for chronic sleep deprivation. Personalising within a
    // healthy range is useful; personalising all the way to a harmful habit
    // just tells the user their deprivation is fine.
    // Sleep guidance is a range (7–9 hours for adults), not a point, so every
    // duration inside it scores 100 and the falloff starts at the edges. The
    // personal baseline still matters: it decides WHERE inside that band this
    // user's ideal sits, which is what's reported back as their target.
    const target = Math.min(sleepBounds.max, Math.max(sleepBounds.min, blended));
    raw.sleepTargetHours = Math.round(target * 10) / 10;
    raw.sleepHealthyRange = [sleepBounds.min, sleepBounds.max];
    // Full credit starts at the user's own goal, not the bottom of the
    // healthy band — otherwise 7.2h against an 8h goal scored a perfect 100.
    const { goalHours, targetRange } = getSleepGoal(user);
    raw.sleepGoalHours = goalHours;
    // Width 2 (not 1.5) outside the band: at 1.5 the curve was punishing —
    // 5 hours scored 19, reading as "you did nothing" for a night that was
    // short but not catastrophic.
    components.sleep = plateauRange(hours, targetRange.min, targetRange.max, 2);
  }

  // --- Activity (steps) — scored against the app's fixed step goal, not a
  // self-learning baseline.
  //
  // Same "hit the goal, then plateau" curve as hydration. A plain sigmoid was
  // wrong in both directions here: hitting the 10,000-step goal the app shows
  // scored only 84 (you needed ~20,000 to approach 100, so the goal the user
  // was given didn't line up with the score they got), while 0 steps still
  // paid out 16 points for not walking at all. ---
  // Goals are always the FULL day's goal, including for a day still in
  // progress. An earlier version pro-rated them by how much of the day had
  // elapsed, to avoid showing a demoralising "5/100" at 6am. That created a
  // worse problem: the score could fall without the user doing anything wrong.
  // 3,000 steps against a pro-rated 1,500 goal scored 100 at 9am, and the same
  // 3,000 steps scored 26 by midnight — the number promised something in the
  // morning and took it back at night, which is exactly how a score stops being
  // believed.
  //
  // Against the full goal the score is monotonic: it only ever climbs as the
  // user does more, and never claims a goal was met when it wasn't. The morning
  // problem is a presentation one, not a maths one — `isFinalScoreForToday` and
  // `dayProgressPercent` let the client label an in-progress day as "so far"
  // instead of a verdict.
  const isToday = dateStr === new Date().toISOString().split('T')[0];
  const dayProgress = isToday
    ? Math.min(1, (Date.now() - dayStart.getTime()) / 86400000)
    : 1;

  // Conditions drive two safety exclusions below (fluid restriction, mobility).
  const conditions = (user?.profile?.chronicConditions || []).map((c) => String(c).toLowerCase());

  // Activity blends step count with active minutes where the device reports
  // them. Steps alone can't distinguish a brisk walk from shuffling around the
  // house, and it's intensity that carries most of the cardiovascular benefit
  // (WHO: 150–300 moderate minutes a week).
  //
  // For users with a mobility-limiting condition the step half is dropped
  // entirely — counting steps there scores their disability, not their effort.
  // Same principle as hydration for fluid-restricted users.
  const mobilityLimited = conditions.some((c) =>
    (config.mobilityLimitedConditions || []).some((mc) => c.includes(mc)),
  );
  // Activity = one flat EQUAL-weighted average over up to 4 independent
  // signals (Steps, Active Minutes, Cardio, Strength), each scored against
  // its own real WHO/ACSM/CDC-sourced target (see exerciseGuidanceService.js).
  // The TARGETS are published guidance; the WEIGHTING between them is not —
  // no medical body or industry player publishes a formula for combining
  // these into one number. Checked: Apple Watch (Move/Exercise/Stand),
  // Fitbit (Steps, Active Zone Minutes) and Garmin (Intensity Minutes) all
  // keep these as SEPARATE metrics/rings rather than blending them, precisely
  // because there's no agreed way to weight one against another. Equal
  // weighting is therefore the most defensible choice here, not because it's
  // proven better than any alternative split, but because no alternative
  // split has any basis either — this is the "principle of indifference":
  // absent evidence favouring one weighting over another, treat them equally
  // rather than pick an unjustifiable number. Renormalized over whichever
  // signals are actually available that day (see the loop below), the same
  // pattern used for the config-driven weights this replaces.
  // Real devices are summed (a mid-day device switch is the only way two
  // real-device rows land on the same date now that connectDevice/os-sync
  // block a second device from connecting while one is active — their
  // tracked windows can't overlap, so the numbers are genuinely additive).
  // A manual entry alongside a device isn't gated by that lock at all, so it
  // can't be trusted not to duplicate the device's count — max against it
  // instead of adding it on top. See utils/wearableMerge.js.
  const stepsEntry = activityMetrics.length
    ? mergeDeviceRows(activityMetrics, ['steps', 'activeMinutes'])
    : null;
  // Grouped under raw.activity (not flat raw.xxx like Sleep/Hydration/
  // Nutrition above) specifically because the flat names here were
  // ambiguous in practice — "exerciseMinutes", "cardioExerciseMinutes" and
  // "exerciseMinutesGoal" read as three unrelated numbers, and the goal was
  // actually paired with the wrong one of the three by name. Every metric
  // below is an explicit {actual, goal} pair so neither question ("is this
  // logged-by-the-user or a target?", "which actual does this goal belong
  // to?") requires reading the code to answer.
  raw.activity = {};

  // Steps and Movement Minutes both describe the same underlying behavior for
  // most users (walking moves both together), so scoring them as two
  // independent parts of the average gave a walk roughly 2/3 of the weight
  // and Strength only 1/3 — not the equal cardio-vs-strength split WHO/ACSM
  // guidance treats as two co-equal pillars. Neither Apple Fitness nor
  // Google Fit blend step-count into the same composite as intensity-minutes
  // for this exact reason. Fix: compute each one's own 0-100 score, then take
  // the BETTER of the two as a single "Cardio" signal — this also means a
  // day a device sends no activeMinutes at all (confirmed in production:
  // Google/Health Connect sends 0% of the time) still gets fair credit from
  // steps, and a swim/cycle with near-zero steps still gets fair credit from
  // movement minutes, without the same workout ever being counted twice.
  if (stepsEntry?.steps && !mobilityLimited) {
    raw.activity.steps = { actual: stepsEntry.steps, goal: stepGoal, source: 'device' };
  }

  // Cardio-minutes from deliberately logged exercise (running, gym, yoga,
  // etc. via ExerciseLog) — cardio-category only, so a pure strength session
  // doesn't count toward this goal too (strength has its own signal below).
  const cardioMinutes = exerciseLogs
    .filter((log) => log.category === 'cardio')
    .reduce((sum, log) => sum + (Number(log.duration) || 0), 0);
  const exerciseMinutes = exerciseLogs.reduce((sum, log) => sum + (Number(log.duration) || 0), 0);

  // Device's passive active-minutes tracking takes priority over manually-
  // logged cardio-minutes, not blended with it — both can describe the SAME
  // real workout (a run the wearable detected AND the user separately
  // logged). Manual cardio is used ONLY as a fallback for a day the device
  // reports nothing at all. `source` is surfaced on the field itself so the
  // client can show which it was.
  const deviceActiveMinutes = stepsEntry?.activeMinutes || 0;
  let movementMinutes = null;
  if (deviceActiveMinutes > 0) {
    movementMinutes = { actual: deviceActiveMinutes, goal: dailyCardioTarget, source: 'device' };
  } else if (cardioMinutes > 0) {
    movementMinutes = { actual: cardioMinutes, goal: dailyCardioTarget, source: 'manual' };
  }
  if (movementMinutes) {
    raw.activity.movementMinutes = { ...movementMinutes, goal: Math.round(dailyCardioTarget * 10) / 10 };
  }

  if (exerciseLogs.length > 0) {
    // Display-only — every logged category, regardless of whether cardio
    // minutes ended up feeding the score above (device may have taken
    // priority). Lets the UI still show "here's what you logged today" even
    // on a day the device's reading won the movement slot.
    raw.activity.loggedExercise = {
      cardioMinutes,
      totalMinutes: exerciseMinutes,
      sessionsCount: exerciseLogs.length,
      caloriesBurned: exerciseLogs.reduce((sum, log) => sum + (Number(log.caloriesBurned) || 0), 0),
      source: 'manual',
    };
  }

  // Strength: minutes only, averaged per day over the last 7 days so a
  // correctly-spaced rest day doesn't read as a failure — see
  // activityScoreFormula.js.
  const strengthMinutes7d = strengthLogsLast7Days.reduce((sum, log) => sum + (Number(log.duration) || 0), 0);

  // Scoring itself lives in activityScoreFormula.js (shared with the Activity
  // tab insight). cardio.usedFrom tells the app whether steps or movement
  // minutes set the cardio score.
  const activity = scoreActivity({
    steps: stepsEntry?.steps || 0,
    stepGoal,
    movementMinutes,
    strengthMinutes7d,
    strengthGoalMinutesPerWeek: guidance.strengthMinutesPerWeek,
    mobilityLimited,
  });
  if (activity.cardio) raw.activity.cardio = activity.cardio;
  if (activity.strength) raw.activity.strength = { ...activity.strength, source: 'manual' };
  if (activity.score != null) components.activity = activity.score;

  // --- Hydration — scored against the app's fixed water goal (glasses, not
  // ml — the NutritionSummary field is mislabeled, not the data).
  //
  // Skipped entirely for users whose conditions normally come with a fluid
  // RESTRICTION (heart failure, CKD/dialysis, cirrhosis, hyponatremia).
  // Scoring them against an 8-glass target would penalise them for following
  // their doctor's instructions, and nudge them toward genuinely unsafe
  // intake. This is the one component that can cause harm rather than just
  // report a wrong number, so it is dropped rather than softened. ---
  // Goal and fluid limit from HealthProfile (waterTargets, 2 Dec) with this
  // config's list; the old check on the User view is kept as a second net.
  const water = await require('../modules/health-profile/services/goalReader')
    .loadWaterTargets(userId, { fluidRestrictedConditions: config.fluidRestrictedConditions });
  const fluidRestricted = Boolean(water?.fluidRestricted) || conditions.some((c) =>
    (config.fluidRestrictedConditions || []).some((f) => c.includes(f)),
  );

  // v2: hydration is a sub-part of nutrition, not its own weighted pillar.
  // `components.hydration` is still written as a display-only 0-100 value so
  // existing app versions (and the breakdown screen) keep showing it.
  // NutritionSummary.waterIntake is MILLILITRES. It used to be scored as a
  // glass count against 8, so 100 ml read as "100 glasses" and scored 100.
  // Scored in ml against the user's own goal (the one the water screen shows).
  const waterGoalMl = water?.goalMl ?? waterGoalMlOf(user);
  let hydrationScore = null;
  if (!fluidRestricted && nutritionSummary && nutritionSummary.waterIntake > 0) {
    const waterMl = nutritionSummary.waterIntake;
    raw.waterMl = waterMl;
    raw.waterGoalMl = waterGoalMl;
    raw.waterGlasses = Math.round((waterMl / ML_PER_GLASS) * 10) / 10;
    raw.waterGoalGlasses = Math.round((waterGoalMl / ML_PER_GLASS) * 10) / 10;
    hydrationScore = saturatingToGoal(waterMl, waterGoalMl);
    components.hydration = hydrationScore;
  }

  // --- Nutrition ---
  // Logging used to be 60% of this score and quality only 40%, which meant
  // three junk meals (60 + 0) scored the same as one genuinely healthy meal
  // (20 + 40). That measures app compliance, not diet. Quality now leads.
  //
  // Calories are also scored rather than merely reported: the old formula
  // ignored quantity entirely, so 5,000 kcal of "healthy" food scored 100.
  // Both under- and over-eating count against it, hence the bell curve, with
  // a width of 20% of the user's goal.
  //
  // v2: computed when EITHER food or water was logged (water alone used to
  // be its own component; dropping a water-only day entirely would lose it).
  // Inside nutrition the same rule as the pillars applies: a sub-part that
  // applies but wasn't logged counts 0; one that can't apply (no calorie goal
  // set, fluid-restricted user) is removed and the rest renormalised.
  const hasFood = !!(nutritionSummary && nutritionSummary.totalFoodsCount > 0);
  if (hasFood || hydrationScore != null) {
    let loggingCompleteness = 0;
    let mealQuality = 0;
    if (hasFood) {
      const mealsLogged = ['breakfast', 'lunch', 'dinner'].filter((m) => nutritionSummary.mealsLogged?.[m]).length;
      loggingCompleteness = mealsLogged / 3;
      // Quality comes from the Nutrition Score (dietQualityScoreService) — a
      // published-methodology (MAR + AMDR + HEI-2020 moderation) rating of the
      // day's actual nutrient intake, computed fresh here rather than read from
      // NutritionSummary's write-through snapshot (which only exists once the
      // user has opened the Nutrition Score screen, and would be stale/absent
      // otherwise).
      //
      // Before this, quality came from `averageHealthScore` — the calorie-
      // weighted average of the food-analyser AI's own subjective 0-100 rating
      // per meal. Before THAT, it was healthyFoodsCount / totalFoodsCount, which
      // was wrong twice over: those counters increment once per MEAL, not per
      // food item, and healthyFoodsCount only counts meals scoring 7/10+, so it
      // collapsed a continuous rating into a pass/fail. Falls back to
      // averageHealthScore, then the old ratio, if the formula can't produce a
      // score (e.g. no age/gender on the profile yet).
      try {
        const dietScoreResult = calculateDietQualityScore(nutritionSummary, {
          age: user?.profile?.age,
          gender: user?.profile?.gender,
          calorieGoal: calorieGoalOf(healthGoal),
          goalType: healthGoal?.goalType,
          weightKg: healthGoal?.currentWeight ?? user?.profile?.weight,
        });
        mealQuality = Math.min(1, dietScoreResult.score / 100);
      } catch (e) {
        mealQuality = typeof nutritionSummary.averageHealthScore === 'number' && nutritionSummary.averageHealthScore > 0
          ? Math.min(1, nutritionSummary.averageHealthScore / 100)
          : Math.min(1, (nutritionSummary.healthyFoodsCount || 0) / nutritionSummary.totalFoodsCount);
      }

      raw.mealsLogged = mealsLogged;
      raw.mealsGoal = 3;
      raw.dietQuality = Math.round(mealQuality * 100); // average quality rating of today's meals, 0-100
      raw.mealsRated = nutritionSummary.totalFoodsCount; // meals that carried a rating
      raw.calories = nutritionSummary.totalCalories;
    }

    const parts = [
      { w: nw.logging, v: loggingCompleteness },
      { w: nw.quality, v: mealQuality },
    ];

    // Calories: applicable only when the user has a calorie goal.
    // HealthGoal is the only stored goal (User.nutritionGoal removed 26 Nov).
    const calorieGoal = calorieGoalOf(healthGoal);
    if (calorieGoal > 0) {
      raw.calorieGoal = calorieGoal;
      const totalCalories = nutritionSummary?.totalCalories || 0;
      parts.push({
        w: nw.calories,
        v: totalCalories > 0 ? gaussian(totalCalories, calorieGoal, calorieGoal * 0.2) / 100 : 0,
      });
    }

    // Hydration: applicable unless fluid-restricted; not logged → 0.
    if (!fluidRestricted) {
      if (raw.waterGoalMl == null) {
        raw.waterGoalMl = waterGoalMl;
        raw.waterGoalGlasses = Math.round((waterGoalMl / ML_PER_GLASS) * 10) / 10;
      }
      parts.push({ w: nw.hydration, v: hydrationScore != null ? hydrationScore / 100 : 0 });
    }

    const totalW = parts.reduce((s, p) => s + p.w, 0);
    components.nutrition = totalW > 0 ? 100 * parts.reduce((s, p) => s + p.w * p.v, 0) / totalW : 0;
  }

  // --- Smoking and Alcohol (scored separately) ---
  // These were previously averaged into one "Clean Habits" component sharing a
  // single 15% weight — so smoking, the largest modifiable mortality risk
  // there is, effectively carried 7.5%, less than hydration. They're split so
  // each carries its own evidence-weighted share, and so a user who drinks but
  // doesn't smoke isn't scored as though they half-smoke.
  //
  // Scored ONLY when the user actually logged a cigarette or a drink that day.
  //
  // "0 cigarettes, 0 drinks" scores 100, so counting this component for
  // everyone meant its 15% weight sat permanently at 100 for the (vast)
  // majority who never log either — a constant that inflated every daily
  // score and never moved, telling the user nothing. Worse, on a day where
  // it was the only component, the missing-data rescale handed it 100% of
  // the weight and a totally inactive day scored a perfect 100.
  //
  // Gated on an explicit log instead: non-users of both simply don't get the
  // component (its weight rescales across what they did log), while users who
  // track it get scored honestly on real behaviour — so smoking and drinking
  // still move the score, which for a health app they must.
  // Both logs are date-keyed maps. Normalising them the same way matters:
  // depending on how the document was loaded they arrive as a Mongoose Map, a
  // subdocument, or a plain object, and `key in map` silently returns false on
  // a Map — which would drop the component entirely.
  //
  // The counts are read from the requested date's own entry rather than from a
  // "today" summary. Reading a today-only summary meant every historical
  // recompute scored alcohol as 0 drinks — a free 100 on days the user had
  // actually logged drinking, which then fed the 30-day windows behind the
  // Overall Score.
  const smokeLog = toPlainAlcoholLog(user?.smokeLog);
  const alcoholLog = toPlainAlcoholLog(user?.alcoholLog);

  const smokeEntry = lookupTrackerEntry(smokeLog, dateStr);
  const alcoholEntry = lookupTrackerEntry(alcoholLog, dateStr);

  // Declared non-users are excluded rather than given a standing 100.
  // Smoking carries 20% of the Daily Score; handing that to someone who has
  // never smoked, every day, for tapping "0", inflates every score they ever
  // see and makes the number less able to move on anything they actually do.
  // It's a fixed trait for them, not a daily behaviour — so it sits out, and
  // its weight rescales onto the things they can change. A declared smoker
  // logging a genuine zero still earns the 100; that's a real daily win.
  const lifestyle = user?.profile?.lifestyle || {};

  // v2: `components.smoking` / `components.alcohol` are display-only now. What
  // actually moves the score is the penalty below, applied to anyone who
  // logged a non-zero amount — regardless of the declared-lifestyle flag,
  // since a logged cigarette is a smoked cigarette.
  const penalties = { smoking: 0, alcohol: 0 };

  if (smokeEntry && Number(smokeEntry.count) > 0) {
    penalties.smoking = smokingPenalty(Number(smokeEntry.count), penaltyCfg);
  }

  if (smokeEntry && lifestyle.smoker !== false) {
    const cigarettes = Number(smokeEntry.count) || 0;
    raw.cigarettes = cigarettes;
    components.smoking = scoreSmoking(cigarettes);
  }

  if (alcoholEntry && lifestyle.alcohol !== false) {
    // Scored on standard units, not the number of entries. The guidelines are
    // written in standard drinks, and the tracker already converts serving
    // sizes into units — three large measures is `count: 3` but six units, and
    // scoring the count would read that as within a man's daily limit.
    const drinks = Number(alcoholEntry.count) || 0;
    const units = Number(alcoholEntry.units) || drinks;
    raw.drinks = drinks;
    raw.alcoholUnits = units;
    components.alcohol = scoreAlcohol(units, user?.profile?.gender);
  }

  if (alcoholEntry) {
    const units = Number(alcoholEntry.units) || Number(alcoholEntry.count) || 0;
    if (units > 0) penalties.alcohol = alcoholPenalty(units, user?.profile?.gender, penaltyCfg);
  }

  // Recovery: ONLY the physiology sub-score (HRV+RHR+RR) from
  // recoveryScoreService.js, never the full recoveryScore. That engine's own
  // Sleep (30%) and Activity-load modifier would double-count against the
  // `sleep`/`activity` components already scored above from the same day's
  // data — this reads the pre-computed, already-persisted number instead of
  // recomputing it, since calculateDailyScore can fire many times a day (see
  // updateAndBlend's header) and Recovery already runs its own event-driven
  // recompute on its own summary document. (Fetched in the Promise.all above.)
  const physiologyScore = recoveryDoc?.metricDetails?.physiology?.score;
  if (physiologyScore != null) {
    components.recovery = physiologyScore;
  }

  // Consistency deliberately does NOT live in the Daily Score.
  //
  // It answers "how regularly does this person log?", which is a property of
  // their history, not of today. Including it here meant a day where the user
  // did almost nothing still inherited a high number from past behaviour — on
  // a day with 52 steps logged and nothing else, consistency contributed most
  // of the score. The Daily Score should reflect only what was actually done
  // today; regularity is scored once, in the Overall Score.

  // --- Combine (v2): 4 pillars, missing = 0, N/A removed, minus penalties ---
  //
  // Previously a missing component was dropped and its weight handed to the
  // ones that were logged, so a day with ONLY a 90 sleep scored 90 — logging
  // less could score higher than logging everything honestly. Now:
  //   - applicable but not logged → contributes 0 (the user can still log it
  //     later in the day; the score climbs as they do)
  //   - not applicable to this user → removed, weights renormalised over the
  //     rest, so e.g. a phone-only user (no HRV) can still reach 100
  const weightOf = (k) => (typeof config.dailyWeights?.[k] === 'number' ? config.dailyWeights[k] : 0);

  const recoveryApplicable = physiologyScore != null || !!recentRecoveryDoc;
  const notApplicableComponents = recoveryApplicable ? [] : ['recovery'];
  const applicableKeys = PILLARS.filter((k) => !notApplicableComponents.includes(k) && weightOf(k) > 0);
  const missingComponents = applicableKeys.filter((k) => typeof components[k] !== 'number');
  const totalApplicableWeight = applicableKeys.reduce((sum, k) => sum + weightOf(k), 0);

  const baseScore = totalApplicableWeight > 0
    ? applicableKeys.reduce((sum, k) => sum + (components[k] ?? 0) * weightOf(k), 0) / totalApplicableWeight
    : 0;

  const totalPenalty = penalties.smoking + penalties.alcohol;
  const finalScore = Math.max(0, Math.min(100, baseScore - totalPenalty));
  const round1 = (n) => Math.round(n * 10) / 10;

  // A day with nothing logged is not persisted. The engine runs whenever the
  // user merely opens the app, and storing a finalScore-0 row for those days
  // created a whole class of bugs — empty days dragging averages down, padding
  // the "based on N days" hint, and standing in as real history in the
  // consistency denominator. Every consumer had to remember to filter them
  // out; not writing them removes the need to remember.
  // Tells the caller whether this number is settled. A day still in progress
  // will keep climbing as the user logs more, so the client must present it as
  // "so far today" rather than as the day's verdict.
  const progressMeta = {
    isFinalScoreForToday: !isToday,
    dayProgressPercent: Math.round(dayProgress * 100),
  };

  // "Nothing logged" = no component of any kind (pillar or display-only).
  if (Object.keys(components).length === 0) {
    await DailyHealthScore.deleteOne({ userId, date: dateStr }); // clears rows written before this rule
    return { userId, date: dateStr, finalScore: 0, components: {}, raw: {}, configVersion: config.version, ...progressMeta };
  }

  const saved = await DailyHealthScore.findOneAndUpdate(
    { userId, date: dateStr },
    {
      finalScore: round1(finalScore),
      components,
      configVersion: config.version,
      baseScore: round1(baseScore),
      penalties: { smoking: round1(penalties.smoking), alcohol: round1(penalties.alcohol) },
      missingComponents,
      notApplicableComponents,
    },
    { upsert: true, new: true },
  );

  // `raw` isn't persisted (it's cheaply re-derivable from source data every
  // call) — attached here only so callers needing it for a single request
  // don't have to duplicate this same NutritionSummary/WearableData reads.
  return Object.assign(saved.toObject(), { raw }, progressMeta);
}

// The smoke and alcohol trackers are the only date-keyed stores written by the
// CLIENT, using the device's local calendar day. Everything else in the app —
// nutrition summaries, wearable metrics, these scores — keys off UTC. For most
// of the day the two agree, but east of UTC they diverge after local midnight:
// at 02:00 IST a cigarette is filed under tomorrow's UTC date, so scoring
// "today" would miss it entirely and the component would silently vanish.
//
// Rather than change a convention half the codebase depends on, the lookup
// tolerates the one-day skew: exact key first, then the next day's key, and
// only when the requested day is the current UTC day. That bounds the fallback
// to exactly the window where the divergence is possible — a past date can
// never pull a later day's data, and a normal daytime log matches on the first
// try because both conventions produce the same key.
function lookupTrackerEntry(log, dateStr) {
  if (log[dateStr]) return log[dateStr];

  const utcToday = new Date().toISOString().split('T')[0];
  if (dateStr !== utcToday) return null;

  const nextDay = new Date(`${dateStr}T00:00:00.000Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return log[nextDay.toISOString().split('T')[0]] || null;
}

module.exports = { calculateDailyScore };
