const axios = require('axios');
const { robustJsonParse } = require('../utils/aiParser');
const UsageLog = require('../models/UsageLog');
const anthropicClient = require('../utils/anthropicClient');

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';

const CLAUDE_MODEL = 'claude-sonnet-4-6';
const CLAUDE_HAIKU_MODEL = 'claude-haiku-4-5';
const FALLBACK_MODEL = CLAUDE_MODEL;

exports.CLAUDE_MODEL = CLAUDE_MODEL;
exports.CLAUDE_HAIKU_MODEL = CLAUDE_HAIKU_MODEL;

const STREAM_THRESHOLD = 16000;

// Save usage log — fire-and-forget, never blocks the main response
const saveUsageLog = (data) => {
  UsageLog.create(data).catch(err =>
    console.error('UsageLog save failed:', err.message)
  );
};


const consumeSseStream = (stream) => new Promise((resolve, reject) => {
  let buffer = '';
  let text = '';
  let usage = {};
  let stopReason = null;

  stream.on('data', (chunk) => {
    buffer += chunk.toString('utf8');

    // Only process complete lines — a chunk can split an SSE frame anywhere.
    let newlineIdx;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);

      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;

      let evt;
      try { evt = JSON.parse(payload); } catch (e) { continue; }

      switch (evt.type) {
        case 'content_block_delta':
          if (evt.delta?.type === 'text_delta') text += evt.delta.text;
          break;
        case 'message_start':
          usage = { ...usage, ...(evt.message?.usage || {}) };
          break;
        case 'message_delta':
          if (evt.usage) usage = { ...usage, ...evt.usage };
          if (evt.delta?.stop_reason) stopReason = evt.delta.stop_reason;
          break;
        case 'error':
          reject(new Error(evt.error?.message || 'Anthropic stream error'));
          return;
      }
    }
  });

  stream.on('end', () => resolve({ text, usage, stopReason }));
  stream.on('error', reject);
});


