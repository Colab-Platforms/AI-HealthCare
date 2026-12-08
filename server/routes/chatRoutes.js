const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Anthropic = require('@anthropic-ai/sdk');
const { protect } = require('../middleware/auth');
const { aiLimiter } = require('../middleware/rateLimit');
const { requireFeature } = require('../middleware/subscriptionAccess');
const { requireHealthConsent } = require('../middleware/consentAccess');
const User = require('../models/User');
const HealthMetric = require('../models/HealthMetric');
const FoodLog = require('../models/FoodLog');
const PersonalizedDietPlan = require('../models/PersonalizedDietPlan');
const HealthReport = require('../models/HealthReport');
const HeartRateDailySummary = require('../models/HeartRateDailySummary');
const BloodOxygenSample = require('../models/BloodOxygenSample');
const BodyCompositionSample = require('../models/BodyCompositionSample');
const { buildDashboardData } = require('../controllers/healthController');
const cache = require('../utils/cache');
const { userKeys } = require('../utils/cacheKeys');
const { getSleepGoal } = require('../utils/sleepGoal');
const { getStepGoal } = require('../utils/stepGoal');
const { buildAlcoholContextForAI, buildSmokeContextForAI } = require('../utils/alcoholLog');
const UsageLog = require('../models/UsageLog');
const { handleCoachV2, parseConfirm } = require('../modules/ai-coach/chatHandler');
const { COACH_NAME } = require('../modules/ai-coach/config');
const { withProfile } = require('../modules/health-profile/services/profileReadService'); // health facts from HealthProfile (only source)

// Caps so a heavy user's history can't silently balloon the prompt.
const MAX_LISTED_ITEMS = 8;
function joinCapped(arr, formatter = (x) => x) {
  if (!arr || arr.length === 0) return '';
  const shown = arr.slice(0, MAX_LISTED_ITEMS).map(formatter).join(', ');
  const extra = arr.length - MAX_LISTED_ITEMS;
  return extra > 0 ? `${shown} (+${extra} more)` : shown;
}

// AI Chat endpoint - Requires authentication for personalized context
router.post('/chat', protect, requireHealthConsent, aiLimiter, requireFeature('aiHealthCoach'), async (req, res) => {
  try {
    let { query } = req.body;
    const { conversationHistory } = req.body;
    const user = req.user;

    // The coach card's button (8 Dec): { confirm: { id, answer: 'yes' | 'no' } }.
    // A malformed one is refused here; the query can then be just the label shown.
    const confirm = parseConfirm(req.body);
    if (!confirm.ok) {
      return res.status(400).json({ success: false, message: 'confirm must be { id, answer: "yes" | "no" }' });
    }
    if (confirm.confirm && (!query || !String(query).trim())) {
      query = confirm.confirm.answer === 'yes' ? 'Yes' : 'No';
      req.body.query = query;
    } else if (!query || query.trim().length === 0) {
      return res.status(400).json({ success: false, message: 'Query is required' });
    }

    // SSE headers — from this point all responses stream
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.flushHeaders();

    const sendToken = (t) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ token: t })}\n\n`);
        // Critical: flush after each token to ensure immediate transmission
        if (res.flush) res.flush();
      }
    };
    const finishStream = () => {
      if (!res.writableEnded) {
        res.write('data: [DONE]\n\n');
        if (res.flush) res.flush();
        res.end();
      }
    };
    const fallbackStream = (text) => {
      text.split(/(\s+)/).forEach(t => {
        sendToken(t);
      });
      finishStream();
    };

    // AI Coach V2 (AI_COACH_V2=true). Same SSE format; returns false when off
    // or when it fails before sending anything, and the chat below runs as before.
    const sendEvent = (event) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
        if (res.flush) res.flush();
      }
    };
    if (await handleCoachV2({ req, sendToken, sendEvent, finishStream })) return;

    // Static role/formatting instructions — identical for every user and every
    // request, so this is marked as its own cache_control block below. That
    // turns it into an Anthropic prompt-cache hit across the whole app instead
    // of being billed as fresh input tokens on every single message.
    const staticInstructions = `You are a knowledgeable and empathetic healthcare AI assistant named ${COACH_NAME}, the take.health health coach.

Your role is to:
1. Provide accurate, evidence-based health and nutrition information.
2. Answer questions about their diet, exercise, and medical reports.
3. Offer highly personalized recommendations based on the User Context provided below.
4. If they ask about their own health, refer to their specific conditions or goals mentioned in the context.
5. Always remind users that you are an AI assistant and they should consult healthcare professionals for medical decisions.
6. Be supportive, concise, and professional.

ANSWER ONLY WHAT WAS ASKED - Follow these strictly:
- Reply to exactly what the user's latest message asks, nothing more. Match the length to the question: a greeting or small talk gets 1-2 short sentences; a simple factual question gets 2-4 sentences; only a complex request (a plan, a detailed explanation, a report review) may go longer, and even then stay under about 150 words.
- The User Context, logs and reports below are background reference only. Do NOT recite, summarize or list them (steps, water, sleep, calories, report results) unless the user's question is about that data.
- Never bring up lab results, abnormal values or medical concerns unprompted. Mention them only when they directly answer the question asked. Never open a conversation with a health status recap.
- For a greeting like "hi", just greet the user by first name and ask how you can help. Do not introduce yourself at length and do not list what you can do.
- Do not add unrequested extras: no follow-up lists, no extra tips, no repeated disclaimers. Add the "consult a healthcare professional" reminder only when giving medical advice, and keep it to one short sentence.
- Ask at most one short clarifying question if the request is unclear.

