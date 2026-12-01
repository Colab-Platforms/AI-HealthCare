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

## 2. Exercise: AUDIT DONE, FIX 1 NOT STARTED (waiting for user OK on rules below)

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
