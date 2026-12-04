const axios = require('axios');
const HealthReport = require('../models/HealthReport');
const FoodLog = require('../models/FoodLog');
const User = require('../models/User');
const Doctor = require('../models/Doctor');
const HealthGoal = require('../models/HealthGoal');
const { analyzeHealthReport, chatAboutReport, chatWithReport, generateMetricInfo, generateVitalsInsights } = require('../services/aiService');
const { extractPdfText } = require('../utils/pdfExtract');
const fs = require('fs');
const NutritionSummary = require('../models/NutritionSummary');
const DailyProgress = require('../models/DailyProgress');
const cache = require('../utils/cache');
const { invalidateUserHealthCache, userKeys } = require('../utils/cacheKeys');
const { getSleepGoal } = require('../utils/sleepGoal');
const { getStepGoal } = require('../utils/stepGoal');
const cloudinary = require('../services/cloudinary');
const emailService = require('../services/emailService');
const queueService = require('../services/queueService');

const HealthMetric = require('../models/HealthMetric');
const PersonalizedDietPlan = require('../models/PersonalizedDietPlan');
const { logActivity } = require('../utils/activityLogger');
const { inferCategory } = require('../utils/reportCategory');
const { normalizeMetrics, canonicalMetricName } = require('../utils/metricNormalizer');
const {
  sanitizeAlcoholLog,
  sanitizeSession,
  toPlainAlcoholLog,
  getAlcoholSummary,
  getTodayKey,
  validateDrinkInput,
  computeUnitsFromVolume,
  DATE_KEY_RE: ALCOHOL_DATE_KEY_RE
} = require('../utils/alcoholLog');
const { DRINK_CATALOG, isValidDrinkType, getSizeDefaults } = require('../config/drinkCatalog');
const { getAlcoholAnalytics: getAlcoholAnalyticsService, AlcoholAnalyticsInputError } = require('../services/alcoholAnalyticsService');
const { reportOwnership } = require('../modules/health-profile/services/reportOwnership');
const { rebuildLabFindingsSafe } = require('../modules/health-profile/services/labFindings');
const { withProfile } = require('../modules/health-profile/services/profileReadService'); // health facts from HealthProfile (only source)

const withTimeout = (query, timeoutMs = 45000) => {
  return query.maxTimeMS(timeoutMs);
};

// Dedupe concurrent dashboard cache-misses for the same user (avoids N parallel
// DB-query bursts when a user has multiple tabs/requests hitting an expired cache)
const dashboardInFlight = new Map();

// Reports never produce a score (3 Dec): old reports still carry
// aiAnalysis.healthScore in the DB, so it is stripped from every response.
const OWN_REPORT_FILTER = { 'owner.verdict': { $nin: ['needs_confirmation', 'family', 'other'] } };
const withoutScore = (analysis) => {
  if (!analysis) return analysis;
  const { healthScore, ...rest } = analysis.toObject ? analysis.toObject() : analysis;
  return rest;
};
const isOwnReport = (report) => !report?.owner?.verdict || report.owner.verdict === 'self';

// Pure name / age / gender check on what the analysis already extracted: no AI
// call, ~0.01 ms. A user who already said "mine" on a re-analysis keeps it.
// What the report AI may know about the person: age, gender, active
// conditions, active medicines from HealthProfile. No name. null when there is
// no profile or it can't be read (the analysis then runs without it).
async function reportPatientContext(userId) {
  try {
    const hp = await require('../modules/health-profile/models/HealthProfile')
      .findOne({ user: userId }).select('basic conditions medications').lean();
    if (!hp) return null;
    const { ageFrom } = require('../modules/health-profile/services/profileFacts');
    const names = (list, pick) => (list?.items || []).filter(pick).map((i) => String(i.name || '').trim()).filter(Boolean).slice(0, 10);
    return {
      age: ageFrom(hp.basic),
      gender: hp.basic?.gender || null,
      conditions: names(hp.conditions, (c) => c.status !== 'resolved'),
      medicines: names(hp.medications, (m) => m.active !== false),
    };
  } catch (err) {
    console.error(`[BG] patient context unavailable for ${userId}: ${err.message}`);
    return null;
  }
}

// Values the AI may have misread (labValueCheck). The jump check compares with
// the user's earlier OWN reports only. Answers already given (re-analysis)
// stay. Never throws: a failed check leaves the values unchecked, as before.
async function checkReportValues(userId, report, extractedText) {
  try {
    const { checkValues } = require('../modules/health-profile/services/labValueCheck');
    const previous = new Map();
    if (isOwnReport(report)) {
      const earlier = await HealthReport.find({
        user: userId, _id: { $ne: report._id }, status: 'completed', ...OWN_REPORT_FILTER,
      }).sort({ reportDate: -1, createdAt: -1 }).limit(10).select('aiAnalysis.metrics valueChecks').lean();
      for (const r of earlier) {
        const suspect = new Set((r.valueChecks || []).filter((c) => c.status === 'suspect').map((c) => c.key));
        for (const [name, m] of Object.entries(r.aiAnalysis?.metrics || {})) {
          const key = canonicalMetricName(name);
          const value = Number(String(m?.value ?? '').replace(/,/g, ''));
          if (key && !suspect.has(key) && !previous.has(key) && Number.isFinite(value)) previous.set(key, { value, unit: m?.unit || '' });
        }
      }
    }
    const answered = (report.valueChecks || []).filter((c) => c.status !== 'suspect');
    // Re-analysis: a value the user corrected wins over the AI's new reading.
    for (const c of answered) {
      const m = c.status === 'corrected' && report.aiAnalysis?.metrics?.[c.name];
      if (m) m.value = c.correctedValue;
    }
    const found = checkValues(report.aiAnalysis?.metrics || {}, { extractedText: extractedText || '', previous })
      .filter((c) => !answered.some((a) => a.key === c.key));
    return [...answered, ...found.map((c) => ({ ...c, status: 'suspect' }))];
  } catch (err) {
    console.error(`[BG] value check failed for report ${report._id}: ${err.message}`);
    return report.valueChecks || [];
  }
}

// Never throws: a failed check must not fail the upload; then the user is asked.
async function decideOwner(userDoc, report) {
  if (report.owner?.decidedBy === 'user') return report.owner;
  try {
    const hp = await require('../modules/health-profile/models/HealthProfile')
      .findOne({ user: userDoc._id }).select('basic.dateOfBirth basic.age basic.gender').lean();
    const { verdict, reasons } = reportOwnership(report, { userName: userDoc.name, hp });
    return { verdict, reasons, decidedBy: 'auto', decidedAt: new Date() };
  } catch (err) {
    console.error(`[BG] owner check failed for report ${report._id}: ${err.message}`);
    return { verdict: 'needs_confirmation', reasons: ['check_failed'], decidedBy: 'auto', decidedAt: new Date() };
  }
}

// "Has a doctor told you that you have diabetes?" questions for this own report
// (labProfileSuggestions). Run after labFindings is rebuilt. Keeps answers
// already given (re-analysis); a key the user said "no" to in the last 180
// days is not asked again. Never throws.
async function attachProfileSuggestions(userId, report) {
  try {
    const { suggestionsFor, DECLINE_SNOOZE_DAYS } = require('../modules/health-profile/services/labProfileSuggestions');
    const since = new Date(Date.now() - DECLINE_SNOOZE_DAYS * 86400000);
    const [hp, declined] = await Promise.all([
      require('../modules/health-profile/models/HealthProfile').findOne({ user: userId }).select('labFindings conditions').lean(),
      HealthReport.find({ user: userId, _id: { $ne: report._id }, profileSuggestions: { $elemMatch: { status: 'declined', answeredAt: { $gte: since } } } })
        .select('profileSuggestions').lean(),
    ]);
    if (!hp) return;
    const declinedKeys = declined.flatMap((r) => r.profileSuggestions.filter((s) => s.status === 'declined').map((s) => s.key));
    const kept = (report.profileSuggestions || []).filter((s) => s.status !== 'pending');
    const fresh = suggestionsFor(hp, report._id, { declinedKeys }).filter((s) => !kept.some((k) => k.key === s.key));
    const next = [...kept, ...fresh.map((s) => ({ ...s, status: 'pending' }))];
    await HealthReport.updateOne({ _id: report._id }, { $set: { profileSuggestions: next } });
  } catch (err) {
    console.error(`[BG] profile suggestions failed for report ${report._id}: ${err.message}`);
  }
}