const makeAnthropicRequestDetailed = async (messages, maxTokens = 4096, modelOverride = null, context = {}) => {
  const selectedModel = modelOverride || CLAUDE_MODEL;
  const startTime = Date.now();

  try {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    console.log(`🔄 Anthropic | Model: ${selectedModel} | MaxTokens: ${maxTokens} | Feature: ${context.feature || 'unknown'}`);

    let systemMessage = '';
    const filteredMessages = messages.filter(m => {
      if (m.role === 'system') { systemMessage = m.content; return false; }
      return true;
    });

    const requestTimeout = (process.env.VERCEL || process.env.VERCEL_ID) ? 280000 : 150000;
    const useStream = (maxTokens || 4000) > STREAM_THRESHOLD && anthropicClient.isStreamable();

    const response = await anthropicClient.postMessages(
      {
        model: selectedModel,
        system: systemMessage ? [{ type: 'text', text: systemMessage, cache_control: { type: 'ephemeral' } }] : undefined,
        messages: filteredMessages,
        max_tokens: maxTokens || 4000,
        temperature: 0,
        ...(useStream ? { stream: true } : {})
      },
      {
        headers: {
          'anthropic-beta': 'prompt-caching-2024-07-31',
          'Connection': 'close'
        },
        timeout: requestTimeout,
        // On a stream the timeout applies to response headers only, so a long
        // generation can't trip it — that's the point of streaming here.
        ...(useStream ? { responseType: 'stream' } : {})
      }
    );

    let text, usage, stopReason;
    if (useStream) {
      ({ text, usage, stopReason } = await consumeSseStream(response.data));
    } else {
      usage = response.data?.usage || {};
      stopReason = response.data?.stop_reason || null;
      text = response.data?.content?.[0]?.text;
    }

    const durationMs = Date.now() - startTime;

    console.log(`✅ Anthropic | in:${usage.input_tokens} out:${usage.output_tokens} cache_read:${usage.cache_read_input_tokens || 0} | stop:${stopReason} | ${durationMs}ms`);

    if (stopReason === 'max_tokens') {
      console.warn(`⚠️ Anthropic | Response hit max_tokens (${maxTokens}) for feature "${context.feature || 'unknown'}" — output is TRUNCATED.`);
    }

    // Log usage async — don't await
    saveUsageLog({
      userId:           context.userId   || null,
      feature:          context.feature  || 'other',
      reportId:         context.reportId || null,
      model:            selectedModel,
      inputTokens:      usage.input_tokens              || 0,
      outputTokens:     usage.output_tokens             || 0,
      cacheReadTokens:  usage.cache_read_input_tokens   || 0,
      cacheWriteTokens: usage.cache_creation_input_tokens || 0,
      durationMs,
      status: 'success',
    });

    if (typeof text === 'string' && text.length) return { text, stopReason, usage };
    throw new Error('Invalid response');

  } catch (error) {
    // When the request used responseType:'stream' (maxTokens > STREAM_THRESHOLD),
    // an error response's body arrives as an unconsumed Readable, not parsed
    // JSON — error.response.data.error.message is always undefined in that
    // case, silently swallowing the real reason and leaving only axios's
    // generic "Request failed with status code 400" in the logs. Buffer and
    // parse it here so streaming failures are as debuggable as non-streaming ones.
    let parsedErrorData = error.response?.data;
    if (parsedErrorData && typeof parsedErrorData.pipe === 'function') {
      try {
        const chunks = [];
        for await (const chunk of parsedErrorData) chunks.push(chunk);
        parsedErrorData = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (streamReadErr) {
        parsedErrorData = null;
      }
    }

    const errorMsg = parsedErrorData?.error?.message || error.message;
    const status = error.response?.status;
    const errorType = parsedErrorData?.error?.type;

    // Only a genuine "this model does not exist" is worth retrying elsewhere.
    // Matching /model/i caught overload and rate-limit messages too, silently
    // escalating cheap Haiku calls to Sonnet on transient failures.
    const modelMissing =
      (status === 404 || errorType === 'not_found_error') && /model/i.test(errorMsg);

    if (modelMissing && selectedModel !== FALLBACK_MODEL) {
      console.warn(`⚠️ Model unavailable (${selectedModel}). Retrying with ${FALLBACK_MODEL}...`);
      return makeAnthropicRequestDetailed(messages, maxTokens, FALLBACK_MODEL, context);
    }

    // Log failed call
    saveUsageLog({
      userId:    context.userId  || null,
      feature:   context.feature || 'other',
      reportId:  context.reportId || null,
      model:     selectedModel,
      durationMs: Date.now() - startTime,
      status:    'error',
      errorMessage: errorMsg.substring(0, 300),
    });

    console.error('❌ Anthropic Error:', errorMsg);
    throw new Error(`AI Analysis Failed: ${errorMsg}`);
  }
};

// Back-compat wrapper: most callers only want the text.
const makeAnthropicRequest = async (messages, maxTokens = 4096, modelOverride = null, context = {}) => {
  const { text } = await makeAnthropicRequestDetailed(messages, maxTokens, modelOverride, context);
  return text;
};

exports.makeAnthropicRequest = makeAnthropicRequest;
exports.makeAnthropicRequestDetailed = makeAnthropicRequestDetailed;

const HEALTH_ANALYSIS_PROMPT = `Analyze this health report as an expert medical AI. You MUST extract EVERY SINGLE health marker, lab result, and medical observation found in the report text without exception.

STEP 1 — GATEKEEPING (do this before anything else):
Decide whether the provided content is a REAL medical/healthcare document. Valid examples: lab test report, radiology report, prescription, discharge summary, clinical notes, pathology report, vaccination record, insurance/health card.
If it is NOT a medical/healthcare document, respond with this JSON ONLY, and nothing else:
{"isMedical": false, "detected": "<what this document most likely is>", "message": "This file does not contains any medical report please upload correct medical report for analyze. It looks like: <what this document most likely is>."}
Be conservative — only reject when you are confident it is not a medical/healthcare document. If it IS one, ignore this step entirely and produce the full analysis below.

STEP 2 — ANALYSIS (only if the document IS medical):
STRUCTURE:
{
  "patientName": "Name",
  "reportDate": "YYYY-MM-DD",
  "documentCategory": "lab_report",
  "documentType": "Blood Test",
  "patientAge": 30,
  "patientGender": "Male",
  "summary": "Short 3-5 bullet points (•).",
  "doctorSummary": "A detailed 200-300 word professional doctor's note written in a warm, empathetic but medically authoritative tone — as if a senior physician is sitting across from the patient and explaining their results face-to-face. Use paragraph breaks for readability. Use **Markdown bolding** for any specific bio-markers or critical values mentioned. The doctor should: (1) Start with a warm greeting without using any name, (2) Highlight what looks GOOD first to reassure the patient, (3) Then gently explain areas of concern with clear context — avoid scary medical jargon, use simple analogies where helpful (e.g. 'Your HDL is like a vacuum cleaner for your heart'), (4) Explain WHY certain values matter in plain language, (5) Give 2-3 specific, actionable lifestyle recommendations, (6) End with encouragement. Write in second person ('your', 'you'). Do NOT use bullet points — write flowing, conversational paragraphs. Make the patient feel understood, supported, and professionaly cared for.",
  "doctorAdvice": ["Specific advice 1 with reason", "Specific advice 2 with reason", "Specific advice 3 with reason"],
  "summaryPoints": ["Brief findings"],
  "keyFindings": ["finding1"],
  "metrics": {
    "MetricName": {
      "value": 14.2, 
      "unit": "unit", 
      "status": "normal/high/low", 
      "normalRange": "range",
      "whatIsThis": "1-line definition of this marker",
      "whatItDoes": "Detailed role this marker plays in the body",
      "lowHighImpact": "What it means when this value is low or high for health",
      "topFoods": ["Food1", "Food2", "Food3"],
      "symptoms": ["Symptom1", "Symptom2"]
    }
  },
  "deficiencies": [{"name": "Vit D", "severity": "mild/moderate/severe", "currentValue": "value", "normalRange": "range", "explanation": "Why this matters in simple terms"}],
  "recommendations": {"immediate": [], "lifestyle": []},
  "doctorConsultation": {"recommended": true, "urgency": "low", "specializations": ["Specialist"]}
}
CRITICAL: Extraction is your priority. Scan the entire report text and populate the "metrics" object with ALL found markers. For EACH metric, you MUST fill in whatIsThis, whatItDoes, lowHighImpact, topFoods, and symptoms.
IMPORTANT: Deficiency "severity" MUST be one of: "mild", "moderate", "severe".
IMPORTANT: The "doctorSummary" MUST be written like a real doctor talking to the patient. Do NOT write bullet points — write flowing, conversational paragraphs with Markdown bolding for emphasis. Be warm, professional, and thorough.
IMPORTANT: The "doctorAdvice" array MUST consist of 3-5 specific, actionable points derived directly from the user's specific bio-marker results. Include the "why" for each advice based on their clinical data. Avoid generic advice.
IMPORTANT: "documentCategory" MUST be exactly one of: "lab_report", "prescription", "scan", "doctor_notes", "vaccination", "insurance", "other". Detect from content: lab values/blood tests = "lab_report", medicines/drugs prescribed = "prescription", X-Ray/MRI/CT/Ultrasound/imaging = "scan", doctor consultation notes/discharge summary = "doctor_notes", vaccine records = "vaccination", insurance/ID documents = "insurance".
IMPORTANT: "documentType" is a short human-readable label like "Blood Test", "Prescription", "X-Ray", "MRI", "Ultrasound", "CBC Report", "Lipid Profile", "Thyroid Panel", "Discharge Summary", "Vaccination Record" etc. Detect from actual report content.`;


// What the report AI is told about the person (4 Dec). Never the user's name
// (privacy; the app adds it on screen). Their age, gender, conditions and
// medicines from HealthProfile help the advice fit, but the report may be a
// family member's, so the model uses them only when the report's age / gender
// fit. user = { _id, patientContext: { age, gender, conditions[], medicines[] } }.
const reportUserContext = (user = {}, reportType = 'general') => {
  const lines = [`Report type: ${reportType}`];
  const p = user && user.patientContext;
  if (p) {
    const parts = [
      p.age != null && `age ${p.age}`,
      p.gender,
      p.conditions && p.conditions.length && `conditions: ${p.conditions.join(', ')}`,
      p.medicines && p.medicines.length && `medicines: ${p.medicines.join(', ')}`,
    ].filter(Boolean);
    if (parts.length) {
      lines.push(`App user's health profile: ${parts.join('; ')}. The report may belong to a family member: use this profile only if the age and gender printed on the report fit it, otherwise ignore it. Never present it as a finding of this report.`);
    }
  }
  return lines.join('\n');
};
exports.reportUserContext = reportUserContext;

// Original single-call analysis. Still the default path (and the safety net for
// the fast pipeline below) — deliberately left exactly as it was.
const analyzeHealthReportLegacy = async (reportText, user = {}, fileData = null, reportType = 'general', context = {}) => {
  try {
    let userContext = reportUserContext(user, reportType);
    const userContent = [];
    const hasPdf = fileData?.buffer && fileData?.mimetype === 'application/pdf';
    const hasImage = fileData?.buffer && fileData?.mimetype?.startsWith('image/');
    const hasText = Boolean(reportText && reportText.trim());

    // Nothing to analyse — the file fetch failed or extraction produced nothing.
    // Bail before calling the API: sending just the context line would make the
    // model correctly answer "this isn't a medical document", which the caller
    // treats as a user error and discards the upload for. This is OUR failure,
    // so it must stay retryable (no NOT_MEDICAL code).
    if (!hasPdf && !hasImage && !hasText) {
      throw new Error('Report content unavailable for analysis (file fetch or text extraction failed).');
    }

    // Always include context; only include extracted text if there's no file (text-only fallback)
    if (!hasPdf && !hasImage && hasText) {
      userContent.push({ type: 'text', text: `${userContext}\n\nExtracted Text:\n${reportText.substring(0, 50000)}` });
    } else {
      userContent.push({ type: 'text', text: userContext });
    }

    if (hasPdf) {
      // Send PDF directly — Claude reads it natively, no need to also send extracted text
      userContent.push({
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: fileData.buffer.toString('base64')
        }
      });
    } else if (hasImage) {
      userContent.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: fileData.mimetype,
          data: fileData.buffer.toString('base64')
        }
      });
    }

    // The "is this actually a medical document?" gate is STEP 1 of the analysis
    // prompt rather than a separate Haiku call. That call re-uploaded the whole
    // PDF/image a second time and judged from only the first 3000 characters of
    // text; folding it in halves document tokens, removes a full round-trip from
    // every upload, and lets the gate see the entire document.
    const messages = [{ role: 'system', content: HEALTH_ANALYSIS_PROMPT }, { role: 'user', content: userContent }];

    // 32K, streamed. The prompt demands every marker with five prose fields
    // each, so a 25-30 marker panel needs far more than the old 8K budget —
    // which truncated mid-object and silently lost the tail of the metrics.
    const { text: content, stopReason } = await makeAnthropicRequestDetailed(messages, 32000, null, {
      feature: context.feature || 'analyze_report',
      userId: user?._id || context.userId || null,
      reportId: context.reportId || null,
    });

    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error(
        'Unable to read this as a structured medical report. Please upload a clear medical report (lab, prescription, radiology, or discharge summary).'
      );
    }

    const parsed = robustJsonParse(jsonMatch[0]);

    // STEP 1 verdict: the model decided this isn't a medical document.
    // Tagged so the caller can distinguish "the user uploaded the wrong file"
    // (their mistake — discarding it is fine) from "our AI call failed"
    // (our problem — the upload must be kept and retried).
    if (parsed && parsed.isMedical === false) {
      const rejection = new Error(
        parsed.message ||
          'This file does not contains any medical report please upload correct medical report for analyze.'
      );
      rejection.code = 'NOT_MEDICAL';
      throw rejection;
    }

    // Even at 32K a pathological report can truncate. Flag it on the result so
    // the caller can record it, rather than letting the JSON-repair path quietly
    // hand back a partial metric set as if it were complete.
    if (stopReason === 'max_tokens') {
      console.warn(`⚠️ Analysis truncated for report ${context.reportId || '(unknown)'} — metric list may be incomplete.`);
      if (parsed && typeof parsed === 'object') parsed.__truncated = true;
    }

    return parsed;
  } catch (error) {
    throw error;
  }
};

