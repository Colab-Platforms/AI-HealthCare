# Nutrition + Exercise on HealthProfile (resume here)

Rule: HealthProfile is the only store of health facts and goals. Every module reads it; nothing keeps its own copy.

## 1. Nutrition: DONE (committed 1 Dec, Staging)

One job = one engine, both read HealthProfile:

| Warning | Where | Engine |
|---|---|---|
| Allergy, intolerance, veg/jain diet, restriction, avoid list, medicine-food (warfarin + greens, statin + grapefruit, alcohol), gout, celiac | `profileAlerts` | `modules/health-profile/services/activityGuard/foodRules.js` |
| Carbs, sugar, GI, sodium, fat, potassium by condition | `warnings` | `services/foodDb/mealWarnings.js` (numbers only) |

- `mealWarnings.profileFromHealthProfile(hp)`: reads HealthProfile directly (drug allergy skipped, resolved condition / stopped medicine skipped).
- Scan (`foodScan.resolveMeal`) gets `healthProfile`; dishes now carry Food DB `dietType` + `tags`; `foodRules.analyzeDish` uses Food DB allergens / diet type / Jain tags.
- Flutter confirmed it shows `profileAlerts`.
- Tests: `tests/mealWarningsHealthProfile.test.js`, `tests/mealWarnings.test.js`, `tests/foodScan.test.js`.

Nutrition pending:
1. Staging check: test user like "Amish" (peanut allergy, lactose intolerance, type 2 diabetes, Jain) + one old user: scan peanut chikki, chai, gulab jamun, aloo sabzi; each warning exactly once, in the right list.
2. Optional: pass dish aliases to foodRules ("brinjal" avoid -> "Baingan Bharta").
3. Step 2: manual meal log `warnings` is taken from the app (`req.body.warnings`); server should build it.

## 0. Status (3 Dec) — START HERE

| Module | State |
|---|---|
| Goals, Insights, Completeness, Nutrition | done, committed |
| Exercise (section 2), Sleep (3), Water (4), Supplements (5) | done, tests pass, **NOT committed yet** |
| Pregnancy / breastfeeding (6) | **on hold: decide with management first** |
| Diet plan, Vitals | not started |

Full suite on 3 Dec: 1163 pass, 5 fail (all pre-existing, see the end).
Pattern every module follows: one pure resolver `xxxTargets(hp)` in
`modules/health-profile/services/`, every screen reads it, writes only via
`ProfileWriteService`, caches cleared in its afterCommit.