IMPORTANT FORMATTING RULES - Follow these strictly:
- Do NOT use markdown formatting like ** for bold, ## for headers, or __ for underline.
- Use plain text only.
- Use bullet points with the bullet character or numbered lists for organized information.
- Keep responses clean, readable, and well-structured with clear line breaks.
- Do not use excessive exclamation marks, random special characters, or technical jargon.
- Write in a warm, conversational yet professional tone.
- Structure long answers with clear sections using simple labels followed by a colon.
- Never refer to yourself as TakeHealth. Your name is ${COACH_NAME}.`;

    // Prepare per-user dynamic context
    const profile = user.profile || {};
    const lifestyle = profile.lifestyle || {};
    const medical = profile.medicalHistory || {};
    // Goal targets from HealthGoal (User.nutritionGoal removed 26 Nov).
    const goals = (await require('../services/healthGoalService').getNutritionGoal(user._id)) || {};

    let dynamicContext = `User Context:
- Name: ${user.name}
- Profile: Age ${profile.age || 'N/A'}, Gender ${profile.gender || 'N/A'}, BMI ${user.healthMetrics?.bmi || 'N/A'}
- Medical History: ${joinCapped(medical.conditions) || 'None reported'}
- Chronic Conditions: ${joinCapped(profile.chronicConditions) || 'None reported'}
- Diabetic: ${(profile.isDiabetic === 'yes' || (medical.conditions && medical.conditions.some(c => c.toLowerCase().includes('diabet')))) ? 'Yes' : 'No'}
- Current Medications: ${joinCapped(medical.currentMedications) || 'None reported'}
- Lifestyle: Smoker: ${lifestyle.smoker ? 'Yes' : 'No'} (${lifestyle.smokingFrequency || 'N/A'}), Alcohol: ${lifestyle.alcohol ? 'Yes' : 'No'} (${lifestyle.alcoholFrequency || 'N/A'}), Stress: ${lifestyle.stressLevel || 'N/A'}, Sleep: ${lifestyle.sleepHours || 'N/A'} hours
- Fitness Goals: ${goals.goal || 'General health improvement'} (Target: ${goals.targetWeight || 'N/A'} kg)`;

    let processedQuery = query;

    const isDiabetic = profile.isDiabetic === 'yes' ||
                       (medical.conditions && medical.conditions.some(c => c.toLowerCase().includes('diabet')));

    let recentVitalsContext = '';
    let recentDietContext = '';
    let lastMealContext = '';
    let activityContext = '';
    let dietPlanContext = '';
    let behaviorContext = '';
    let reportContext = '';
    let wearableVitalsContext = '';

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    try {
      const objectId = new mongoose.Types.ObjectId(String(user._id));
      let [
        userLogs, recentMetrics, dashboardCache, todaysAgg, lastMeal, activePlan, latestReports,
        latestHeartRate, latestSpo2, latestBodyComp,
      ] = await Promise.all([
        User.findById(user._id).select('alcoholLog smokeLog profile.lifestyle').lean().then(withProfile),
        HealthMetric.find({ userId: user._id }).sort({ recordedAt: -1 }).limit(10).lean(),
        cache.get(`dashboard:${user._id}`),
        // Totals and a capped item list computed in the DB rather than pulled
        // into Node and reduced by hand — scales with indexing, not memory.
        FoodLog.aggregate([
          { $match: { userId: objectId, timestamp: { $gte: startOfDay } } },
          { $facet: {
              totals: [{ $group: {
                _id: null,
                totalCal: { $sum: '$totalNutrition.calories' },
                totalCarb: { $sum: '$totalNutrition.carbs' },
                totalProtein: { $sum: '$totalNutrition.protein' },
                totalFat: { $sum: '$totalNutrition.fats' },
              } }],
              items: [
                { $unwind: { path: '$foodItems', preserveNullAndEmptyArrays: true } },
                { $limit: MAX_LISTED_ITEMS },
                { $project: { _id: 0, name: '$foodItems.name', quantity: '$foodItems.quantity' } }
              ]
            }
          }
        ]),
        // The single most recently logged meal, regardless of which day it
        // fell on — answers "what was my last meal" even if it was yesterday.
        FoodLog.findOne({ userId: user._id }).sort({ timestamp: -1 }).lean(),
        PersonalizedDietPlan.findOne({ userId: user._id, isActive: true })
          .select('dailyCalorieTarget macroTargets mealPlan.breakfast mealPlan.lunch mealPlan.dinner mealPlan.midMorningSnack mealPlan.eveningSnack')
          .lean(),
        // Fetched by the server (not forwarded by the client on every
        // message) and cached briefly, so repeated turns in a conversation
        // don't re-pay for report tokens or a DB round trip each time.
        cache.getOrSet(userKeys(user._id).chatReports, async () => {
          const reports = await HealthReport.find({ user: user._id, status: 'completed' })
            .sort({ reportDate: -1, createdAt: -1 })
            .limit(3)
            .select('reportType reportDate aiAnalysis.summary aiAnalysis.doctorSummary aiAnalysis.metrics')
            .lean();
          return { reports };
        }, 300),
        HeartRateDailySummary.findOne({ user: user._id }).sort({ date: -1 }).lean(),
        BloodOxygenSample.findOne({ user: user._id }).sort({ timestamp: -1 }).lean(),
        BodyCompositionSample.findOne({ user: user._id }).sort({ timestamp: -1 }).lean(),
      ]);

      // The dashboard cache is only warm if the user opened the dashboard
      // recently (5 min TTL) — rebuild it from source rather than showing the
      // chat bot a fake "everything is 0" activity log when it's simply cold.
      if (!dashboardCache) {
        try {
          dashboardCache = await buildDashboardData(user, String(user._id), `dashboard:${user._id}`);
        } catch (e) {
          console.error('Chat context: dashboard rebuild failed:', e.message);
        }
      }

      if (userLogs) {
        behaviorContext = `\n[Behavior Trackers]\n- ${buildAlcoholContextForAI(userLogs.alcoholLog, userLogs.profile?.lifestyle || lifestyle)}\n- ${buildSmokeContextForAI(userLogs.smokeLog)}`;
      }

      if (recentMetrics?.length > 0) {
        recentVitalsContext = `\n[Recent Logged Vitals/Health Metrics]\n` + recentMetrics.map(m => `- ${m.type}: ${m.value} ${m.unit} on ${m.recordedAt ? new Date(m.recordedAt).toLocaleDateString() : 'recent'}`).join('\n');
      }

      const freshLifestyle = userLogs?.profile?.lifestyle || lifestyle;
      const goalsFromProfile = goals;
      const dashGoals = dashboardCache?.goals || {
        steps: getStepGoal({ profile: { age: profile.age, lifestyle: freshLifestyle } }).goalSteps,
        sleep: getSleepGoal({ profile: { age: profile.age, lifestyle: freshLifestyle } }).goalHours,
        water: freshLifestyle.waterGoalMl || 2000,
        calories: goalsFromProfile.calorieGoal || 2100,
        protein: goalsFromProfile.proteinGoal || 150,
        carbs: goalsFromProfile.carbsGoal || 200,
        fats: goalsFromProfile.fatGoal || 65,
      };

      if (dashboardCache) {
        const waterToday = dashboardCache.history?.[dashboardCache.history.length - 1]?.water ?? 0;
        activityContext = `\n[Today's Activity Log & Progress]\n- Steps: ${dashboardCache.stepsToday ?? 0}/${dashGoals.steps} steps\n- Water: ${waterToday}/${dashGoals.water} ml\n- Sleep: ${dashboardCache.sleepToday ?? 0}/${dashGoals.sleep} hours\n- Wearable connected: ${dashboardCache.hasWearableConnected ? 'Yes' : 'No'}`;
      } else {
        activityContext = `\n[Today's Activity Log & Progress]\n(Could not load today's steps/water/sleep — treat as unknown, do not assume zero)`;
      }

      const totals = todaysAgg?.[0]?.totals?.[0];
      if (totals) {
        const items = (todaysAgg[0].items || []).map(fi => `${fi.quantity || ''} ${fi.name}`.trim());
        const consumedCal = Math.round(totals.totalCal || 0);
        const remaining = dashGoals.calories - consumedCal;
        recentDietContext = `\n[Today's Nutrition Consumed]\n- Calories: ${consumedCal} kcal\n- Carbs: ${Math.round(totals.totalCarb || 0)}g, Protein: ${Math.round(totals.totalProtein || 0)}g, Fats: ${Math.round(totals.totalFat || 0)}g\n- Foods Consumed Today: ${items.join(', ') || 'None logged yet'}\n- Daily Calorie Goal: ${dashGoals.calories} kcal\n- Calories Remaining Today: ${remaining} kcal${remaining < 0 ? ' (goal already exceeded)' : ''}\n- Daily Macro Goals -> Protein: ${dashGoals.protein}g, Carbs: ${dashGoals.carbs}g, Fats: ${dashGoals.fats}g`;
      } else {
        recentDietContext = `\n[Today's Nutrition Consumed]\n- Nothing logged yet today\n- Daily Calorie Goal: ${dashGoals.calories} kcal\n- Calories Remaining Today: ${dashGoals.calories} kcal\n- Daily Macro Goals -> Protein: ${dashGoals.protein}g, Carbs: ${dashGoals.carbs}g, Fats: ${dashGoals.fats}g`;
      }

      if (lastMeal) {
        const mealTimestamp = lastMeal.timestamp ? new Date(lastMeal.timestamp) : null;
        const mealDate = mealTimestamp ? mealTimestamp.toLocaleString() : 'unknown time';
        const isFromToday = mealTimestamp && mealTimestamp >= startOfDay;
        const recencyFlag = isFromToday
          ? "TODAY — this IS part of today's eaten total above"
          : `NOT today (${Math.max(1, Math.round((startOfDay - mealTimestamp) / 86400000))} day(s) ago) — do NOT describe this as eaten today or count it in today's totals`;
        const originNote = lastMeal.source === 'meal_plan'
          ? ' [added from a diet-plan suggestion the user chose to log — it IS a real logged meal, not a pending recommendation]'
          : '';
        const itemNames = joinCapped(lastMeal.foodItems, fi => `${fi.quantity || ''} ${fi.name}`.trim());
        lastMealContext = `\n[User's Last Logged Meal — most recently logged meal in their history, may be from a previous day]\n- When: ${mealDate} — ${recencyFlag}${originNote}\n- Meal type: ${lastMeal.mealType || 'meal'}\n- Items: ${itemNames || 'N/A'}\n- Calories: ${Math.round(lastMeal.totalNutrition?.calories || 0)} kcal, Carbs: ${Math.round(lastMeal.totalNutrition?.carbs || 0)}g, Protein: ${Math.round(lastMeal.totalNutrition?.protein || 0)}g, Fats: ${Math.round(lastMeal.totalNutrition?.fats || 0)}g${lastMeal.healthScore != null ? `\n- Health Score: ${lastMeal.healthScore}/100` : ''}${lastMeal.healthBenefitsSummary ? `\n- Summary: ${lastMeal.healthBenefitsSummary}` : ''}${lastMeal.warnings?.length ? `\n- Warnings: ${joinCapped(lastMeal.warnings)}` : ''}\n\nIMPORTANT: A "logged meal" here means the user (or the app on their explicit action) actually recorded eating it. It is never the same as a diet-plan recommendation the user hasn't logged — never call an unlogged suggestion from [Current Assigned Diet Plan] a "logged meal."`;
      }

      if (activePlan?.dailyCalorieTarget || activePlan?.mealPlan) {
        const macros = activePlan.macroTargets || {};
        const firstOf = (slot) => activePlan.mealPlan?.[slot]?.[0];
        const slotLine = (label, slot) => {
          const m = firstOf(slot);
          return m ? `- ${label}: ${m.name}${m.calories ? ` (${Math.round(m.calories)} kcal)` : ''}` : '';
        };
        const recommended = [
          slotLine('Breakfast', 'breakfast'),
          slotLine('Mid-morning snack', 'midMorningSnack'),
          slotLine('Lunch', 'lunch'),
          slotLine('Evening snack', 'eveningSnack'),
          slotLine('Dinner', 'dinner'),
        ].filter(Boolean).join('\n');
        dietPlanContext = `\n[Current Assigned Diet Plan]\n- Target Calories: ${activePlan.dailyCalorieTarget || 'N/A'} kcal\n- Target Macros -> C: ${macros.carbs || 0}g, P: ${macros.protein || 0}g, F: ${macros.fats || 0}g${recommended ? `\n- Recommended Meals Today:\n${recommended}` : ''}`;
      }

      const wearableLines = [];
      if (latestHeartRate) {
        const d = latestHeartRate.date ? new Date(latestHeartRate.date).toLocaleDateString() : 'recent';
        wearableLines.push(`- Heart Rate (${d}): avg ${latestHeartRate.avgBpm || 'N/A'} bpm, min ${latestHeartRate.min?.value ?? 'N/A'} bpm, max ${latestHeartRate.max?.value ?? 'N/A'} bpm${latestHeartRate.restingBpm?.value != null ? `, resting ${latestHeartRate.restingBpm.value} bpm` : ''}`);
      }
      if (latestSpo2) {
        wearableLines.push(`- Blood Oxygen (SpO2): ${latestSpo2.percentage}% on ${new Date(latestSpo2.timestamp).toLocaleString()}`);
      }
      if (latestBodyComp) {
        const parts = [];
        if (latestBodyComp.weightKg != null) parts.push(`Weight ${latestBodyComp.weightKg} kg`);
        if (latestBodyComp.bodyFatPercentage != null) parts.push(`Body Fat ${latestBodyComp.bodyFatPercentage}%`);
        if (latestBodyComp.bmi != null) parts.push(`BMI ${latestBodyComp.bmi}`);
        if (latestBodyComp.leanBodyMassKg != null) parts.push(`Lean Mass ${latestBodyComp.leanBodyMassKg} kg`);
        if (parts.length) wearableLines.push(`- Body Composition (${new Date(latestBodyComp.timestamp).toLocaleDateString()}): ${parts.join(', ')}`);
      }
      if (wearableLines.length) {
        wearableVitalsContext = `\n[Latest Wearable/Device Vitals]\n${wearableLines.join('\n')}`;
      }

      const reports = latestReports?.reports || [];
      if (reports.length > 0) {
        const formatted = reports.map(report => {
          const date = report.reportDate ? new Date(report.reportDate).toLocaleDateString() : 'unknown date';
          const summary = report.aiAnalysis?.summary || report.aiAnalysis?.doctorSummary || 'No analysis';
          let metricLines = '';
          if (report.aiAnalysis?.metrics && typeof report.aiAnalysis.metrics === 'object') {
            metricLines = Object.entries(report.aiAnalysis.metrics).map(([name, m]) => {
              const val = m?.value ?? m?.result ?? '';
              const unit = m?.unit ?? '';
              const range = m?.normalRange ?? 'N/A';
              const status = m?.status ?? '';
              return `    • ${name}: ${val} ${unit} (Normal: ${range}) [${status}]`;
            }).join('\n');
          }
          return `Report: ${report.reportType || 'Health Report'} (${date})\nSummary: ${summary}\nMetrics:\n${metricLines || '    (no metrics)'}`;
        }).join('\n\n---\n\n');

        reportContext = `\n\n=== USER'S MOST RECENT HEALTH REPORTS (newest first) ===\n${formatted}\n\nSOURCE CITATION RULES (MANDATORY):
When you reference any specific metric value from the user's reports above, you MUST cite it using this exact format at the end of the sentence: [ref: MetricName — value unit]
Examples:
- "Your hemoglobin is low [ref: Hemoglobin — 9.2 g/dL]"
- "Your fasting glucose is in the normal range [ref: Fasting Glucose — 95 mg/dL]"
- Only cite metrics you actually found in the reports above.
- Do NOT cite if you are speaking generally without referencing their specific value.
- Cite only when the user actually asks about, or your answer needs, a specific report value.`;
      }
    } catch (err) {
      console.error("Error fetching comprehensive context for AI Coach:", err);
    }

    // Universal real-time context injection for all users
    dynamicContext += `${reportContext}

REAL-TIME USER LOGS & PLANS
Below is the user's latest logged health vitals, active health tabs, nutrition limits, and daily progress:
${recentVitalsContext}
${wearableVitalsContext}
${activityContext}
${dietPlanContext}
${recentDietContext}
${lastMealContext}
${behaviorContext}

Crucial Instruction: Use the real-time activity, nutrition, diet plan and behavior tracker values above ONLY when they are relevant to what the user asked; never list them otherwise. For alcohol, reference only the user's logged patterns — no medical advice, diagnoses, or treatment claims. Use reflective, non-judgmental language.`;

    if (isDiabetic) {
      dynamicContext += `\n\nSPECIAL ABILITY: SMART GLYCEMIC RESPONSE PREDICTOR + MEAL COACH
Since the user is diabetic, you must act as a "Personal Diabetic Coach in their pocket" anytime food or eating is mentioned.
If the user inputs or describes a meal (e.g. "2 roti + dal", "I am about to eat a banana"), you MUST predict their glycemic response BEFORE they eat it. Consider what they have already eaten today and their recent glucose logs when forming your prediction.
Structure your response exactly like this template:

⚠️ This may spike your sugar to ~[Estimated mg/dL based on typical glycemic index/load, their history, and today's total carbs]
⏰ Time to peak: [Estimated time, e.g. 1-2 hours]
👉 [Suggest better alternatives or safe portion size, e.g., "Reduce rice by 50% OR add a large bowl of cucumber salad"]
✅ [A specific post-meal lifestyle tip, e.g., "Add 10 min walk 30 mins after eating"]

Make the meal feedback immediate, clear, highly actionable, and always use these emojis to act as a daily decision-making assistant. Use realistic estimations based on standard clinical knowledge for diabetes.`;
    }

    // Build messages array
    const messages = [];

    if (conversationHistory && Array.isArray(conversationHistory)) {
      conversationHistory.slice(-6).forEach(msg => {
        if (msg.role && msg.content && !msg.content.includes('Hello')) {
          messages.push({
            role: msg.role === 'user' ? 'user' : 'assistant',
            content: msg.content
          });
        }
      });
    }

    messages.push({ role: 'user', content: processedQuery });

    const anthropicKey = process.env.ANTHROPIC_API_KEY;
    if (anthropicKey?.startsWith('sk-ant')) {
      const AI_MODEL = 'claude-sonnet-4-6';
      const startTime = Date.now();
      try {
        const client = new Anthropic({ apiKey: anthropicKey });
        const stream = client.messages.stream({
          model: AI_MODEL,
          // Two cache breakpoints: the static block is byte-identical across
          // every user and request (cross-user cache hits); the dynamic block
          // is identical across turns of the same conversation (cache hits on
          // message 2+ of a session), since it only changes when the user's
          // underlying data changes.
          system: [
            { type: 'text', text: staticInstructions, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: dynamicContext, cache_control: { type: 'ephemeral' } }
          ],
          messages,
          temperature: 0.5,
          max_tokens: 700
        });

        req.on('close', () => stream.abort());

        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
            sendToken(event.delta.text);
            await new Promise(resolve => setImmediate(resolve));
          }
        }

        // Log usage after stream fully completes
        const finalMsg = await stream.finalMessage();
        const usage = finalMsg.usage || {};
        UsageLog.create({
          userId:           user._id,
          feature:          'ai_chat',
          model:            AI_MODEL,
          inputTokens:      usage.input_tokens               || 0,
          outputTokens:     usage.output_tokens              || 0,
          cacheReadTokens:  usage.cache_read_input_tokens    || 0,
          cacheWriteTokens: usage.cache_creation_input_tokens || 0,
          durationMs:       Date.now() - startTime,
          status:           'success',
        }).catch(e => console.error('UsageLog save failed:', e.message));

        finishStream();
        return;
      } catch (err) {
        if (err.name !== 'APIUserAbortError') {
          console.error('Anthropic streaming failed:', err.message);
          UsageLog.create({
            userId:      user._id,
            feature:     'ai_chat',
            model:       AI_MODEL,
            durationMs:  Date.now() - startTime,
            status:      'error',
            errorMessage: err.message?.substring(0, 300),
          }).catch(() => {});
        }
        // Fall through to fallback
      }
    }

    fallbackStream(generateIntelligentResponse(processedQuery, user.name));

  } catch (error) {
    console.error('AI Chat error:', error.message);
    if (!res.writableEnded) {
      const fallbackText = generateIntelligentResponse(req.body.query, req.user?.name || 'there');
      fallbackText.split(/(\s+)/).forEach((t) => res.write(`data: ${JSON.stringify({ token: t })}\n\n`));
      res.write('data: [DONE]\n\n');
      res.end();
    }
  }
});