// ===========================================================================
// FAST REPORT PIPELINE  (opt-in: FAST_REPORT_PIPELINE=true)
//
// The legacy path asks ONE model call to write everything, including five
// generic prose fields per marker (whatIsThis, whatItDoes, ...) that are the
// same for every patient. That is ~75% of the output tokens, and output tokens
// are what latency is made of. Here the work is split by what actually needs AI
// for THIS report:
//
//   core       (parallel)  gate + metadata + metrics{value,unit,status,normalRange}
//   narrative  (parallel)  summary, doctor note, advice, deficiencies, ...
//   knowledge  (after core) the five generic fields, from the MetricKnowledge
//                           store (L1 -> Redis -> Mongo -> Haiku on first sight)
//
// The assembled result has exactly the same shape as the legacy output.
// ===========================================================================

const envFlag = (name) => /^(1|true|yes|on)$/i.test(String(process.env[name] || '').trim());

const GATE_STEP = `STEP 1 — GATEKEEPING (do this before anything else):
Decide whether the provided content is a REAL medical/healthcare document. Valid examples: lab test report, radiology report, prescription, discharge summary, clinical notes, pathology report, vaccination record, insurance/health card.
If it is NOT a medical/healthcare document, respond with this JSON ONLY, and nothing else:
{"isMedical": false, "detected": "<what this document most likely is>", "message": "This file does not contains any medical report please upload correct medical report for analyze. It looks like: <what this document most likely is>."}
Be conservative — only reject when you are confident it is not a medical/healthcare document. If it IS one, ignore this step entirely and produce the analysis below.`;