// Score, long-term score and auto-comparison: run for the user's own report,
// on upload or when the user confirms "this is mine".
async function applyOwnReportEffects(userId, updatedReport) {
  await User.updateOne({ _id: userId }, { $set: { 'healthMetrics.lastCheckup': new Date() } });

  // Auto-Comparison.
  //
  // This used to match the previous report on an exact `reportType` string —
  // but `reportType` is overwritten a few lines above with the AI-detected
  // `documentType`, which drifts freely between uploads of the SAME panel
  // ("Essential Health Check Panel" / "Health Checkup" / "Blood Test"). The
  // lookup therefore almost never matched and comparisons silently never
  // fired. Match on the stable `category` enum instead, then pick the
  // candidate that actually shares the most markers.
  try {
    const candidates = await HealthReport.find({
      user: userId,
      category: updatedReport.category,
      _id: { $ne: updatedReport._id },
        ...OWN_REPORT_FILTER, // only own reports
      status: 'completed',
      createdAt: { $lt: updatedReport.createdAt }
    }).sort({ createdAt: -1 }).limit(20);

    const currentMetrics = updatedReport.aiAnalysis?.metrics || {};
    // Values the AI may have misread take no part until the user confirms them.
    const suspectKeys = (r) => new Set((r.valueChecks || []).filter((c) => c.status === 'suspect').map((c) => c.key));
    const currentSuspect = suspectKeys(updatedReport);
    const currentKeys = new Set(Object.keys(currentMetrics).map(canonicalMetricName).filter((k) => !currentSuspect.has(k)));

    // Canonicalise both sides at read time so reports saved before metric
    // normalisation existed still match.
    let prev = null;
    let sharedKeys = [];
    for (const candidate of candidates) {
      const candSuspect = suspectKeys(candidate);
      const keys = Object.keys(candidate.aiAnalysis?.metrics || {}).map(canonicalMetricName).filter((k) => !candSuspect.has(k));
      const shared = keys.filter(k => currentKeys.has(k));
      if (shared.length > sharedKeys.length) {
        prev = candidate;
        sharedKeys = shared;
      }
    }

    // Require real overlap — comparing a lipid panel against a thyroid panel
    // because both are `lab_report` would be worse than not comparing at all.
    if (prev && prev.aiAnalysis && sharedKeys.length >= 2) {
      // Per-marker deltas, now that shared markers are reliably identifiable.
      const prevMetrics = {};
      for (const [rawName, metric] of Object.entries(prev.aiAnalysis?.metrics || {})) {
        prevMetrics[canonicalMetricName(rawName)] = metric;
      }

      const metricChanges = [];
      for (const key of sharedKeys) {
        const currentValue  = Number(currentMetrics[key]?.value);
        const previousValue = Number(prevMetrics[key]?.value);
        if (!Number.isFinite(currentValue) || !Number.isFinite(previousValue)) continue;

        const delta = currentValue - previousValue;
        metricChanges.push({
          name: key,
          unit: currentMetrics[key]?.unit || prevMetrics[key]?.unit || '',
          currentValue,
          previousValue,
          delta: Number(delta.toFixed(4)),
          percentChange: previousValue !== 0 ? Number(((delta / Math.abs(previousValue)) * 100).toFixed(1)) : null,
          currentStatus:  currentMetrics[key]?.status || null,
          previousStatus: prevMetrics[key]?.status || null,
        });
      }

        // Trend from markers: out of range -> normal is better, the reverse is worse.
        const isOff = (st) => /high|low|abnormal|critical/i.test(String(st || ''));
        const improved = metricChanges.filter(m => isOff(m.previousStatus) && !isOff(m.currentStatus)).length;
        const worsened = metricChanges.filter(m => !isOff(m.previousStatus) && isOff(m.currentStatus)).length;
        const overallTrend = improved > worsened ? 'improving' : worsened > improved ? 'declining' : 'stable';

        updatedReport.comparison = {
        previousReportId:   prev._id,
        previousReportDate: prev.createdAt,
        data: {
          overallTrend,
          improvedCount: improved,
          worsenedCount: worsened,
          sharedMetricCount: sharedKeys.length,
          metricChanges,
        }
      };
      await updatedReport.save();
    }
  } catch (e) { console.warn('Comparison failed:', e.message); }
}

/**
 * 🚀 BACKGROUND ANALYSIS PROCESSOR
 */
async function processReportInternal(userId, reportId, fileMimetype, extractedText, dataBuffer = null) {
  try {
    const userDoc = await User.findById(userId);
    if (!userDoc) throw new Error('User not found');

    let aiAnalysis;
    
    // Ensure we have a buffer for vision/document analysis if it's not provided
    if (!dataBuffer) {
      const updatedReport = await HealthReport.findById(reportId);
      // `cloudinaryUrl` is now declared on the schema (it used to be silently
      // stripped by Mongoose strict mode, which made this always undefined —
      // see the model's comment), so it's populated on every report from here
      // on. `path` is kept only as a fallback for reports created before that
      // fix, whose stored document never got a cloudinaryUrl to begin with.
      const storedUrl = updatedReport?.originalFile?.cloudinaryUrl || updatedReport?.originalFile?.path;
      if (storedUrl) {
        console.log(`📥 [BG] Fetching file from Cloudinary for analysis: ${storedUrl}`);
        const axios = require('axios');
        // Use the URL exactly as Cloudinary returned it at upload time — it
        // already carries a valid signature for this server-to-server fetch
        // (see the "internal fetches: use the raw cloudinaryUrl directly"
        // note on generateSignedUrl below). Regenerating one via
        // generateSignedUrl() defaults resource_type to 'auto', which
        // Cloudinary accepts for uploads but rejects for delivery — every
        // background analysis was 400ing on this fetch until this reverted
        // to using the stored URL as-is.
        const response = await axios.get(storedUrl, { responseType: 'arraybuffer' });
        dataBuffer = Buffer.from(response.data);
      }
    }

    // Deferred PDF text extraction — moved here from uploadReport so the CPU
    // cost lands in background processing instead of the user's request. Runs
    // on a worker thread; resolves to '' on failure, in which case
    // analyzeHealthReport falls back to AI vision/OCR exactly as before.
    if (!extractedText && fileMimetype === 'application/pdf' && dataBuffer) {
      extractedText = await extractPdfText(dataBuffer);
      if (extractedText) {
        await HealthReport.updateOne({ _id: reportId }, { $set: { extractedText } });
      }
    }

    // The AI gets the user's age / gender / conditions / medicines, never the name (4 Dec).
    aiAnalysis = await analyzeHealthReport(extractedText, { _id: userDoc._id, patientContext: await reportPatientContext(userDoc._id) }, {
      buffer: dataBuffer,
      mimetype: fileMimetype
    }, 'general', {
      userId:   userId,
      reportId: reportId,
      feature:  'analyze_report',
    });

    const updatedReport = await HealthReport.findById(reportId);
    if (!updatedReport) return;

    aiAnalysis.metrics = normalizeMetrics(aiAnalysis.metrics);

    updatedReport.aiAnalysis = aiAnalysis;
    updatedReport.status = 'completed';

    // AI-detected category takes priority over user-selected reportType
    const validCategories = ['lab_report', 'prescription', 'scan', 'doctor_notes', 'vaccination', 'insurance', 'other'];
    if (aiAnalysis.documentCategory && validCategories.includes(aiAnalysis.documentCategory)) {
      updatedReport.category = aiAnalysis.documentCategory;
    } else {
      updatedReport.category = inferCategory(updatedReport.reportType, updatedReport.isPrescription, aiAnalysis);
    }

    // Update reportType with AI-detected human-readable type if available
    if (aiAnalysis.documentType && aiAnalysis.documentType.trim()) {
      updatedReport.reportType = aiAnalysis.documentType.trim();
    }

    // Metadata extraction.
    // `new Date('not a date')` returns Invalid Date rather than throwing, so a
    // try/catch here never fires — the bad value instead reached save() as a
    // cast error and took the whole analysis down with it. Check explicitly.
    const parsedReportDate = aiAnalysis.reportDate ? new Date(aiAnalysis.reportDate) : null;
    if (parsedReportDate && !Number.isNaN(parsedReportDate.getTime())) {
      updatedReport.reportDate = parsedReportDate;
    } else {
      if (aiAnalysis.reportDate) {
        console.warn(`[BG] Unparseable reportDate from AI: ${JSON.stringify(aiAnalysis.reportDate)} — falling back to now.`);
      }
      updatedReport.reportDate = new Date();
    }

    if (aiAnalysis.patientName) updatedReport.patientName = String(aiAnalysis.patientName).trim();
    const parsedAge = Number(aiAnalysis.patientAge);
    if (Number.isFinite(parsedAge) && parsedAge > 0 && parsedAge < 130) updatedReport.patientAge = parsedAge;
    if (aiAnalysis.patientGender) updatedReport.patientGender = String(aiAnalysis.patientGender).trim();

    updatedReport.owner = await decideOwner(userDoc, updatedReport);
    updatedReport.valueChecks = await checkReportValues(userId, updatedReport, extractedText); // misread numbers

    updatedReport.markModified('aiAnalysis');
    await updatedReport.save();

    // Invalidate every view derived from this user's reports. Previously only
    // `trends:<id>:all` was cleared, leaving per-reportType trend entries stale,
    // and health_dna (cached for 24h) was never invalidated at all — so a new
    // report didn't change the user's Health DNA until the next day.
    await invalidateUserHealthCache(userId);

    // Whose report? Only the user's own report changes their score,
    // comparison and diet plan; anything else waits for the user (3 Dec).
    if (isOwnReport(updatedReport)) {
      await applyOwnReportEffects(userId, updatedReport);
      await rebuildLabFindingsSafe(userId); // out-of-range markers -> HealthProfile.labFindings
      await attachProfileSuggestions(userId, updatedReport); // "diabetes add karein?" questions
    }

    // Email Notification
    try { await emailService.sendReportAnalysisComplete(userDoc.email, userDoc.name, reportId); }
    catch (e) { console.warn('Email failed:', e.message); }

    // FCM Push Notification — "{marker} needs attention" if anything is out of
    // range, otherwise "Your report is decoded". Never throws.
    require('../services/lifecycleNotificationService').notifyReportReady(userId, updatedReport);

    // 🚀 Auto-trigger diet plan generation after successful report analysis
    try {
      const PersonalizedDietPlan = require('../models/PersonalizedDietPlan');
      const existingPlan = await PersonalizedDietPlan.findOne({ userId, isActive: true, status: 'completed' });
      if (!existingPlan && isOwnReport(updatedReport)) {
        const isVercel = !!(process.env.VERCEL || process.env.VERCEL_ID);
        if (isVercel) {
          // On Vercel: dispatch diet as separate QStash job (setImmediate is unreliable on serverless)
          const appUrl = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null;
          await queueService.enqueueTask('process-diet', {
            userId,
            dietPlanId: null, // Will be created by generateDietAfterReport
            isAutoTrigger: true
          }, appUrl);
        } else {
          // On local: use setTimeout with cooldown (server stays alive)
          // ⏳ 15s cooldown to prevent 529 (overloaded) errors from back-to-back Claude API calls
          const { generateDietAfterReport } = require('./dietRecommendationController');
          if (generateDietAfterReport) {
            setTimeout(() => generateDietAfterReport(userId).catch(e => console.warn('[BG] Auto-diet failed:', e.message)), 15000);
          }
        }
      }
    } catch (dietErr) {
      console.warn('[BG] Auto-diet trigger skipped:', dietErr.message);
    }
  } catch (error) {
    console.error(`❌ [BG] Analysis failed for ${reportId}:`, error.message);
    const msg = String(error?.message || 'Analysis failed');

    // Only discard the report when the USER uploaded something that isn't a
    // medical document. Every other failure (API overload, timeout, parse
    // error, DB cast error) is ours, and deleting on those destroyed the
    // user's upload — and orphaned the Cloudinary asset — for what is usually
    // a transient blip. It also made the 'stuck in processing' recovery in
    // getReportStatus unreachable, because the document was already gone.
    if (error?.code === 'NOT_MEDICAL') {
      console.warn(`🗑️ [BG] Discarding non-medical upload ${reportId}: ${msg}`);
      await HealthReport.findByIdAndDelete(reportId);
    } else {
      console.warn(`⚠️ [BG] Marking report ${reportId} as failed (retryable): ${msg}`);
      await HealthReport.findByIdAndUpdate(reportId, {
        status: 'failed',
        'aiAnalysis.summary': 'We could not finish analysing this report. Please try again from the report page.',
      }).catch(e => console.error('[BG] Could not mark report failed:', e.message));
    }

    await invalidateUserHealthCache(userId);
  }
}