Flutter must know:
- `GET /exercise/goals`: `cardioMinutesPerWeek`, `strengthMinutesPerWeek`, `minutesSource`, `isDefault`. `GET /exercise/adherence`: `targets` block.
- Sleep insight / summary: `sleepGoal` block (goal, healthy range, usual hours, shift, notes). Show "How long you sleep now" and "Sleep goal" as two fields; ask Work shift.
- `GET /nutrition/lifestyle-goals`: `waterGoalSource`, `waterNotes`; **`waterGoalMl` (and dashboard `goals.water`) can be null** (doctor's fluid limit): hide the ring, show the note.
- `GET /supplements` and `/supplements/today`: `profileAlerts` + `coach`.
- Sleep rows: `sessionCount` (slept twice today).

After the prod HealthProfile migration: remove the fallbacks to the old User-view goals (users without a HealthProfile doc).

## 3. Sleep (done, uncommitted)
- `sleepTargets(hp)`: goal (own `goals.sleepHoursPerNight`, else age band), healthy range, usual sleep (`lifestyle.sleepHours`, NOT the goal), shift, notes (sleep apnea, insomnia, sleep medicine, night shift). Same goal number as `utils/sleepGoal`.
- Night / rotating shift: insights never say "last night" / "tonight" (checker + fallback wording), prompt v11.
- Coach: "make my sleep goal 7" writes `goals.sleepHoursPerNight` (4-12 h); coach sleep line shows the age healthy range.
- Bug fixed: several sleeps on one wake-up day (nap, rotating shift) used to overwrite each other ($set); now `SleepSession.records[]` keyed by provider record id, minutes summed, score / times from the longest; re-sent record not double counted; concurrent writes retried. Tests incl. `tests/sleepDayMerge.staging.test.js` (run with `USE_STAGING_DB=true ... --test-force-exit`).

## 4. Water (done, uncommitted)
- `waterTargets(hp)`: own `goals.waterMlPerDay` wins; else EFSA drinks: man 2000, woman 1600, 4-8 y 1200, 9-13 y 1500/1700, unknown 1800; +250 moderately active, +500 very active.
- Fluid limit (same list as `HealthScoreConfig.fluidRestrictedConditions`: heart failure, CKD, dialysis, cirrhosis ...; not kidney stones): no goal of our own (`source: 'doctor_limit'`), doctor note, no hydration card, checker rejects "drink / sip / hydrate", coach never suggests drinking more.
- Replaced 5 hardcoded 2000s: score, insight, coach, dashboard, lifestyle-goals API.

## 5. Supplements (done, uncommitted)
- Already existed: 14 HealthProfile rules (`activityGuard/supplementRules.js`) on add and on AI suggestions.
- New `checkStack`: the whole active routine re-checked against the CURRENT profile on every My Stack / Today read (a medicine added later, e.g. warfarin after fish oil); coach opens once per risk.
- New: same upper-limit nutrient in 2+ products (Vitamin D / A / B6, iron, zinc, calcium, selenium; a multivitamin counts for each).
- AI suggestions also flagged when they double a nutrient the user already takes.

## 7. Health reports (3 Dec, uncommitted)
- Whose report: `reportOwnership.js` (name / age / gender; strict, asks on any doubt). `HealthReport.owner` (self / needs_confirmation / family / other). `PATCH /api/health/reports/:id/owner` `{ owner, relation?, memberName? }`. Status API sends `owner`. Only own reports feed comparison, dashboard, trends, diet plan, coach, labFindings.
- AI prompt now extracts `patientAge` / `patientGender` (was name only, so age / gender were never checked).
- **No score from reports anywhere** (user decision): AI healthScore removed from prompt / API / dashboard (`healthScores`, `healthScoreTrend` = `[]`), long-term score has no report markers (BP from Vitals stays), notifications removed: score dipped / climbed, "{marker} needs attention", retest, 3-day follow-up; score badges removed. Comparison trend = marker status changes (`improvedCount`, `worsenedCount`).
- `HealthProfile.labFindings` (`services/labFindings.js`): out-of-range markers of own reports, newest by report date, last 3 values same unit, trend; rebuilt on upload / delete / owner change. Migration: `scripts/migrateLabFindings.js` (dry run, then `--apply`).
- Do / don't (`activityGuard/labRules.js`) inside the existing guards: meal (`meal_lab`), exercise (`exercise_lab`), supplements (`sup_lab_*`), coach context line, diet plan (safety rules + condition labels). Never blocks; worsening -> important + doctor; >6 months -> retest note; no double warning when a profile condition already covers it.
- Later (user deferred): push "upload your report again" 2-3 days after the doctor follow-up date. Flutter: remove score ring; owner popup.

## 6. Pregnancy / breastfeeding — ON HOLD (discuss with management first)
No field exists today. Proposed, not built:
- Field `basic.reproductive { status: none | pregnant | breastfeeding | trying | prefer_not_to_say, dueDate? }`, asked only for female 12-55, via `ProfileWriteService`; status auto-expires after the due date (app asks to update); never logged.
- Use: supplements (high-dose Vitamin A / retinol, risky herbs: red warning, folic acid / iron fine); AI diet + supplement suggestions told what to avoid; food (alcohol, raw papaya, raw fish / egg, high caffeine); goals (warning + consent on weight loss while pregnant); exercise (contact sports, lying on the belly, heavy lifting); coach / insights never push weight loss.
- Never blocks, always "ask your doctor"; "prefer not to say" always offered.
- Questions for management: (1) only warnings, or also change calories (+330/+400 kcal breastfeeding) and water (+700 ml breastfeeding)? Recommended: warnings only (calorie changes are a clinical decision). (2) Offer "trying to conceive" (folic acid advice, wider scope)?
- Order once approved: field + write + completeness label -> supplement rules -> food / exercise / goal warnings -> calories / water if approved -> tests with a female test user + Flutter doc.

## 2. Exercise: DONE 2 Dec (uncommitted) — details below were the plan, now built

Already on HealthProfile: safety guard (log + precheck), weekly fitness goals (single writer), precautions, step goal (user's `stepsPerDay` wins; 7500 is only the age default).

Gaps:
1. Exercise target comes from 5 places (`exerciseController` adherence, `dailyHealthScoreService`, `activityAnalyticsService`, `nutritionController:996`, `ai-coach/context/targets.js`), all from `getExerciseGuidance(age, goalType)`; the user's own `goals.weeklyActiveMinutes` is ignored there, and the fitness-goals screen shows a hardcoded 150 default (`goalReader`, `goalProjection`). Same user sees 150 / 180 / 200.
2. `user_weight` cache (15 min, `exerciseController.js:95`) not cleared on weight log -> exercise calories use old weight.
3. `/adherence` falls back to old `HealthGoal`, and says "Set your fitness goal" when the profile is incomplete (should say what to fill).
4. Small: weekly adherence is week-to-date (prorated); field names `cardioMinutesPerWeek` vs `strengthMinutes`.
5. Not used anywhere: `fitness.experience`, `equipment`, `preferredExercise`, `goals.fitnessFocus` (targets), `surgeries` (safety).
6. Bug: muscle_gain sets cardio 60 / strength 120 for every age, so a youth (<=17) drops from 420 to 60 cardio.

### Fix 1 design: one resolver

```
HealthProfile (goals.weeklyActiveMinutes, goals.fitnessFocus, basic.age, targets.goalType, lifestyle.profession)
   -> exerciseTargets(hp)  (new, modules/health-profile/services/)
   -> { activeMinutesPerWeek, cardio, strength, source: 'user_goal' | 'default', notes }
   -> adherence, score, analytics, coach, fitness-goals screen (all the same number)
```

Rules, example user Amish (30, desk job, type 2 diabetes, knee pain):

- A. No own goal (default, `source: 'default'`):
  - maintain / no goal: 150 cardio + 60 strength = 210
  - weight loss: 210 + note "keep strength training"
  - weight gain: 210
  - muscle gain: 60 + 120 = 180
- B. Own goal, e.g. 200 min/week (`source: 'user_goal'`, wins everywhere), split by `fitnessFocus`:
  - muscle: 67 / 133
  - endurance: 150 / 50
  - flexibility / general / empty: formula ratio 150:60 -> 143 / 57
- C. Own goal below the guideline (e.g. 60): stays 60, plus note "WHO recommends at least 150 min/week"; never blocked.
- D. Age defaults:
  - <=17: 420 + 90
  - 18-64: 150 + 60
  - 65+: 150 + 90 + balance note
  - Fix: no muscle_gain override for youth.
- E. Conditions never change minutes; they add safety notes:
  - diabetes: no empty-stomach exercise on insulin / sulfonylureas, keep a sugar source
  - knee pain (limitations): avoid high impact
  - desk job: hourly movement breaks
  - 65+ / disability: extra precautions

How HealthProfile works here: user edits goal / focus / age -> `ProfileWriteService` (single writer) -> every screen calls `exerciseTargets(hp)` -> new number everywhere from the next request; no copies to sync.

Open question for the user: the fitness-goals screen default changes from the hardcoded 150 to the formula value (e.g. 210 or 180). Recommended: yes.

Then, in order: fix 1 (resolver + 5 callers + goals screen default + tests + staging check with Abhiraj and a new user), weight cache, adherence source/message, `fitnessFocus` / `experience`, `surgeries` in safety.

## Known unrelated test failures (pre-existing, fail without these changes)
4 vault storage tests, `shopifyOfferRules` "D: live paid plan -> pending", `wearableScoreDedup.staging`.