const REPORT_CORE_PROMPT = `Extract the structured data from this health report as an expert medical AI. You MUST extract EVERY SINGLE health marker, lab result, and medical observation found in the report without exception.

${GATE_STEP}

STEP 2 — EXTRACTION (only if the document IS medical). Return ONLY this JSON, nothing else:
{
  "patientName": "Name",
  "reportDate": "YYYY-MM-DD",
  "documentCategory": "lab_report",
  "documentType": "Blood Test",
  "patientAge": 30,
  "patientGender": "Male",
  "metrics": {
    "MetricName": {
      "value": 14.2,
      "unit": "unit",
      "status": "normal/high/low",
      "normalRange": "range"
    }
  }
}
IMPORTANT: "normalRange" is the NORMAL / reference range for that marker. If the report prints category thresholds (normal / pre-diabetic / diabetic, desirable / borderline / high, etc.), include them all in one string, e.g. "Below 140 mg/dL (Normal); 140–199 mg/dL (Pre-diabetic); ≥200 mg/dL (Diabetes)". Never give only a disease cut-off as the range.
CRITICAL: Extraction is your priority. Scan the entire report and populate the "metrics" object with ALL found markers. Give ONLY value, unit, status and normalRange for each — no descriptions.
IMPORTANT: "patientAge" (years, number) and "patientGender" ("Male" / "Female") exactly as printed on the report; null when not printed. Never guess.
IMPORTANT: "documentCategory" MUST be exactly one of: "lab_report", "prescription", "scan", "doctor_notes", "vaccination", "insurance", "other". Detect from content: lab values/blood tests = "lab_report", medicines/drugs prescribed = "prescription", X-Ray/MRI/CT/Ultrasound/imaging = "scan", doctor consultation notes/discharge summary = "doctor_notes", vaccine records = "vaccination", insurance/ID documents = "insurance".
IMPORTANT: "documentType" is a short human-readable label like "Blood Test", "Prescription", "X-Ray", "MRI", "Ultrasound", "CBC Report", "Lipid Profile", "Thyroid Panel", "Discharge Summary", "Vaccination Record" etc. Detect from actual report content.`;

// The patient-facing analysis is split into three independent calls that run in
// parallel. Output tokens are what take time, so three ~600-token calls finish
// in roughly a third of the time of one ~1800-token call. Each call reads the
// same document; together they produce exactly the fields the single legacy
// prompt used to.
const narrativeIntro = (part, what) => `Analyze this health report as an expert medical AI and write the patient-facing analysis — PART ${part}: ${what}.`;
// The medical-document gate lives in the core call ONLY. Four independent gates meant four chances for a
// spurious "not medical" verdict to delete a valid upload, so the narrative parts are told the document is verified.
const NARRATIVE_NOTE = `This document has already been verified as a real medical document — do not question that. Do NOT include a "metrics" object — the marker table is extracted separately. Return ONLY the JSON below, nothing else.`;

const REPORT_NARRATIVE_NOTE_PROMPT = `${narrativeIntro('A', "the doctor's note")}

${NARRATIVE_NOTE}
{
  "doctorSummary": "A detailed 200-300 word professional doctor's note written in a warm, empathetic but medically authoritative tone — as if a senior physician is sitting across from the patient and explaining their results face-to-face. Use paragraph breaks for readability. Use **Markdown bolding** for any specific bio-markers or critical values mentioned. The doctor should: (1) Start with a warm greeting without using any name, (2) Highlight what looks GOOD first to reassure the patient, (3) Then gently explain areas of concern with clear context — avoid scary medical jargon, use simple analogies where helpful (e.g. 'Your HDL is like a vacuum cleaner for your heart'), (4) Explain WHY certain values matter in plain language, (5) Give 2-3 specific, actionable lifestyle recommendations, (6) End with encouragement. Write in second person ('your', 'you'). Do NOT use bullet points — write flowing, conversational paragraphs. Make the patient feel understood, supported, and professionaly cared for."
}
IMPORTANT: The "doctorSummary" MUST be written like a real doctor talking to the patient. Do NOT write bullet points — write flowing, conversational paragraphs with Markdown bolding for emphasis. Be warm, professional, and thorough.`;