/**
 * 📡 QStash Webhook Endpoint
 */
exports.processReportBG = async (req, res) => {
  try {
    const { userId, reportId, fileMimetype, extractedText } = req.body;
    await processReportInternal(userId, reportId, fileMimetype, extractedText);
    res.status(202).json({ success: true });

  } catch (err) {
    console.error('QStash Callback Error:', err.message);
    if (!res.headersSent) res.status(500).end();
  }
};

exports.reanalyzeReport = async (req, res) => {
  try {
    const report = await HealthReport.findOne({ _id: req.params.id, user: req.user._id });
    if (!report) return res.status(404).json({ message: 'Report not found' });

    report.status = 'processing';
    await report.save();

    // Trigger analysis in background
    setImmediate(() => processReportInternal(
      req.user._id, 
      report._id, 
      report.originalFile?.mimetype || 'application/pdf', 
      report.extractedText
    ));

    res.json({ message: 'Re-analysis started', status: 'processing' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.uploadReport = async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file uploaded' });

    const dataBuffer = req.file.buffer || (req.file.path ? await fs.promises.readFile(req.file.path) : null);
    let extractedText = '';

    // PDF text extraction is deliberately NOT done here. It is CPU-bound and
    // used to run inline, blocking the event loop — and therefore every other
    // user's request — before this response was even sent. It now happens in
    // processReportInternal (on a worker thread), which the client never waits
    // on because the report is created with status 'processing'.
    if (req.file.mimetype === 'text/plain') {
      extractedText = dataBuffer.toString('utf8');
    } else if (req.file.mimetype !== 'application/pdf') {
      extractedText = req.body.manualText || '';
    }

    // Validation runs inside analyzeHealthReport — no separate call needed here
    let cloudinaryUrl = null;
    try { cloudinaryUrl = await cloudinary.uploadImage(dataBuffer, 'health_reports'); }
    catch (e) { console.error('Cloudinary fail:', e.message); }

    const isPastReport = req.body.isPastReport === 'true' || req.body.isPastReport === true;
    const isPrescription = req.body.isPrescription === 'true' || req.body.isPrescription === true;

    const reportType = req.body.reportType || 'general';
    const reportData = {
      user: req.user._id,
      reportType,
      category: inferCategory(reportType, isPrescription),
      originalFile: { filename: req.file.originalname, path: cloudinaryUrl, mimetype: req.file.mimetype, cloudinaryUrl },
      extractedText,
      status: 'processing',
      isPastReport,
      isPrescription,
      reportDate: req.body.reportDate ? new Date(req.body.reportDate) : new Date(),
      aiAnalysis: { summary: 'Analysis in progress...' }
    };

    // Add prescription details if it's a prescription
    if (isPrescription) {
      reportData.prescriptionDetails = {
        doctorName: req.body.doctorName || '',
        clinicName: req.body.clinicName || '',
        prescriptionDate: req.body.reportDate ? new Date(req.body.reportDate) : new Date(),
        notes: req.body.notes || ''
      };
    }

    // Add notes if provided
    if (req.body.notes) {
      reportData.pastLabDetails = {
        notes: req.body.notes
      };
    }

    const report = await HealthReport.create(reportData);

    await cache.delete(`reports:${req.user._id}`);
    await cache.delete(userKeys(req.user._id).chatReports);
    
    // Log activity
    await logActivity(req.user._id, 'UPLOAD_REPORT', 'diagnostics', { 
      reportType: req.body.reportType || 'general',
      fileName: req.file.originalname,
      reportId: report._id,
      isPastReport,
      isPrescription
    }, req);

    // Award Gamification Points for uploading a health report
    const gamificationService = require('../services/gamificationService');
    const gamificationResult = await gamificationService.awardPoints(req.user._id, 'health_checkup', 'Uploaded health report', report._id.toString()).catch(err => {
      console.error('Gamification Error:', err);
      return null;
    });

    // Respond to client
    res.status(201).json({ report, backgroundProcessing: true, gamification: gamificationResult });

    // Trigger analysis.
    // Prefer the durable queue wherever it is configured — not just on Vercel.
    // Previously this only enqueued when VERCEL was set, so on Render every
    // upload ran the full AI analysis in-process via setImmediate (which is the
    // same event loop, one tick later), competing with live request traffic.
    const protocol = req.protocol || 'https';
    const host = req.get('host');
    const baseUrl = `${protocol}://${host}`;

    const runInProcess = () => setImmediate(() =>
      processReportInternal(req.user._id, report._id, req.file.mimetype, extractedText, dataBuffer)
        .catch(err => console.error('[BG] processReportInternal failed:', err.message))
    );

    if (process.env.QSTASH_TOKEN) {
      const queued = await queueService.enqueueTask('process-report', {
        userId: req.user._id,
        reportId: report._id,
        fileMimetype: req.file.mimetype,
        extractedText,
        isPastReport,
        isPrescription
      }, baseUrl);
      // Queue unavailable — degrade to in-process rather than losing the report.
      if (!queued) {
        console.warn('[Upload] QStash enqueue failed; processing in-process instead');
        runInProcess();
      }
    } else {
      runInProcess();
    }

  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ message: error.message });
  }
};