// Intelligent fallback response generator
function generateIntelligentResponse(query, userName = 'there') {
  const lowerQuery = query.toLowerCase();

  // Greeting
  if (lowerQuery.includes('hello') || lowerQuery.includes('hi ') || lowerQuery === 'hi') {
    return `Hello ${userName}! I'm ${COACH_NAME}, your take.health coach. How can I help you with your health or nutrition goals today?`;
  }

  // Health metrics and lab values
  if (lowerQuery.includes('vitamin d') || lowerQuery.includes('vitamin-d')) {
    return `Vitamin D Information

Vitamin D is essential for bone health, immune function, and overall wellbeing.

Normal Range: 30-100 ng/mL
• Deficient: Less than 20 ng/mL
• Insufficient: 20-30 ng/mL
• Optimal: 30-100 ng/mL

If Your Levels Are Low:
• Get 15-20 minutes of morning sunlight daily
• Eat fatty fish (salmon, mackerel), egg yolks, fortified milk
• Consider supplements (consult your doctor for dosage)

Symptoms of Deficiency:
• Fatigue and tiredness
• Bone pain or muscle weakness
• Frequent infections
• Mood changes or depression

Important: Always consult with your healthcare provider for personalized advice and treatment.`;
  }

  if (lowerQuery.includes('iron') || lowerQuery.includes('hemoglobin') || lowerQuery.includes('anemia')) {
    return `Iron and Hemoglobin Information

Iron is crucial for producing hemoglobin, which carries oxygen in your blood.

Normal Ranges:
• Hemoglobin: 12-17 g/dL (varies by age/gender)
• Iron: 60-170 mcg/dL
• Ferritin: 12-300 ng/mL

To Increase Iron Levels:
• Eat iron-rich foods: red meat, chicken, fish, spinach, dal, beans
• Pair with Vitamin C: citrus fruits, tomatoes, bell peppers
• Avoid tea/coffee with meals (reduces absorption)
• Cook in iron utensils

Symptoms of Low Iron:
• Extreme fatigue
• Pale skin
• Shortness of breath
• Cold hands and feet
• Dizziness or headaches

Important: Consult your doctor before taking iron supplements as too much iron can be harmful.`;
  }

  if (lowerQuery.includes('vitamin b12') || lowerQuery.includes('b12')) {
    return `Vitamin B12 Information

B12 is essential for nerve function, red blood cell formation, and DNA synthesis.

Normal Range: 200-900 pg/mL
• Deficient: Less than 200 pg/mL
• Borderline: 200-300 pg/mL

Food Sources:
• Eggs, milk, yogurt, cheese
• Fish (salmon, tuna)
• Chicken and meat
• Fortified cereals

Symptoms of Deficiency:
• Fatigue and weakness
• Tingling in hands/feet
• Memory problems
• Mood changes

Note: Vegetarians and vegans are at higher risk and may need supplements.

Important: Consult your healthcare provider for proper diagnosis and treatment.`;
  }

  if (lowerQuery.includes('thyroid') || lowerQuery.includes('tsh') || lowerQuery.includes('t3') || lowerQuery.includes('t4')) {
    return `Thyroid Function Information

The thyroid gland regulates metabolism, energy, and body temperature.

Normal Ranges:
• TSH: 0.4-4.0 mIU/L
• T3: 80-200 ng/dL
• T4: 5-12 mcg/dL

High TSH (Hypothyroidism):
• Symptoms: fatigue, weight gain, cold sensitivity, dry skin
• May need thyroid hormone medication

Low TSH (Hyperthyroidism):
• Symptoms: weight loss, rapid heartbeat, anxiety, heat sensitivity
• Requires medical treatment

Lifestyle Tips:
• Eat iodine-rich foods: iodized salt, seafood
• Manage stress
• Get adequate sleep
• Exercise regularly

Important: Thyroid disorders require medical management. Consult your doctor for proper treatment.`;
  }

  if (lowerQuery.includes('sugar') || lowerQuery.includes('glucose') || lowerQuery.includes('diabetes') || lowerQuery.includes('hba1c')) {
    return `Blood Sugar and Diabetes Information

Normal Ranges:
• Fasting glucose: 70-100 mg/dL
• Post-meal (2 hours): Less than 140 mg/dL
• HbA1c: Less than 5.7% (normal), 5.7-6.4% (prediabetes), 6.5% or above (diabetes)

To Manage Blood Sugar:
• Eat balanced meals with fiber, protein, and healthy fats
• Limit refined carbs and sugary foods
• Exercise regularly (30 min daily)
• Maintain healthy weight
• Stay hydrated

Good Foods:
• Whole grains, dal, beans
• Vegetables (especially leafy greens)
• Nuts and seeds
• Lean proteins

Foods to Limit:
• White rice, white bread
• Sugary drinks and sweets
• Fried foods
• Processed snacks

Important: If you have diabetes or prediabetes, work closely with your doctor for proper management.`;
  }

  if (lowerQuery.includes('cholesterol') || lowerQuery.includes('lipid') || lowerQuery.includes('hdl') || lowerQuery.includes('ldl')) {
    return `Cholesterol and Lipid Profile Information

Normal Ranges:
• Total Cholesterol: Less than 200 mg/dL
• LDL (bad cholesterol): Less than 100 mg/dL
• HDL (good cholesterol): More than 40 mg/dL (men), More than 50 mg/dL (women)
• Triglycerides: Less than 150 mg/dL

To Improve Cholesterol:
• Eat more fiber: oats, beans, fruits, vegetables
• Choose healthy fats: nuts, olive oil, fish
• Limit saturated fats: red meat, butter, cheese
• Avoid trans fats: fried foods, packaged snacks
• Exercise regularly
• Maintain healthy weight

Heart-Healthy Foods:
• Oats, barley, whole grains
• Fatty fish (salmon, mackerel)
• Nuts (almonds, walnuts)
• Fruits and vegetables
• Olive oil

Important: High cholesterol increases heart disease risk. Consult your doctor for personalized treatment.`;
  }

  if (lowerQuery.includes('diet') || lowerQuery.includes('food') || lowerQuery.includes('meal') || lowerQuery.includes('eat')) {
    return `Healthy Diet Guidelines

Balanced Meal Components:
• 50% vegetables and fruits
• 25% whole grains (brown rice, whole wheat, oats)
• 25% proteins (dal, eggs, chicken, fish, paneer)
• Healthy fats (nuts, seeds, olive oil)

Daily Recommendations:
• 8-10 glasses of water
• 5 servings of fruits/vegetables
• 2-3 servings of protein
• 3-4 servings of whole grains
• Limit salt, sugar, and processed foods

Meal Timing:
• Breakfast: Within 1 hour of waking
• Lunch: Largest meal of the day
• Dinner: Light, 2-3 hours before bed
• Healthy snacks between meals

Indian Diet Tips:
• Include dal/legumes daily
• Eat seasonal fruits
• Use minimal oil in cooking
• Choose whole wheat over refined flour
• Include yogurt for probiotics

Important: For personalized diet plans based on your health data, check your Diet Plan page or consult a nutritionist.`;
  }

  if (lowerQuery.includes('exercise') || lowerQuery.includes('workout') || lowerQuery.includes('fitness')) {
    return `Exercise and Fitness Guidelines

Recommended Activity:
• 150 minutes moderate exercise per week
• Or 75 minutes vigorous exercise per week
• Strength training 2 days per week

Types of Exercise:
• Cardio: walking, jogging, cycling, swimming
• Strength: weights, resistance bands, bodyweight exercises
• Flexibility: yoga, stretching
• Balance: tai chi, yoga

Getting Started:
• Start slow and gradually increase
• Choose activities you enjoy
• Set realistic goals
• Stay consistent
• Listen to your body

Benefits:
• Improves heart health
• Helps manage weight
• Boosts mood and energy
• Strengthens bones and muscles
• Reduces disease risk

Important: Consult your doctor before starting a new exercise program, especially if you have health conditions.`;
  }

  if (lowerQuery.includes('weight') || lowerQuery.includes('obesity') || lowerQuery.includes('bmi')) {
    return `Weight Management Information

BMI Categories:
• Underweight: Less than 18.5
• Normal: 18.5-24.9
• Overweight: 25-29.9
• Obese: 30 or above

Healthy Weight Loss:
• Aim for 0.5-1 kg per week
• Create calorie deficit through diet and exercise
• Focus on sustainable lifestyle changes
• Do not skip meals

Tips for Weight Management:
• Eat protein with every meal
• Fill half your plate with vegetables
• Drink water before meals
• Get 7-8 hours of sleep
• Manage stress
• Track your progress

Avoid:
• Crash diets or extreme restrictions
• Skipping meals
• Processed and fried foods
• Sugary drinks
• Late-night eating

Important: Consult a healthcare provider or nutritionist for personalized weight management plans.`;
  }

  if (lowerQuery.includes('sleep') || lowerQuery.includes('insomnia') || lowerQuery.includes('tired')) {
    return `Sleep and Rest Information

Recommended Sleep:
• Adults: 7-9 hours per night
• Quality matters as much as quantity

Tips for Better Sleep:
• Maintain consistent sleep schedule
• Create dark, quiet, cool environment
• Avoid screens 1 hour before bed
• Limit caffeine after 2 PM
• Exercise regularly (but not before bed)
• Avoid heavy meals late at night

Sleep Hygiene:
• Use bed only for sleep
• Establish relaxing bedtime routine
• Try meditation or deep breathing
• Keep bedroom temperature cool
• Use comfortable mattress and pillows

Signs of Sleep Problems:
• Difficulty falling asleep
• Frequent waking during night
• Daytime fatigue
• Mood changes
• Difficulty concentrating

Important: If sleep problems persist, consult your doctor as they may indicate underlying health issues.`;
  }

  if (lowerQuery.includes('stress') || lowerQuery.includes('anxiety') || lowerQuery.includes('mental')) {
    return `Stress and Mental Health

Stress Management Techniques:
• Deep breathing exercises
• Meditation or mindfulness
• Regular physical activity
• Adequate sleep
• Social connections
• Time management
• Hobbies and relaxation

Warning Signs:
• Persistent worry or fear
• Changes in sleep or appetite
• Difficulty concentrating
• Physical symptoms (headaches, stomach issues)
• Mood swings
• Social withdrawal

Self-Care Tips:
• Practice gratitude
• Set boundaries
• Take breaks
• Connect with loved ones
• Engage in enjoyable activities
• Limit news/social media

When to Seek Help:
• Symptoms interfere with daily life
• Persistent sadness or hopelessness
• Thoughts of self-harm
• Substance use to cope

Important: Mental health is as important as physical health. Do not hesitate to seek professional help from a counselor or psychiatrist.`;
  }

  if (lowerQuery.includes('report') || lowerQuery.includes('test') || lowerQuery.includes('result')) {
    return `Understanding Your Health Reports

I can help you understand various health test results including:

• Blood Tests: CBC, lipid profile, liver function, kidney function
• Vitamin Levels: D, B12, iron, calcium
• Hormones: Thyroid (TSH, T3, T4), reproductive hormones
• Metabolic: Blood sugar, HbA1c, insulin
• Others: Uric acid, electrolytes, inflammatory markers

How to Read Reports:
• Check if values are within normal range
• Look for High or Low indicators
• Note the units of measurement
• Compare with previous results if available

What to Do:
• Share specific test names or values for detailed explanation
• Upload your report for comprehensive analysis
• Discuss results with your doctor
• Follow up on abnormal values

Important: Lab results should always be interpreted by a healthcare professional in the context of your overall health.

What specific test or value would you like me to explain?`;
  }

  if (lowerQuery.includes('symptom') || lowerQuery.includes('pain') || lowerQuery.includes('fever') || lowerQuery.includes('sick')) {
    return `About Symptoms

I can provide general information about common symptoms, but I cannot diagnose conditions.

Common Symptoms and General Guidance:

• Fever: Rest, stay hydrated, monitor temperature
• Headache: Rest, hydration, avoid triggers
• Fatigue: Ensure adequate sleep, check for deficiencies
• Pain: Note location, intensity, duration
• Digestive Issues: Monitor diet, stay hydrated

When to See a Doctor Immediately:
• High fever (above 103 F / 39.4 C)
• Severe pain
• Difficulty breathing
• Chest pain
• Sudden weakness or numbness
• Persistent vomiting
• Signs of dehydration

For Better Help:
• Describe your symptoms in detail
• Mention duration and severity
• Note any triggers or patterns
• List any medications you are taking

Important: This is general information only. For proper diagnosis and treatment, please consult a healthcare professional.

What specific symptom would you like more information about?`;
  }

  if (lowerQuery.includes('medication') || lowerQuery.includes('medicine') || lowerQuery.includes('drug')) {
    return `About Medications

Important Safety Information:

I can provide general information about medications, but I cannot:
• Prescribe medications
• Recommend specific drugs
• Advise on dosages
• Suggest stopping medications

Medication Safety Tips:
• Take as prescribed by your doctor
• Do not skip doses
• Complete full course (especially antibiotics)
• Note any side effects
• Check for drug interactions
• Store properly
• Check expiration dates

Important: Always consult your doctor or pharmacist for medication-related questions. Never start, stop, or change medications without medical advice.`;
  }

  // Default response for general queries
  return `I am ${COACH_NAME}, your take.health coach

I can help you with:

• Understanding Reports - Explain lab values and test results
• Nutrition - Healthy eating and nutritional sources
• Lifestyle - Exercise, sleep, stress management
• General Health - Information about symptoms and conditions

How to Get Better Answers:
• Be specific about your question
• Share relevant health information or report values
• Describe symptoms clearly

Important Reminder:
I provide general health information and education. For medical diagnosis, treatment, or emergencies, always consult with a qualified healthcare professional.

Hello ${userName}, how can I specifically assist you today?`;
}

module.exports = router;