const REPORT_NARRATIVE_OVERVIEW_PROMPT = `${narrativeIntro('B', 'summary, key findings and advice')}

${NARRATIVE_NOTE}
{
  "summary": "Short 3-5 bullet points (•).",
  "doctorAdvice": ["Specific advice 1 with reason", "Specific advice 2 with reason", "Specific advice 3 with reason"],
  "summaryPoints": ["Brief findings"],
  "keyFindings": ["finding1"]
}
IMPORTANT: The "doctorAdvice" array MUST consist of 3-5 specific, actionable points derived directly from the user's specific bio-marker results. Include the "why" for each advice based on their clinical data. Avoid generic advice.`;

const REPORT_NARRATIVE_CLINICAL_PROMPT = `${narrativeIntro('C', 'deficiencies, recommendations and doctor consultation')}

${NARRATIVE_NOTE}
{
  "deficiencies": [{"name": "Vit D", "severity": "mild/moderate/severe", "currentValue": "value", "normalRange": "range", "explanation": "Why this matters in simple terms"}],
  "recommendations": {"immediate": [], "lifestyle": []},
  "doctorConsultation": {"recommended": true, "urgency": "low", "specializations": ["Specialist"]}
}
IMPORTANT: Deficiency "severity" MUST be one of: "mild", "moderate", "severe".`;

const pipelineError = (message) => {
  const err = new Error(message);
  err.pipelineError = true; // lets the dispatcher fall back to the legacy path
  return err;
};

const notMedicalError = (parsed) => {
  const rejection = new Error(
    parsed.message ||
      'This file does not contains any medical report please upload correct medical report for analyze.'
  );
  rejection.code = 'NOT_MEDICAL';
  return rejection;
};

// Text pulled from a PDF is only trusted over the native PDF when it clearly
// contains lab-style content (enough text AND numbers).
const isUsableExtractedText = (text) => {
  if (typeof text !== 'string' || text.length < 400) return false;
  return (text.match(/\d/g) || []).length >= 20;
};

/** Same input rules as the legacy path; text-only PDFs are opt-in (REPORT_TEXT_FIRST). */
const buildAnalysisContent = (reportText, user, fileData, reportType) => {
  const hasPdf = fileData?.buffer && fileData?.mimetype === 'application/pdf';
  const hasImage = fileData?.buffer && fileData?.mimetype?.startsWith('image/');
  const hasText = Boolean(reportText && reportText.trim());

  if (!hasPdf && !hasImage && !hasText) {
    throw new Error('Report content unavailable for analysis (file fetch or text extraction failed).');
  }

  const userContext = reportUserContext(user, reportType);
  const textOnly = hasText && (
    (!hasPdf && !hasImage) ||
    (hasPdf && envFlag('REPORT_TEXT_FIRST') && isUsableExtractedText(reportText))
  );

  if (textOnly) {
    return [{ type: 'text', text: `${userContext}\n\nExtracted Text:\n${reportText.substring(0, 50000)}` }];
  }

  const content = [{ type: 'text', text: userContext }];
  if (hasPdf) {
    content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: fileData.buffer.toString('base64') } });
  } else {
    content.push({ type: 'image', source: { type: 'base64', media_type: fileData.mimetype, data: fileData.buffer.toString('base64') } });
  }
  return content;
};

const parseModelJson = (text, label) => {
  const match = typeof text === 'string' ? text.match(/\{[\s\S]*\}/) : null;
  if (!match) throw pipelineError(`${label}: model returned no JSON object`);
  let parsed;
  try { parsed = robustJsonParse(match[0]); }
  catch (e) { throw pipelineError(`${label}: ${e.message}`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw pipelineError(`${label}: model JSON is not an object`);
  }
  return parsed;
};

const asString = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.filter(x => typeof x === 'string').join('\n') : '');
const asStringArray = (v) => (Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? [v] : []));

async function runCoreExtraction(content, user, context) {
  // A "not a medical document" verdict deletes the user's upload, and the model
  // is not perfectly deterministic: the same valid report has been rejected once
  // and accepted on re-upload. So a rejection must be confirmed by a second,
  // independent call; any accept in between wins.
  let parsed;
  let stopReason;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await makeAnthropicRequestDetailed(
      [{ role: 'system', content: REPORT_CORE_PROMPT }, { role: 'user', content }],
      8000,
      process.env.REPORT_CORE_MODEL || CLAUDE_MODEL,
      { feature: context.feature || 'analyze_report', userId: user?._id || context.userId || null, reportId: context.reportId || null }
    );
    stopReason = res.stopReason;
    parsed = parseModelJson(res.text, 'core');
    if (parsed.isMedical !== false) break;
    if (attempt === 2) throw notMedicalError(parsed);
    console.warn(`⚠️ [FastPipeline] Core gate said "not medical" for report ${context.reportId || '(unknown)'} (${parsed.detected || 'n/a'}) — confirming with a second pass.`);
  }

  const metrics = parsed.metrics;
  if (metrics !== undefined && (typeof metrics !== 'object' || metrics === null || Array.isArray(metrics))) {
    throw pipelineError('core: "metrics" is not an object');
  }

  return {
    patientName: parsed.patientName,
    reportDate: parsed.reportDate,
    documentCategory: parsed.documentCategory,
    documentType: parsed.documentType,
    patientAge: parsed.patientAge ?? null,
    patientGender: parsed.patientGender ?? null,
    metrics: metrics || {},
    truncated: stopReason === 'max_tokens',
  };
}