exports.getReports = async (req, res) => {
  try {
    const cacheKey = `reports:${req.user._id}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.json(cached);

    const reports = await withTimeout(
      HealthReport.find({ user: req.user._id })
        .sort({ reportDate: -1, createdAt: -1 })
        .limit(100)
    );

    // Add isAnalyzedReport flag for frontend (HealthReport documents are always analyzed)
    const reportsWithFlag = reports.map(r => {
      const o = r.toObject();
      return { ...o, aiAnalysis: withoutScore(o.aiAnalysis), owner: o.owner?.verdict ? o.owner : { verdict: 'self' }, isAnalyzedReport: true };
    });

    // Failed reports are now retained rather than deleted (a transient AI error
    // used to destroy the upload). They are surfaced in their own key so the
    // existing lists keep exactly their previous contents — the UI can offer a
    // retry against `failedReports` without any other view changing.
    const succeeded = reportsWithFlag.filter(r => r.status !== 'failed');

    // Organize reports by type
    const organized = {
      currentReports: succeeded.filter(r => !r.isPastReport && !r.isPrescription),
      pastReports: succeeded.filter(r => r.isPastReport),
      prescriptions: succeeded.filter(r => r.isPrescription),
      failedReports: reportsWithFlag.filter(r => r.status === 'failed'),
      all: succeeded
    };

    await cache.set(cacheKey, organized, 180);
    res.json(organized);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getReportById = async (req, res) => {
  try {
    const report = await withTimeout(HealthReport.findOne({ _id: req.params.id, user: req.user._id }));
    if (!report) return res.status(404).json({ message: 'Report not found' });

    let recommendedDoctors = [];
    if (report.aiAnalysis?.doctorConsultation?.recommended) {
      const specs = report.aiAnalysis.doctorConsultation.specializations || [];
      const doctors = await withTimeout(Doctor.find({
        specialization: { $in: specs.map(s => new RegExp(s, 'i')) },
        isAvailable: true
      }).sort({ rating: -1 }).limit(3));

      recommendedDoctors = doctors.map(doc => ({ ...doc.toObject(), user: { name: doc.name, email: doc.email } }));
    }

    // Add isAnalyzedReport flag + signed file URL for frontend
    const reportObj = report.toObject();
    const rawUrl = reportObj.originalFile?.cloudinaryUrl || reportObj.originalFile?.path;
    const reportWithFlag = {
      ...reportObj,
      aiAnalysis: withoutScore(reportObj.aiAnalysis),
      owner: reportObj.owner?.verdict ? reportObj.owner : { verdict: 'self' },
      isAnalyzedReport: true,
      signedFileUrl: rawUrl ? cloudinary.generateSignedUrl(rawUrl) : null,
    };

    res.json({ report: reportWithFlag, recommendedDoctors });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getReportStatus = async (req, res) => {
  try {
    const report = await HealthReport.findOne({ _id: req.params.id, user: req.user._id })
      .select('status aiAnalysis.summary reportType createdAt owner profileSuggestions valueChecks');
    if (!report) return res.status(404).json({ message: 'Report not found' });

    // 🔧 AUTO-RECOVER: If report stuck in 'processing' for >10 minutes, mark as failed
    if (report.status === 'processing') {
      const ageMs = Date.now() - new Date(report.createdAt).getTime();
      const TEN_MINUTES = 10 * 60 * 1000;
      if (ageMs > TEN_MINUTES) {
        console.warn(`⚠️ [Recovery] Report ${report._id} stuck in processing for ${Math.round(ageMs / 60000)}min. Marking as failed.`);
        await HealthReport.findByIdAndUpdate(report._id, {
          status: 'failed',
          'aiAnalysis.summary': 'Analysis timed out. Please delete this report and re-upload to try again.'
        });
        return res.json({
          id: report._id,
          status: 'failed',
          reportType: report.reportType,
          summary: 'Analysis timed out. Please delete this report and re-upload to try again.',
          createdAt: report.createdAt
        });
      }
    }

    res.json({
      id: report._id,
      status: report.status,
      reportType: report.reportType,
      summary: report.aiAnalysis?.summary || '',
      owner: report.owner?.verdict || 'self', // 'needs_confirmation' -> app asks "Is this your report?"
      profileSuggestions: (report.profileSuggestions || []).filter((s) => s.status === 'pending'), // "Has a doctor told you ...?"
      valueChecks: (report.valueChecks || []).filter((c) => c.status === 'suspect'), // "Please check this value"
      createdAt: report.createdAt
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.compareWithPrevious = async (req, res) => {
  try {
    const currentReport = await HealthReport.findOne({ _id: req.params.id, user: req.user._id });
    if (!currentReport) return res.status(404).json({ message: 'Report not found' });
    const previousReport = await HealthReport.findOne({
      user: req.user._id,
      reportType: currentReport.reportType,
      ...OWN_REPORT_FILTER,
      _id: { $ne: currentReport._id },
      status: 'completed',
      createdAt: { $lt: currentReport.createdAt }
    }).sort({ createdAt: -1 });
    if (!previousReport) return res.status(404).json({ message: 'No previous report found for comparison' });
    const comparison = await compareReports(currentReport, previousReport, req.user.profile);
    res.json({
      comparison,
      currentReport: { _id: currentReport._id, reportType: currentReport.reportType, createdAt: currentReport.createdAt },
      previousReport: { _id: previousReport._id, reportType: previousReport.reportType, createdAt: previousReport.createdAt }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.chatAboutReport = async (req, res) => {
  try {
    const { message, chatHistory } = req.body;
    if (!message) return res.status(400).json({ message: 'Message is required' });
    const report = await HealthReport.findOne({ _id: req.params.id, user: req.user._id });
    if (!report) return res.status(404).json({ message: 'Report not found' });
    const result = await chatWithReport(report, message, chatHistory || [], {
      userId:   req.user._id,
      reportId: report._id,
    });
    // result = { cleanText, sources } — sources are cited metrics/report refs
    res.json({ response: result.cleanText, sources: result.sources });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getHealthHistory = async (req, res) => {
  try {
    const { reportType } = req.query;
    const filter = { user: req.user._id, status: 'completed', ...OWN_REPORT_FILTER };
    if (reportType) filter.reportType = reportType;
    const reports = await HealthReport.find(filter)
      .select('reportType createdAt aiAnalysis.metrics aiAnalysis.keyFindings')
      .sort({ createdAt: -1 }).limit(20);
    const grouped = {};
    reports.forEach(r => {
      if (!grouped[r.reportType]) grouped[r.reportType] = [];
      grouped[r.reportType].push({ _id: r._id, date: r.createdAt, metrics: r.aiAnalysis?.metrics, keyFindings: r.aiAnalysis?.keyFindings });
    });
    res.json({ history: grouped, totalReports: reports.length });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getHealthTrends = async (req, res) => {
  try {
    const userId = req.user._id.toString();
    const { reportType, metric } = req.query;

    const cacheKey = `trends:${userId}:${reportType || 'all'}`;
    const cached = await cache.get(cacheKey);
    if (cached) {
      // If metric requested, filter from cached full payload
      if (metric && cached.metricTrends) {
        const wanted = canonicalMetricName(metric);
        const key = Object.keys(cached.metricTrends).find(k => canonicalMetricName(k) === wanted);
        return res.json({ metricTrend: key ? cached.metricTrends[key] : [], availableMetrics: cached.availableMetrics, healthScoreTrend: cached.healthScoreTrend });
      }
      return res.json(cached);
    }

    const filter = { user: req.user._id, status: 'completed', ...OWN_REPORT_FILTER };
    if (reportType) filter.reportType = reportType;

    const reports = await HealthReport.find(filter)
      .select('reportType createdAt aiAnalysis.metrics')
      .sort({ createdAt: 1 })
      .limit(50)
      .lean();

    if (!reports.length) {
      return res.json({ healthScoreTrend: [], metricTrends: {}, availableMetrics: [] });
    }

    const healthScoreTrend = []; // reports no longer have a score (3 Dec); key kept for old app builds

    // Collect all metric keys across all reports, canonicalised.
    //
    // Lowercase-only dedup left "T S H Ultrasensitive" and "TSH" as two
    // separate series, so a user's thyroid trend restarted whenever the lab's
    // spelling shifted. Canonicalising at READ time (not just on write) means
    // reports stored before metric normalisation existed also merge correctly,
    // with no backfill migration required.
    const canonicalKeys = new Set();
    reports.forEach(r => {
      Object.keys(r.aiAnalysis?.metrics || {}).forEach(k => {
        const canonical = canonicalMetricName(k);
        if (canonical) canonicalKeys.add(canonical);
      });
    });
    const availableMetrics = [...canonicalKeys].sort();

    // Build per-metric time series
    const metricTrends = {};
    canonicalKeys.forEach(canonical => {
      const series = [];
      reports.forEach(r => {
        const metrics = r.aiAnalysis?.metrics || {};
        const matchKey = Object.keys(metrics).find(k => canonicalMetricName(k) === canonical);
        if (matchKey) {
          const m = metrics[matchKey];
          series.push({
            date: r.createdAt,
            value: parseFloat(m.value) || m.value,
            unit: m.unit || '',
            status: m.status || 'normal',
            normalRange: m.normalRange || '',
            reportId: r._id,
          });
        }
      });
      if (series.length > 0) metricTrends[canonical] = series;
    });

    const payload = { healthScoreTrend, metricTrends, availableMetrics };
    await cache.set(cacheKey, payload, 5 * 60); // 5 min TTL

    if (metric) {
      const wanted = canonicalMetricName(metric);
      const key = Object.keys(metricTrends).find(k => canonicalMetricName(k) === wanted);
      return res.json({ metricTrend: key ? metricTrends[key] : [], availableMetrics, healthScoreTrend });
    }
    res.json(payload);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getDashboardData = async (req, res) => {
  try {
    const userId = req.user._id.toString();
    const cacheKey = `dashboard:${userId}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.json(cached);

    // If another request for this user is already rebuilding the cache, wait
    // for it instead of firing another identical burst of DB queries
    if (dashboardInFlight.has(userId)) {
      return res.json(await dashboardInFlight.get(userId));
    }
    const buildPromise = buildDashboardData(req.user, userId, cacheKey);
    dashboardInFlight.set(userId, buildPromise);
    try {
      const dashboardData = await buildPromise;
      return res.json(dashboardData);
    } finally {
      dashboardInFlight.delete(userId);
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.buildDashboardData = buildDashboardData;

async function buildDashboardData(reqUser, userId, cacheKey) {
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];
    const targetDate = new Date(todayStr);
    targetDate.setUTCHours(0, 0, 0, 0);
    const tomorrow = new Date(targetDate);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const ninetyDaysAgo = new Date(targetDate);
    ninetyDaysAgo.setUTCDate(ninetyDaysAgo.getUTCDate() - 89);

    const WearableData = require('../models/WearableData');
    const DailyActivityMetric = require('../models/DailyActivityMetric');
    const SleepSession = require('../models/SleepSession');
    const { mergeDeviceRows, maxAcrossRows, filterPlausibleSleep } = require('../utils/wearableMerge');

    // Run ALL 12 independent DB queries in parallel (was sequential — ~1000ms saved on Atlas)
    const [
      reports, todayLogsArr, nutritionDoc, historySummary,
      userWithLogs, wearables, activityMetrics, sleepSessions, weightMetrics,
      latestGlucose, latestHbA1c, totalReports,
    ] = await Promise.all([
      HealthReport.find({ user: reqUser._id, status: { $in: ['completed', 'processing'] } }).sort({ createdAt: -1 }).limit(10).lean(),
      FoodLog.find({ userId: reqUser._id, timestamp: { $gte: targetDate, $lt: tomorrow } }).select('-imageUrl -imageUrls').lean(), // food photos are never shown
      NutritionSummary.findOne({ userId: reqUser._id, date: targetDate }).lean(),
      NutritionSummary.find({ userId: reqUser._id, date: { $gte: ninetyDaysAgo, $lte: targetDate } }).sort({ date: 1 }).lean(),
      User.findById(reqUser._id).select('alcoholLog smokeLog profile.lifestyle profile.age').lean().then(withProfile),
      // Connection status only now — the actual day-by-day numbers live in
      // DailyActivityMetric/SleepSession below, not the legacy embedded arrays
      // here (those can carry duplicate/stale per-device entries for the same
      // date — see dailyHealthScoreService.js's note on the same issue).
      withTimeout(WearableData.find({ user: reqUser._id }).select('isConnected').lean()),
      // One row per user+deviceType+day — merged by date in the loop below
      // via mergeDeviceRows (sum real devices, max against manual).
      withTimeout(DailyActivityMetric.find({ user: reqUser._id, date: { $gte: ninetyDaysAgo, $lte: targetDate } })
        .select('date deviceType steps').lean()),
      withTimeout(SleepSession.find({ user: reqUser._id, date: { $gte: ninetyDaysAgo, $lte: targetDate } })
        .select('date deviceType totalSleepMinutes').lean()),
      withTimeout(HealthMetric.find({ userId: reqUser._id, type: 'weight', recordedAt: { $gte: ninetyDaysAgo, $lte: targetDate } }).sort({ recordedAt: 1 }).lean()),
      HealthMetric.findOne({ userId: reqUser._id, type: 'blood_sugar' }).sort({ recordedAt: -1 }).lean(),
      HealthMetric.findOne({ userId: reqUser._id, type: 'hba1c' }).sort({ recordedAt: -1 }).lean(),
      HealthReport.countDocuments({ user: reqUser._id }),
    ]);

    // Process reports
    const processingReport = reports.find(r => r.status === 'processing');
    const completedReports = reports.filter(r => r.status === 'completed');
    const healthScores = []; // reports no longer have a score (3 Dec); key kept for old app builds
    const latestReport = completedReports.find(isOwnReport); // family reports never drive the dashboard
    const reportTypeCounts = {};
    reports.forEach(r => { reportTypeCounts[r.reportType] = (reportTypeCounts[r.reportType] || 0) + 1; });
    const latestComparison = latestReport?.comparison?.data
      ? { ...latestReport.comparison.data, previousReportDate: latestReport.comparison.previousReportDate, currentReportDate: latestReport.createdAt }
      : null;

    // Nutrition totals
    const realTimeTotals = todayLogsArr.reduce((acc, log) => {
      const nut = log.totalNutrition || {};
      acc.calories += Number(nut.calories) || 0;
      acc.protein += Number(nut.protein) || 0;
      acc.carbs += Number(nut.carbs) || 0;
      acc.fats += Number(nut.fats) || 0;
      return acc;
    }, { calories: 0, protein: 0, carbs: 0, fats: 0 });

    const finalNutrition = {
      totalCalories: realTimeTotals.calories,
      totalProtein: realTimeTotals.protein,
      totalCarbs: realTimeTotals.carbs,
      totalFats: realTimeTotals.fats,
      ...(nutritionDoc || { waterIntake: 0 }),
    };

    const alcoholPlain = toPlainAlcoholLog(userWithLogs?.alcoholLog);
    const alcoholSummary = getAlcoholSummary(alcoholPlain);

    // Pre-build O(N) lookup Maps — eliminates O(90 × wearables × entries) nested search
    const nutritionByDate = {};
    historySummary.forEach(h => { nutritionByDate[h.date.toISOString().split('T')[0]] = h; });

    const weightByDate = {};
    weightMetrics.forEach(m => { weightByDate[new Date(m.recordedAt).toISOString().split('T')[0]] = m.value; });

    // hasEntry maps track whether a date actually has a device/manual reading —
    // separate from the numeric value itself — so a day with no data at all can be
    // told apart from a day that was genuinely logged as zero (e.g. no steps taken).
    // Real devices on the same date are summed (a clean mid-day switch); a
    // manual entry is maxed against the device total. See utils/wearableMerge.js.
    const activityRowsByDate = {};
    for (const m of activityMetrics) {
      const d = new Date(m.date).toISOString().split('T')[0];
      if (!activityRowsByDate[d]) activityRowsByDate[d] = [];
      activityRowsByDate[d].push(m);
    }
    const sleepRowsByDate = {};
    for (const s of sleepSessions) {
      const d = new Date(s.date).toISOString().split('T')[0];
      if (!sleepRowsByDate[d]) sleepRowsByDate[d] = [];
      sleepRowsByDate[d].push(s);
    }

    const stepsByDate = {};
    const stepsHasEntry = {};
    const sleepByDate = {};
    const sleepHasEntry = {};
    const hasWearableConnected = wearables.some(w => w.isConnected);
    for (const [d, rows] of Object.entries(activityRowsByDate)) {
      stepsByDate[d] = mergeDeviceRows(rows, ['steps']).steps;
      stepsHasEntry[d] = true;
    }
    for (const [d, rows] of Object.entries(sleepRowsByDate)) {
      // Sleep is always maxed, never summed — two devices for the same date
      // measure the SAME night. See utils/wearableMerge.js.
      sleepByDate[d] = maxAcrossRows(filterPlausibleSleep(rows), ['totalSleepMinutes']).totalSleepMinutes / 60;
      sleepHasEntry[d] = true;
    }

    // Build 90-day history — O(90) flat loop instead of O(90 × N × M)
    const history = [];
    let lastKnownWeight = reqUser.profile?.weight || 70;
    for (let i = 0; i < 90; i++) {
      const d = new Date(ninetyDaysAgo);
      d.setUTCDate(d.getUTCDate() + i);
      const dStr = d.toISOString().split('T')[0];
      if (weightByDate[dStr]) lastKnownWeight = weightByDate[dStr];
      const nutrition = nutritionByDate[dStr];
      const alcoholDay = alcoholPlain[dStr];
      history.push({
        date: dStr,
        calories: dStr === todayStr ? realTimeTotals.calories : (nutrition?.totalCalories || 0),
        // null = no device/manual reading exists for this day (distinct from a
        // genuine, logged zero) — lets the UI show "no data" instead of implying
        // the user was totally inactive when we simply never measured it.
        steps: stepsHasEntry[dStr] ? stepsByDate[dStr] : null,
        sleep: sleepHasEntry[dStr] ? sleepByDate[dStr] : null,
        weight: lastKnownWeight,
        water: dStr === todayStr ? (finalNutrition.waterIntake || 0) : (nutrition?.waterIntake || 0),
        alcohol: alcoholDay?.count || 0,
        alcoholUnits: alcoholDay?.units || 0,
      });
    }

    // Goal targets: HealthGoal is the only stored goal (User.nutritionGoal removed 26 Nov).
    const nutritionGoal = await require('../services/healthGoalService').getNutritionGoal(reqUser._id);
    const calorieGoal = nutritionGoal?.calorieGoal || 2100;
    // Trim the user object sent to the frontend — strip password/version/internal fields
    // reqUser is already a plain object (protect uses .lean()), so no toObject().
    // `nutritionGoal` is replaced: a lean read still carries the old stored field until the migration unsets it.
    const { password, __v, nutritionGoal: _staleNutritionGoal, ...trimmedUser } = reqUser;
    if (trimmedUser.healthMetrics) { const { healthScore: _oldReportScore, ...hm } = trimmedUser.healthMetrics; trimmedUser.healthMetrics = hm; }
    const dashboardData = {
      user: { ...trimmedUser, nutritionGoal },
      healthScores, latestAnalysis: withoutScore(latestReport?.aiAnalysis), latestReportId: latestReport?._id, processingReport, latestComparison,
      totalReports, recentReports: reports.slice(0, 5), reportTypeCounts, history,
      // null here means "no device/manual reading today" — distinct from a
      // genuine, logged zero. hasWearableConnected lets the UI choose copy
      // ("Connect a device" vs "0 steps today") without guessing from the number.
      stepsToday: history[history.length - 1]?.steps ?? null,
      sleepToday: history[history.length - 1]?.sleep ?? null,
      hasWearableConnected,
      goals: {
        steps: getStepGoal(userWithLogs).goalSteps,
        sleep: getSleepGoal(userWithLogs).goalHours,
        water: await require('../modules/health-profile/services/goalReader').loadWaterTargets(req.user._id)
          .then((w) => (w ? w.goalMl : (userWithLogs?.profile?.lifestyle?.waterGoalMl || 2000))), // HealthProfile (waterTargets); null = doctor's fluid limit // ml — directly comparable to history[].water / nutritionData.waterIntake, no glass conversion needed
        weight: nutritionGoal?.targetWeight || 70, calories: calorieGoal, protein: nutritionGoal?.proteinGoal || 150, carbs: nutritionGoal?.carbsGoal || 200, fats: nutritionGoal?.fatGoal || 65
      },
      alcoholToday: alcoholSummary.today, alcoholTodayUnits: alcoholSummary.todayUnits,
      alcohol7DayAvg: alcoholSummary.avg7, alcoholSummary,
      streakDays: reqUser.streakDays || 0,
      vitals: {
        glucose: latestGlucose ? { value: latestGlucose.value, recordedAt: latestGlucose.recordedAt } : null,
        hba1c: latestHbA1c ? { value: latestHbA1c.value, recordedAt: latestHbA1c.recordedAt } : null,
      },
      nutritionData: { totalCalories: finalNutrition.totalCalories || 0, calorieGoal, protein: finalNutrition.totalProtein || 0, carbs: finalNutrition.totalCarbs || 0, totalFats: finalNutrition.totalFats || 0, todayLogs: todayLogsArr || [] },
    };

    await cache.set(cacheKey, dashboardData, 300);
    return dashboardData;
}

exports.getMetricInfo = async (req, res) => {
  try {
    const { metricName, metricValue, normalRange, unit } = req.body;
    if (!metricName) return res.status(400).json({ message: 'Metric name is required' });

    // Cache key by metric + status (value doesn't matter for the explanation)
    const cacheKey = `metricInfo:${metricName.toLowerCase().replace(/\s+/g, '_')}:${unit || 'na'}`;
    // cache.get is async — without await this held a Promise, which is always
    // truthy, so this endpoint returned `{ metricInfo: {} }` on every call and
    // generateMetricInfo below was never reached.
    const cached = await cache.get(cacheKey);
    if (cached) return res.json({ metricInfo: cached });

    const metricInfo = await generateMetricInfo(metricName, metricValue, normalRange, unit, {
      userId: req.user._id,
    });

    // Cache for 7 days (604800s) — metric explanations don't change
    if (metricInfo) await cache.set(cacheKey, metricInfo, 604800);

    res.json({ metricInfo });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * PATCH /reports/:id/owner  { owner: 'self' | 'family' | 'other', relation?, memberName? }
 * The user's answer to "Is this your report?" (3 Dec). 'self' applies the
 * score + comparison now; 'family' / 'other' takes the report out of the
 * user's own score and comparisons (also when it was auto-taken as theirs).
 */
const OWNER_RELATIONS = ['father', 'mother', 'spouse', 'child', 'sibling', 'grandparent', 'other_family'];
exports.setReportOwner = async (req, res) => {
  try {
    const { owner, relation, memberName } = req.body || {};
    if (!['self', 'family', 'other'].includes(owner)) {
      return res.status(400).json({ success: false, code: 'INVALID_OWNER', message: "owner must be 'self', 'family' or 'other'" });
    }
    if (owner === 'family' && relation && !OWNER_RELATIONS.includes(relation)) {
      return res.status(400).json({ success: false, code: 'INVALID_RELATION', message: `relation must be one of: ${OWNER_RELATIONS.join(', ')}` });
    }
    const name = owner === 'family' && typeof memberName === 'string' ? memberName.trim().slice(0, 80) : undefined;

    const report = await HealthReport.findOne({ _id: req.params.id, user: req.user._id });
    if (!report) return res.status(404).json({ success: false, message: 'Report not found' });

    const wasOwn = isOwnReport(report);
    report.owner = {
      verdict: owner,
      reasons: report.owner?.reasons || [],
      relation: owner === 'family' ? (relation || 'other_family') : undefined,
      memberName: name || undefined,
      decidedBy: 'user',
      decidedAt: new Date(),
    };
    if (owner !== 'self') report.comparison = undefined;
    await report.save();

    const userId = req.user._id;
    if (owner === 'self' && report.status === 'completed' && !wasOwn) {
      await applyOwnReportEffects(userId, report);
    }
    if (owner === 'self' ? !wasOwn : wasOwn) await rebuildLabFindingsSafe(userId);
    // Questions belong to the user's own report only.
    if (owner === 'self' && !wasOwn && report.status === 'completed') await attachProfileSuggestions(userId, report);
    if (owner !== 'self') await HealthReport.updateOne({ _id: report._id }, { $pull: { profileSuggestions: { status: 'pending' } } });
    if (owner !== 'self' && wasOwn) {
      // Undo: comparisons that used this report.
      await HealthReport.updateMany({ user: userId, 'comparison.previousReportId': report._id }, { $unset: { comparison: 1 } });
    }
    await invalidateUserHealthCache(userId);
    cache.delete(`reports:${userId}`);
    cache.delete(`dashboard:${userId}`);

    const fresh = await HealthReport.findById(report._id).select('owner comparison').lean();
    res.json({ success: true, owner: fresh.owner, comparison: fresh.comparison || null });
  } catch (error) {
    console.error('setReportOwner failed:', error.message);
    res.status(500).json({ success: false, message: 'Could not update report owner' });
  }
};

/**
 * POST /reports/:id/profile-suggestions/:key  { answer: 'yes' | 'no', option? }
 * The user's answer to "Has a doctor told you that you have diabetes?" (4 Dec).
 * "yes" adds the picked condition to HealthProfile (ProfileWriteService,
 * source 'report'); "no" adds nothing and the same key is not asked for 180 days.
 * Answered once: a second answer gets 409.
 */
exports.answerProfileSuggestion = async (req, res) => {
  try {
    const { answer, option } = req.body || {};
    if (!['yes', 'no'].includes(answer)) {
      return res.status(400).json({ success: false, code: 'INVALID_ANSWER', message: "answer must be 'yes' or 'no'" });
    }
    const report = await HealthReport.findOne({ _id: req.params.id, user: req.user._id }).select('profileSuggestions owner').lean();
    if (!report) return res.status(404).json({ success: false, message: 'Report not found' });
    const s = (report.profileSuggestions || []).find((x) => x.key === req.params.key);
    if (!s) return res.status(404).json({ success: false, code: 'SUGGESTION_NOT_FOUND', message: 'No such question on this report' });
    if (s.status !== 'pending') return res.status(409).json({ success: false, code: 'ALREADY_ANSWERED', message: 'Already answered', suggestion: s });

    let picked;
    if (answer === 'yes') {
      picked = option || (s.options || [])[0];
      if (!(s.options || []).includes(picked)) {
        return res.status(400).json({ success: false, code: 'INVALID_OPTION', message: `option must be one of: ${(s.options || []).join(', ')}` });
      }
    }
    // Claim the question first (pending -> answered) so two taps never add twice.
    const claimed = await HealthReport.updateOne(
      { _id: report._id, profileSuggestions: { $elemMatch: { key: s.key, status: 'pending' } } },
      { $set: { 'profileSuggestions.$.status': answer === 'yes' ? 'added' : 'declined', 'profileSuggestions.$.answer': picked, 'profileSuggestions.$.answeredAt': new Date() } },
    );
    if (!claimed.modifiedCount) return res.status(409).json({ success: false, code: 'ALREADY_ANSWERED', message: 'Already answered' });

    if (answer === 'yes') {
      try {
        await require('../modules/health-profile/services/profileWriteService')
          .addItem(req.user._id, 'conditions', { name: picked, status: 'active' }, { source: 'report', verified: true });
      } catch (err) {
        // Put the question back so the user can try again.
        await HealthReport.updateOne(
          { _id: report._id, 'profileSuggestions.key': s.key },
          { $set: { 'profileSuggestions.$.status': 'pending' }, $unset: { 'profileSuggestions.$.answer': 1, 'profileSuggestions.$.answeredAt': 1 } },
        );
        throw err;
      }
    }
    cache.delete(`reports:${req.user._id}`);
    const fresh = await HealthReport.findById(report._id).select('profileSuggestions').lean();
    res.json({ success: true, suggestion: fresh.profileSuggestions.find((x) => x.key === s.key) });
  } catch (error) {
    console.error('answerProfileSuggestion failed:', error.message);
    res.status(error.status === 400 ? 400 : 500).json({ success: false, message: error.status === 400 ? error.message : 'Could not save your answer' });
  }
};

/**
 * POST /reports/:id/value-checks/:key  { action: 'confirm' | 'correct', value? }
 * The user's answer to "Please check this value" (4 Dec). 'confirm' = the AI
 * read it right; 'correct' = the user types the value on the report. Either
 * way the value is then used: lab findings, condition questions and the
 * comparison are rebuilt.
 */
exports.answerValueCheck = async (req, res) => {
  try {
    const { action } = req.body || {};
    if (!['confirm', 'correct'].includes(action)) {
      return res.status(400).json({ success: false, code: 'INVALID_ACTION', message: "action must be 'confirm' or 'correct'" });
    }
    const value = Number(req.body.value);
    if (action === 'correct' && !(Number.isFinite(value) && value >= 0 && value < 1e7)) {
      return res.status(400).json({ success: false, code: 'INVALID_VALUE', message: 'value must be a number' });
    }
    const report = await HealthReport.findOne({ _id: req.params.id, user: req.user._id });
    if (!report) return res.status(404).json({ success: false, message: 'Report not found' });
    const check = (report.valueChecks || []).find((c) => c.key === req.params.key);
    if (!check) return res.status(404).json({ success: false, code: 'CHECK_NOT_FOUND', message: 'No such value to check on this report' });
    if (check.status !== 'suspect') return res.status(409).json({ success: false, code: 'ALREADY_ANSWERED', message: 'Already answered', check });

    check.status = action === 'confirm' ? 'confirmed' : 'corrected';
    check.answeredAt = new Date();
    if (action === 'correct') {
      check.correctedValue = value;
      const metric = report.aiAnalysis?.metrics?.[check.name];
      if (metric) {
        metric.value = value;
        // The AI's high / low was for the misread number: recompute from the printed range.
        const { rangeOf, statusOf } = require('../modules/health-profile/services/labFindings');
        if (rangeOf(metric.normalRange)) metric.status = statusOf(metric, value);
        report.markModified('aiAnalysis');
      }
    }
    report.markModified('valueChecks');
    await report.save();

    const userId = req.user._id;
    if (isOwnReport(report)) {
      await rebuildLabFindingsSafe(userId);
      await attachProfileSuggestions(userId, report);
      await applyOwnReportEffects(userId, report); // comparison now includes this value
    }
    await invalidateUserHealthCache(userId);
    cache.delete(`reports:${userId}`);
    const fresh = await HealthReport.findById(report._id).select('valueChecks profileSuggestions').lean();
    res.json({ success: true, check: fresh.valueChecks.find((c) => c.key === check.key), profileSuggestions: (fresh.profileSuggestions || []).filter((s) => s.status === 'pending') });
  } catch (error) {
    console.error('answerValueCheck failed:', error.message);
    res.status(500).json({ success: false, message: 'Could not save your answer' });
  }
};

exports.deleteReport = async (req, res) => {
  try {
    const report = await HealthReport.findOne({ _id: req.params.id, user: req.user._id });
    if (!report) return res.status(404).json({ message: 'Report not found' });
    if (report.originalFile?.path && fs.existsSync(report.originalFile.path)) fs.unlinkSync(report.originalFile.path);
    await HealthReport.deleteOne({ _id: req.params.id });
    if (isOwnReport(report)) await rebuildLabFindingsSafe(req.user._id); // its markers leave HealthProfile too
    const uid = req.user._id.toString();
    cache.delete(`reports:${uid}`);
    cache.delete(userKeys(uid).chatReports);
    cache.delete(`dashboard:${uid}`);
    cache.delete(`trends:${uid}:all`);
    cache.delete(`trends:${uid}:Blood Test`);
    cache.delete(`trends:${uid}:undefined`);
    // The Long-Term score's Clinical component and risk adjustment come from
    // the user's latest report. Deleting one changes which report that is (or
    // leaves none at all), so the stored composite score is stale the moment
    // this returns — recompute it the same way an upload does.
    require('../utils/scoreRecompute').triggerLongTermScoreRecompute(req.user._id);
    res.json({ message: 'Report deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.aiChat = async (req, res) => {
  try {
    const { query, conversationHistory, message, chatHistory } = req.body;
    const finalQuery = query || message;
    if (!finalQuery) return res.status(400).json({ success: false, message: 'Query or message is required' });

    const anthropicKey = process.env.ANTHROPIC_API_KEY;
    if (!anthropicKey || !String(anthropicKey).startsWith('sk-ant')) {
      return res.status(503).json({
        success: false,
        message: 'AI coach is not configured on the server',
        code: 'AI_NOT_CONFIGURED'
      });
    }

    const finalHistory = conversationHistory || chatHistory || [];
    const latestReport = await HealthReport.findOne({ user: req.user._id, status: 'completed', ...OWN_REPORT_FILTER }).sort({ createdAt: -1 });
    const systemPrompt = `Helpful health awareness assistant for ${req.user.name}. Context from latest report: ${latestReport?.aiAnalysis?.summary || 'None'}. Reply in plain text only — no markdown, no asterisks, no hashtags.`;

    const { makeAnthropicRequest, CLAUDE_HAIKU_MODEL } = require('../services/aiService');
    const messages = [
      { role: 'system', content: systemPrompt },
      ...finalHistory.slice(-5).map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || '')
      })),
      { role: 'user', content: finalQuery }
    ];

    const text = await makeAnthropicRequest(messages, 600, CLAUDE_HAIKU_MODEL, {
      feature: 'ai_chat',
      userId:  req.user._id,
    });
    if (!text || !String(text).trim()) {
      return res.status(502).json({ success: false, message: 'Empty response from AI' });
    }
    res.json({ success: true, response: text.trim() });
  } catch (error) {
    console.error('aiChat error:', error.message);
    res.status(500).json({ success: false, message: error.message || 'AI request failed' });
  }
};


exports.saveChallengeData = async (req, res) => {
  try {
    const { challengeData } = req.body;
    const user = await User.findById(req.user._id);
    user.challengeData = challengeData;
    user.markModified('challengeData');
    // Set start date on first save if not already set
    if (!user.challengeStartDate) {
      user.challengeStartDate = new Date();
    }
    await user.save();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getChallengeData = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('challengeData streakDays challengeStartDate');
    res.json({
      challengeData: user.challengeData || {},
      streakDays: user.streakDays || 0,
      challengeStartDate: user.challengeStartDate || null,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getReportComparison = async (req, res) => {
  try {
    const reports = await HealthReport.find({ user: req.user._id, status: 'completed', ...OWN_REPORT_FILTER }).sort({ createdAt: -1 }).limit(10);
    if (reports.length === 0) return res.json({ hasData: false });
    res.json({ hasData: true, reports });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.syncDailyProgress = async (req, res) => {
  try {
    const { date, totalScore, completedTasks } = req.body;
    const update = { updatedAt: new Date() };
    if (totalScore !== undefined) update.totalScore = totalScore;
    if (completedTasks !== undefined) update.completedTasks = completedTasks;
    await DailyProgress.findOneAndUpdate(
      { userId: req.user._id, date },
      update,
      { upsert: true, new: true }
    );
    await cache.delete(`dashboard:${req.user._id}`);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getDailyProgress = async (req, res) => {
  try {
    const progress = await DailyProgress.findOne({ userId: req.user._id, date: req.params.date });
    res.json({ success: true, progress });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getHealthDNA = async (req, res) => {
  try {
    const cacheKey = `health_dna:${req.user._id}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.json(cached);

    // 1. Gather all data
    const [reports, vitals, nutrition] = await Promise.all([
      HealthReport.find({ user: req.user._id, status: 'completed', ...OWN_REPORT_FILTER }).sort({ createdAt: -1 }),
      HealthMetric.find({ userId: req.user._id }).sort({ recordedAt: -1 }).limit(10),
      NutritionSummary.find({ userId: req.user._id }).sort({ date: -1 }).limit(7)
    ]);

    // 2. Aggregate Lab Metrics (Take the latest result for each unique key)
    const aggregatedMetrics = {};
    reports.forEach(report => {
      if (report.aiAnalysis?.metrics) {
        Object.entries(report.aiAnalysis.metrics).forEach(([key, val]) => {
          if (!aggregatedMetrics[key]) {
            aggregatedMetrics[key] = val;
          }
        });
      }
    });

    // 3. Prepare Trends for AI
    const alcoholSummary = getAlcoholSummary(req.user.alcoholLog || {});

    const trends = {
      vitals: vitals.map(v => ({ type: v.type, value: v.value, unit: v.unit, date: v.recordedAt })),
      nutritionAverages: nutrition.reduce((acc, n) => {
        acc.calories += n.totalCalories || 0;
        acc.protein += n.totalProtein || 0;
        acc.water += n.waterIntake || 0;
        return acc;
      }, { calories: 0, protein: 0, water: 0 }),
      alcohol: alcoholSummary
    };
    if (nutrition.length > 0) {
      trends.nutritionAverages.calories /= nutrition.length;
      trends.nutritionAverages.protein /= nutrition.length;
      trends.nutritionAverages.water /= nutrition.length;
    }

    // 4. Generate DNA with AI
    const dna = await require('../services/aiService').generateHealthDNA(
      req.user, // already a plain object — protect uses .lean()
      aggregatedMetrics,
      trends
    );

    if (!dna) throw new Error('Failed to generate health identity');

    await cache.set(cacheKey, dna, 86400); // 24 hour cache
    res.json(dna);

  } catch (error) {
    console.error('getHealthDNA error:', error);
    res.status(500).json({ message: error.message });
  }
};

exports.getVitalsInsights = async (req, res) => {
  try {
    res.json({ success: true, insights: "Health trends looking good!" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const toPlainSmokeLog = (raw) => {
  if (!raw) return {};
  if (raw instanceof Map) return Object.fromEntries(raw);
  if (typeof raw.toObject === 'function') return raw.toObject();
  return typeof raw === 'object' ? { ...raw } : {};
};

const sanitizeSmokeLog = (raw) => {
  const input = toPlainSmokeLog(raw);
  const out = {};

  for (const [key, val] of Object.entries(input)) {
    if (!DATE_KEY_RE.test(key) || !val || typeof val !== 'object') continue;

    const sessions = Array.isArray(val.sessions)
      ? val.sessions.slice(0, 200).map((s) => ({
          time: String(s?.time || new Date().toISOString()),
          count: Math.max(1, Number(s?.count) || 1),
          trigger: s?.trigger ? String(s.trigger) : null,
          id: s?.id ? String(s.id) : String(s?.time || Date.now())
        }))
      : [];

    const countFromSessions = sessions.reduce((sum, s) => sum + (s.count || 1), 0);
    const count = Math.max(0, Number(val.count) || countFromSessions);

    out[key] = {
      count,
      resistedCount: Math.max(0, Number(val.resistedCount) || 0),
      sessions
    };
  }

  return out;
};

exports.saveSmokeLog = async (req, res) => {
  try {
    const smokeLog = sanitizeSmokeLog(req.body?.smokeLog);
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: { smokeLog } },
      { new: true, runValidators: false }
    ).select('smokeLog');

    if (!user) return res.status(404).json({ message: 'User not found' });
    await cache.delete(`dashboard:${req.user._id}`);
    require('../utils/scoreRecompute').triggerDailyScoreRecompute(req.user._id);
    res.json({ success: true, smokeLog: toPlainSmokeLog(user.smokeLog) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getSmokeLog = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('smokeLog');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json({ success: true, smokeLog: sanitizeSmokeLog(user.smokeLog) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.saveAlcoholLog = async (req, res) => {
  try {
    const alcoholLog = sanitizeAlcoholLog(req.body?.alcoholLog);
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: { alcoholLog } },
      { new: true, runValidators: false }
    ).select('alcoholLog');

    if (!user) return res.status(404).json({ message: 'User not found' });
    await cache.delete(`dashboard:${req.user._id}`);
    require('../utils/scoreRecompute').triggerDailyScoreRecompute(req.user._id);
    res.json({ success: true, alcoholLog: toPlainAlcoholLog(user.alcoholLog) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getAlcoholLog = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('alcoholLog');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json({ success: true, alcoholLog: sanitizeAlcoholLog(user.alcoholLog) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Drink catalog (types + standard sizes/ABV defaults) — frontend fetches this
// once instead of hardcoding ml/ABV values, so the picker UI (category ->
// size -> ml) stays server-driven.
exports.getDrinkCatalog = async (req, res) => {
  res.json({ success: true, catalog: DRINK_CATALOG });
};

// Atomic single-drink append — used by the category -> size -> log UI flow.
// Unlike saveAlcoholLog (full-map replace, used for bulk/manual edit), this
// only ever adds one session so two concurrent logs from the same user never
// clobber each other.
// Logic lives in services/activityLogService.js (also used by the AI coach).
exports.logAlcoholSession = async (req, res) => {
  try {
    const { session, day } = await require('../services/activityLogService').logAlcoholDrink(req.user._id, req.body || {});
    res.json({ success: true, session, alcoholLog: day });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
};

// Edit one already-logged drink (correcting volume/ABV/etc after the fact).
// No delete endpoint by design — mistakes get corrected, not erased, so the
// day's log stays an honest record rather than something users can scrub.
// Read-modify-write on the whole date entry (same pattern saveAlcoholLog already
// uses for the whole map) since Mixed-type array elements can't be targeted
// with a single atomic positional update.
exports.editAlcoholSession = async (req, res) => {
  try {
    const { date, sessionId } = req.params;
    if (!ALCOHOL_DATE_KEY_RE.test(date)) {
      return res.status(400).json({ message: 'date must be in YYYY-MM-DD format' });
    }

    const { drinkType, volumeMl, abv, name, context, mood, notes } = req.body || {};
    if (drinkType !== undefined && !isValidDrinkType(drinkType)) {
      return res.status(400).json({ message: 'Invalid drinkType' });
    }

    const user = await User.findById(req.user._id).select('alcoholLog');
    if (!user) return res.status(404).json({ message: 'User not found' });

    const plain = toPlainAlcoholLog(user.alcoholLog);
    const dayEntry = plain[date];
    const sessions = Array.isArray(dayEntry?.sessions) ? dayEntry.sessions : [];
    const idx = sessions.findIndex((s) => s.id === sessionId);
    if (idx === -1) {
      return res.status(404).json({ message: 'Session not found for that date' });
    }

    const existing = sessions[idx];
    const mergedVolumeMl = volumeMl !== undefined ? volumeMl : existing.volumeMl;
    const mergedAbv = abv !== undefined ? abv : existing.abv;

    // Same reject-not-clamp rule as creating a new session — an edit is a
    // fresh user submission too, not old data being displayed back.
    const validationError = validateDrinkInput(mergedVolumeMl, mergedAbv);
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const updatedSession = sanitizeSession({
      ...existing,
      drinkType: drinkType !== undefined ? drinkType : existing.drinkType,
      volumeMl: mergedVolumeMl,
      abv: mergedAbv,
      name: name !== undefined ? name : existing.name,
      context: context !== undefined ? context : existing.context,
      mood: mood !== undefined ? mood : existing.mood,
      notes: notes !== undefined ? notes : existing.notes,
      id: existing.id,
      time: existing.time
    });

    sessions[idx] = updatedSession;

    const units = Math.round(sessions.reduce((sum, s) => sum + (s.units || 0), 0) * 100) / 100;
    const totalVolumeMl = sessions.reduce((sum, s) => sum + (s.volumeMl || 0), 0);

    const path = `alcoholLog.${date}`;
    const updated = await User.findByIdAndUpdate(
      req.user._id,
      {
        $set: {
          [`${path}.sessions`]: sessions,
          [`${path}.units`]: units,
          [`${path}.totalVolumeMl`]: totalVolumeMl,
          [`${path}.count`]: sessions.length
        }
      },
      { new: true, runValidators: false }
    ).select('alcoholLog');

    await cache.delete(`dashboard:${req.user._id}`);
    require('../utils/scoreRecompute').triggerDailyScoreRecompute(req.user._id);

    res.json({ success: true, session: updatedSession, alcoholLog: toPlainAlcoholLog(updated.alcoholLog)[date] });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getAlcoholAnalytics = async (req, res) => {
  try {
    const { range = 'daily', date, startDate, endDate } = req.query;
    const result = await getAlcoholAnalyticsService(req.user._id, range, { date, startDate, endDate });
    res.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof AlcoholAnalyticsInputError) {
      return res.status(400).json({ message: error.message });
    }
    res.status(500).json({ message: error.message });
  }
};

// Returns a fresh signed URL for a report's original file (1hr validity, cached 55min)
exports.getReportFileUrl = async (req, res) => {
  try {
    const report = await HealthReport.findOne({ _id: req.params.id, user: req.user._id })
      .select('originalFile');
    if (!report) return res.status(404).json({ message: 'Report not found' });

    const rawUrl = report.originalFile?.cloudinaryUrl || report.originalFile?.path;
    if (!rawUrl) return res.status(404).json({ message: 'No file stored for this report' });

    const signedUrl = cloudinary.generateSignedUrl(rawUrl);
    if (!signedUrl) return res.status(500).json({ message: 'Could not generate signed URL' });

    res.json({ url: signedUrl, expiresIn: '1 hour' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};


// For tests: the background analysis, with the AI call stubbed by the test.
exports._processReportInternal = processReportInternal;