async function runNarrativePart(label, systemPrompt, maxTokens, content, user, context) {
  const { text } = await makeAnthropicRequestDetailed(
    [{ role: 'system', content: systemPrompt }, { role: 'user', content }],
    maxTokens,
    process.env.REPORT_NARRATIVE_MODEL || CLAUDE_MODEL,
    { feature: context.feature || 'analyze_report', userId: user?._id || context.userId || null, reportId: context.reportId || null }
  );
  const parsed = parseModelJson(text, label);
  if (parsed.isMedical === false) throw pipelineError(`${label}: unexpected medical-gate verdict`);
  return parsed;
}

const asObject = (v, fallback) => ((v && typeof v === 'object' && !Array.isArray(v)) ? v : fallback);

async function runNarrative(content, user, context) {
  const [note, overview, clinical] = await Promise.all([
    runNarrativePart('narrative-note', REPORT_NARRATIVE_NOTE_PROMPT, 1500, content, user, context),
    runNarrativePart('narrative-overview', REPORT_NARRATIVE_OVERVIEW_PROMPT, 2500, content, user, context),
    runNarrativePart('narrative-clinical', REPORT_NARRATIVE_CLINICAL_PROMPT, 2500, content, user, context),
  ]);

  return {
    summary: asString(overview.summary),
    doctorSummary: asString(note.doctorSummary),
    doctorAdvice: asStringArray(overview.doctorAdvice),
    summaryPoints: asStringArray(overview.summaryPoints),
    keyFindings: asStringArray(overview.keyFindings),
    deficiencies: Array.isArray(clinical.deficiencies) ? clinical.deficiencies : [],
    recommendations: asObject(clinical.recommendations, { immediate: [], lifestyle: [] }),
    doctorConsultation: asObject(clinical.doctorConsultation, { recommended: false, urgency: 'low', specializations: [] }),
  };
}

/**
 * Best-effort repair when the knowledge store could not supply some markers
 * (AI down/timeout): retry shortly after and patch only still-empty fields on
 * the saved report. A miss here is never fatal — the report is already usable.
 */
function scheduleKnowledgeBackfill(reportId, names) {
  const timer = setTimeout(async () => {
    try {
      const { resolveMetricKnowledge, knowledgeKey, KNOWLEDGE_FIELDS } = require('./metricKnowledgeService');
      const HealthReport = require('../models/HealthReport');
      const { map } = await resolveMetricKnowledge(names);
      if (!map.size) return;

      const report = await HealthReport.findOne({ _id: reportId, status: 'completed' }).select('user aiAnalysis.metrics').lean();
      const saved = report?.aiAnalysis?.metrics;
      if (!saved) return;

      const $set = {};
      for (const [name, metric] of Object.entries(saved)) {
        if (name.includes('.') || name.startsWith('$')) continue; // not addressable via $set paths
        const known = map.get(knowledgeKey(name));
        if (!known || (metric && metric.whatItDoes)) continue;
        for (const field of KNOWLEDGE_FIELDS) $set[`aiAnalysis.metrics.${name}.${field}`] = known[field];
      }
      if (Object.keys($set).length) {
        await HealthReport.updateOne({ _id: reportId }, { $set });
        console.log(`📚 [Backfill] Filled knowledge for report ${reportId}`);
        await require('../utils/cacheKeys').invalidateUserHealthCache(report.user);
      }
    } catch (err) {
      console.warn(`[Backfill] Skipped for report ${reportId}: ${err.message}`);
    }
  }, 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

async function analyzeHealthReportFast(reportText, user = {}, fileData = null, reportType = 'general', context = {}) {
  const startedAt = Date.now();
  const { resolveMetricKnowledge, mergeKnowledgeIntoMetrics } = require('./metricKnowledgeService');

  const content = buildAnalysisContent(reportText, user, fileData, reportType);

  // Core -> knowledge is one chain; narrative runs alongside it. Total latency
  // is the slower chain (normally the narrative), not the sum.
  const coreChain = runCoreExtraction(content, user, context).then(async (core) => {
    const coreMs = Date.now() - startedAt;
    const { map, missing } = await resolveMetricKnowledge(Object.keys(core.metrics));
    return { core, coreMs, knowledgeMs: Date.now() - startedAt - coreMs, map, missing };
  });
  const narrativeChain = runNarrative(content, user, context).then((n) => ({ n, narrativeMs: Date.now() - startedAt }));

  // Core is awaited first so its verdict (NOT_MEDICAL, bad JSON) always wins over
  // any narrative failure; the narrative outcome is captured so it can never
  // surface as an unhandled rejection while core is still running.
  const narrativeOutcome = narrativeChain.then((value) => ({ value }), (error) => ({ error }));
  const { core, coreMs, knowledgeMs, map, missing } = await coreChain;
  const narrativeResult = await narrativeOutcome;
  if (narrativeResult.error) throw narrativeResult.error;
  const { n, narrativeMs } = narrativeResult.value;

  const result = {
    patientName: core.patientName,
    reportDate: core.reportDate,
    documentCategory: core.documentCategory,
    documentType: core.documentType,
    patientAge: core.patientAge,
    patientGender: core.patientGender,
    summary: n.summary,
    doctorSummary: n.doctorSummary,
    doctorAdvice: n.doctorAdvice,
    summaryPoints: n.summaryPoints,
    keyFindings: n.keyFindings,
    metrics: mergeKnowledgeIntoMetrics(core.metrics, map),
    deficiencies: n.deficiencies,
    recommendations: n.recommendations,
    doctorConsultation: n.doctorConsultation,
  };

  if (core.truncated) {
    console.warn(`⚠️ Core extraction truncated for report ${context.reportId || '(unknown)'} — metric list may be incomplete.`);
    result.__truncated = true;
  }
  if (missing.length && context.reportId) scheduleKnowledgeBackfill(context.reportId, missing);

  console.log(`⚡ [FastPipeline] total:${Date.now() - startedAt}ms core:${coreMs}ms +knowledge:${knowledgeMs}ms (${Object.keys(core.metrics).length} markers, ${missing.length} unresolved) narrative:${narrativeMs}ms`);
  return result;
}

exports.analyzeHealthReport = async (reportText, user = {}, fileData = null, reportType = 'general', context = {}) => {
  if (!envFlag('FAST_REPORT_PIPELINE')) {
    return analyzeHealthReportLegacy(reportText, user, fileData, reportType, context);
  }
  try {
    return await analyzeHealthReportFast(reportText, user, fileData, reportType, context);
  } catch (err) {
    // Only a malformed/unusable model response falls back (that is a pipeline
    // problem the legacy prompt may not share). Real rejections (NOT_MEDICAL),
    // missing content and API errors keep their original behaviour.
    if (err?.pipelineError) {
      console.warn(`⚠️ [FastPipeline] ${err.message} — falling back to the legacy analysis path.`);
      return analyzeHealthReportLegacy(reportText, user, fileData, reportType, context);
    }
    throw err;
  }
};

exports.compareReports = async (currentReport, previousReport, context = {}) => {
  try {
    const prompt = `Compare: ${JSON.stringify(currentReport.aiAnalysis?.metrics)} and ${JSON.stringify(previousReport.aiAnalysis?.metrics)}. Return JSON {"overallTrend": "improving/declining"}`;
    const content = await makeAnthropicRequest([{ role: 'user', content: prompt }], 1000, CLAUDE_HAIKU_MODEL, { feature: 'compare_reports', ...context });
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    return jsonMatch ? robustJsonParse(jsonMatch[0]) : { overallTrend: 'stable' };
  } catch (e) { return { overallTrend: 'unknown' }; }
};

// Build structured metric context for citation-aware prompting
const buildReportContext = (report) => {
  const metrics = report.aiAnalysis?.metrics || {};
  const metricLines = Object.entries(metrics).map(([name, m]) => {
    const val   = m?.value   ?? m?.result ?? '?';
    const unit  = m?.unit    ?? '';
    const range = m?.normalRange ?? 'N/A';
    const status = m?.status ?? 'unknown';
    return `  - [[metric:${name}]] ${name}: ${val} ${unit} (Normal: ${range}) — ${status}`;
  }).join('\n');

  const reportMeta = [
    `Report ID: [[report:${report._id}]]`,
    `Type: ${report.reportType || 'Lab Report'}`,
    `Date: ${report.reportDate ? new Date(report.reportDate).toDateString() : 'Unknown'}`,
  ].join(' | ');

  return { metricLines, reportMeta, metricCount: Object.keys(metrics).length };
};

// Parse [[metric:Name]] and [[report:id]] citations from AI response
const parseCitations = (text, report) => {
  const sources = [];
  const metrics = report.aiAnalysis?.metrics || {};
  const seen = new Set();

  const metricMatches = [...text.matchAll(/\[\[metric:([^\]]+)\]\]/g)];
  metricMatches.forEach(([, name]) => {
    if (seen.has(`metric:${name}`)) return;
    seen.add(`metric:${name}`);
    const m = metrics[name] || Object.entries(metrics).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
    sources.push({
      type:   'metric',
      id:     name,
      label:  name,
      value:  m ? `${m.value ?? m.result ?? ''} ${m.unit ?? ''}`.trim() : null,
      range:  m?.normalRange ?? null,
      status: m?.status ?? null,
      reportId: String(report._id),
    });
  });

  const reportMatches = [...text.matchAll(/\[\[report:([^\]]+)\]\]/g)];
  reportMatches.forEach(([, id]) => {
    if (seen.has(`report:${id}`)) return;
    seen.add(`report:${id}`);
    sources.push({
      type:  'report',
      id,
      label: `${report.reportType || 'Report'} — ${report.reportDate ? new Date(report.reportDate).toDateString() : ''}`,
      reportId: String(report._id),
    });
  });

  // Clean tags from visible text
  const cleanText = text.replace(/\[\[(?:metric|report):[^\]]+\]\]/g, (match) => {
    const name = match.replace(/\[\[(?:metric|report):/, '').replace(']]', '');
    return `**${name}**`;
  });

  return { cleanText, sources };
};

exports.chatWithReport = async (report, message, chatHistory, context = {}) => {
  try {
    const { metricLines, reportMeta, metricCount } = buildReportContext(report);

    const systemPrompt = `You are a medical AI assistant. Answer questions ONLY based on the patient's actual report data below. Never fabricate values.

REPORT CONTEXT:
${reportMeta}

METRICS (${metricCount} found):
${metricLines || '  (No metrics extracted)'}

SUMMARY: ${report.aiAnalysis?.summary || 'Not available'}

CITATION RULES — MANDATORY:
- When you mention any metric value, tag it: [[metric:MetricName]]
- When referencing this report overall, tag it: [[report:${report._id}]]
- Example: "Your [[metric:Hemoglobin]] is 9.2 g/dL which is below normal range."
- Always cite — never state a health value without its [[metric:...]] tag
- Keep answers concise, empathetic, and in simple language`;

    const rawResponse = await makeAnthropicRequest(
      [{ role: 'system', content: systemPrompt }, ...chatHistory.slice(-6), { role: 'user', content: message }],
      1000, CLAUDE_HAIKU_MODEL, { feature: 'chat_about_report', ...context }
    );

    return parseCitations(rawResponse, report);
  } catch (e) {
    console.error('chatWithReport error:', e.message);
    return { cleanText: "I'm having trouble analyzing right now. Please try again.", sources: [] };
  }
};

exports.generateMetricInfo = async (metricName, metricValue, normalRange, unit, context = {}) => {
  try {
    const prompt = `Provide a professional medical explanation for the health metric "${metricName}" with a current value of ${metricValue} ${unit} (Normal Range: ${normalRange}).

    Return ONLY a JSON object with this structure:
    {
      "en": {
        "whatIsIt": "A concise 1-sentence medical definition.",
        "whatItDoes": "Detailed explanation of its physiological role.",
        "significance": "What the current status (${metricValue} ${unit}) specifically means for health.",
        "dietaryTips": ["Food 1", "Food 2", "Food 3"],
        "symptoms": ["Symptom 1", "Symptom 2"],
        "actions": ["Action 1", "Action 2"]
      }
    }`;

    const content = await makeAnthropicRequest([{ role: 'user', content: prompt }], 1200, CLAUDE_HAIKU_MODEL, { feature: 'metric_info', ...context });
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    return jsonMatch ? robustJsonParse(jsonMatch[0]) : null;
  } catch (e) {
    console.error('generateMetricInfo error:', e);
    return null;
  }
};

exports.generateVitalsInsights = async (metricType, history, user, context = {}) => {
  try {
    const prompt = `Insights for ${metricType}: ${JSON.stringify(history)}. JSON {"analysis": ""}`;
    const content = await makeAnthropicRequest([{ role: 'user', content: prompt }], 800, CLAUDE_HAIKU_MODEL, { feature: 'vitals_insights', userId: user?._id, ...context });
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    return jsonMatch ? robustJsonParse(jsonMatch[0]) : null;
  } catch (e) { return null; }
};

// Short plain-language summary of today's blended Health Score — always
// generated (see getHealthScoreInsight in healthController.js), cached 24h
// per user/day/score so it stays cheap despite running on every score.
exports.generateHealthScoreInsight = async (score, normalRange, breakdown, direction, context = {}) => {
  try {
    const positionLine = direction === 'normal'
      ? `which is within the normal healthy range of ${normalRange.min}-${normalRange.max}`
      : `which is ${direction} the normal healthy range of ${normalRange.min}-${normalRange.max}`;
    const prompt = `A health app user's daily Health Score is ${score}/100, ${positionLine}. Today's activity breakdown: ${JSON.stringify(breakdown)}. In 1-2 short, encouraging, plain-language sentences (no medical jargon), explain what's likely driving this score and one simple suggestion. Respond as JSON {"insight": ""}`;
    const content = await makeAnthropicRequest([{ role: 'user', content: prompt }], 300, CLAUDE_HAIKU_MODEL, { feature: 'health_score_insight', ...context });
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    return jsonMatch ? robustJsonParse(jsonMatch[0]) : null;
  } catch (e) { return null; }
};

exports.generateHealthDNA = async (userData, metricsSummary, recentTrends) => {
  try {
    const prompt = `Create a "Complete Health DNA Profile" for ${userData.name}.
    Context:
    - User Profile: ${JSON.stringify(userData)}
    - Aggregated Lab Metrics: ${JSON.stringify(metricsSummary)}
    - Recent Vitals Trends: ${JSON.stringify(recentTrends)}

    Return ONLY a JSON object with this structure:
    {
      "personality": {
        "title": "Short catchy title (e.g. The Balanced Athlete)",
        "motto": "A health motto",
        "description": "2-3 sentences describing their current health state/archetype"
      },
      "organHealth": [
        { "organ": "Heart", "score": 85, "status": "Optimal", "detail": "Detail based on BP/Heart rate" },
        { "organ": "Kidneys", "score": 75, "status": "Good", "detail": "Detail based on Urea/Creatinine" },
        { "organ": "Metabolism", "score": 60, "status": "Needs Focus", "detail": "Detail based on Glucose/A1c" }
      ],
      "riskAssessment": [
        { "hazard": "Diabetes", "riskLevel": "Moderate", "trend": "Increasing", "prevention": "Top advice" }
      ],
      "nutritionalGaps": {
        "critical": ["Vitamin D"],
        "optimal": ["Iron"],
        "advice": "Summary dietary advice"
      },
      "healthStory": "A long-form, 200-word personalized narrative of their health journey based on all data. Mention improvements or areas of regression."
    }`;
    
    const content = await makeAnthropicRequest([{ role: 'user', content: prompt }], 2500, CLAUDE_MODEL, {
      feature: 'health_dna',
    });
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    return jsonMatch ? robustJsonParse(jsonMatch[0]) : null;
  } catch (e) {
    console.error('generateHealthDNA error:', e);
    return null;
  }
};

