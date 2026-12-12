const fs = require('fs');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Doctor = require('../models/Doctor');
const HealthGoal = require('../models/HealthGoal');
const healthGoalService = require('../services/healthGoalService');
const { profileOf, viewOf } = require('../modules/health-profile/services/profileReadService'); // health facts from HealthProfile (only source)
const cloudinary = require('../services/cloudinary');
const Otp = require('../models/Otp');
const phoneOtpService = require('../services/phoneOtpService');
const { logActivity } = require('../utils/activityLogger');
const gamificationService = require('../services/gamificationService');
const RefreshToken = require('../models/RefreshToken');
const { upsertToken, deactivateToken } = require('../services/fcmTokenService');
const WaitlistUserEmail = require('../models/WaitlistUserEmail');
const shopifyOfferService = require('../services/shopifyOfferService');
const shareholderOfferService = require('../services/shareholderOfferService');
const { deriveRegionFromState, canonicalizeStateName } = require('../config/indiaRegions');
const PersonalizedDietPlan = require('../models/PersonalizedDietPlan');
const NotificationPreference = require('../models/NotificationPreference');
const { normalizeDietaryPreference } = require('../utils/dietaryPreference');
const { reconcileFoodPreferences } = require('../utils/dietConstraints');
const profileSync = require('../modules/health-profile/services/profileSync');
const crypto = require('crypto')

// Short-lived access token — 15 minutes
const generateAccessToken = (id) =>
  jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '15m' });

// Long-lived refresh token — opaque random string stored in DB
const generateRefreshToken = () => crypto.randomBytes(40).toString('hex');

// Legacy alias so existing register/doctor flows still work
const generateToken = generateAccessToken;

// Shared by every account-creation path (password register, Google, Apple) so a
// waitlisted/trial-eligible signup gets the same treatment no matter how they sign
// up — previously only the password-register path granted the trial, so a
// waitlisted user signing up via Google or Apple silently landed on plain 'free'.
// `email` must already be lowercased/trimmed (all three call sites do this).
// Every cohort gets the same 14-day trial now — isWaitlistedUser no longer affects
// trial length, it's kept purely as a historical/analytics marker (previously
// waitlisted/old users got 30 days; see scripts/fixFreeTrialExpiry.js for the
// one-time correction applied to accounts granted under the old 30-day rule).
const TRIAL_DAYS = 14;
const buildTrialGrant = async (email) => {
  const waitlistEntry = email ? await WaitlistUserEmail.findOne({ email }) : null;
  const isWaitlistedUser = Boolean(waitlistEntry);
  const trialEnd = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000);

  return {
    waitlistEntry,
    isWaitlistedUser,
    subscription: {
      plan: 'free_trial',
      status: 'active',
      startDate: new Date(),
      currentPeriodEnd: trialEnd,
      endDate: trialEnd,
      autoRenew: false,
    },
  };
};

const markWaitlistConverted = (waitlistEntry) => {
  if (!waitlistEntry) return;
  waitlistEntry.markAsConverted().catch((e) => console.error('Waitlist markAsConverted failed:', e.message));
};

// Apple's JWKS (https://appleid.apple.com/auth/keys) rotates rarely — cache
// it for an hour instead of fetching on every sign-in.
let appleJwksCache = { keys: null, fetchedAt: 0 };
const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';
const APPLE_JWKS_TTL_MS = 60 * 60 * 1000;

const getApplePublicKey = async (kid) => {
  if (!appleJwksCache.keys || Date.now() - appleJwksCache.fetchedAt > APPLE_JWKS_TTL_MS) {
    const { data } = await axios.get(APPLE_JWKS_URL);
    appleJwksCache = { keys: data.keys, fetchedAt: Date.now() };
  }
  const jwk = appleJwksCache.keys.find((key) => key.kid === kid);
  if (!jwk) throw new Error('Apple signing key not found');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
};

// Apple sends a signed JWT (unlike Google's access-token + REST-verify flow),
// so verification means: look up the signing key Apple used (by `kid` in the
// token header) from Apple's own JWKS, then verify the signature ourselves.
const verifyAppleIdToken = async (idToken) => {
  const decodedHeader = jwt.decode(idToken, { complete: true })?.header;
  if (!decodedHeader?.kid) throw new Error('Invalid Apple token header');
  const publicKey = await getApplePublicKey(decodedHeader.kid);
  return jwt.verify(idToken, publicKey, {
    algorithms: ['RS256'],
    issuer: 'https://appleid.apple.com',
  });
};

// DPDPA Section 9: a submitted age under 18 requires verifiable guardian
// consent before that profile data can be stored. "Verifiable" means the
// guardian entered a one-time code sent to their own inbox (see
// requestGuardianConsentOtp/verifyGuardianConsentOtp) — a client-submitted
// guardianConsent object is never trusted directly, only what's already on
// the user record from that verified flow. Returns an error message string
// if consent is missing/unverified, or null if the request may proceed.
const checkGuardianConsentRequired = (age, existingGuardianConsent) => {
  const numericAge = Number(age);
  if (!Number.isFinite(numericAge) || numericAge <= 0 || numericAge >= 18) return null;
  if (existingGuardianConsent?.given && existingGuardianConsent?.verifiedViaOtp) return null;
  return 'This profile indicates an age under 18. A parent/guardian must verify via the guardian consent step before this data can be saved.';
};

// Phone-first onboarding's "I agree to Take.Health's Privacy Policy" checkbox
// lands here — same user.consent field the post-login ConsentModal writes,
// so whichever flow a user goes through first satisfies the other too
// (ConsentGate only checks user.consent.given, not which path set it).
const recordPrivacyPolicyConsent = async (user, req) => {
  const ConsentLog = require('../models/ConsentLog');
  const CONSENT_VERSION = '1.0';
  user.consent = {
    given: true,
    version: CONSENT_VERSION,
    givenAt: new Date(),
    withdrawn: false,
    withdrawnAt: null,
  };
  // This used to only set user.consent, never the privacyPolicyAccepted
  // boolean — register() is the only other place that field gets written, so
  // every account created through this function (phone-OTP, Google, Apple)
  // stayed privacyPolicyAccepted:false forever despite having consented.
  user.privacyPolicyAccepted = true;
  await ConsentLog.create({
    userId: user._id,
    version: CONSENT_VERSION,
    action: 'granted',
    purposes: ['health_processing'],
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  }).catch((e) => console.error('Phone-onboarding ConsentLog failed:', e.message));
};

// What every one of register/phone-login/Apple/Google's "did the client send
// privacyPolicyAccepted:true" checks actually needs to do — first-time
// consent gets the full record (+ ConsentLog via recordPrivacyPolicyConsent
// above); a user who already has consent.given but whose
// privacyPolicyAccepted field was never backfilled (e.g. a Google account
// created before this flow called recordPrivacyPolicyConsent at all) just
// gets that one field synced, without logging a duplicate consent grant.
const applyPrivacyPolicyConsent = async (user, req, bodyFlag) => {
  if (bodyFlag !== true) return;
  if (!user.consent?.given) {
    await recordPrivacyPolicyConsent(user, req);
  } else if (!user.privacyPolicyAccepted) {
    user.privacyPolicyAccepted = true;
  }
};

// ---------------------------------------------------------------------------
// Single-device sessions
//
// An account is bound to one device at a time (User.device_id). The binding was
// previously only ever written at registration and cleared at logout — never
// compared, never re-bound — so an app uninstall without logging out left a
// stale binding that no later login could reclaim. These helpers do the
// comparison, and re-bind the account to whichever device just signed in.
// ---------------------------------------------------------------------------

// The mobile app sends this snake_case, the web client camelCase, and a native
// HTTP layer may only be able to set a header. Accept all of them.
const getIncomingDeviceId = (req) => {
  const raw =
    req.body?.device_id ?? req.body?.deviceId ??
    req.query?.device_id ?? req.query?.deviceId ??
    req.headers['x-device-id'];
  const value = typeof raw === 'string' ? raw.trim() : (raw ? String(raw) : '');
  return value || null;
};

// emailService.sendEmail never throws — it returns { success: false } — so a
// failed code email used to answer "code sent" while nothing was delivered.
const emailSendFailed = (res) => res.status(503).json({
  success: false,
  code: 'EMAIL_SEND_FAILED',
  message: 'We could not send the code to your email right now. Please try again in a few minutes.',
});

// Same snake_case/camelCase split as device_id — mobile sends fcm_token, web sends fcmToken.
const getIncomingFcmToken = (req) => {
  const raw = req.body?.fcmToken ?? req.body?.fcm_token;
  const value = typeof raw === 'string' ? raw.trim() : '';
  return value.length >= 20 ? value : null;
};

// Upserts the token so a device that already registered just gets its lastUsedAt
// bumped instead of creating a duplicate row. Fire-and-forget — a failed token
// save must never fail the login/register/profile response, and this collection
// is independent of the User document so it's safe to run in parallel.
const upsertFcmTokenRecord = (userId, token, req) => {
  upsertToken(userId, token, {
    platform: req.body?.platform,
    deviceLabel: req.body?.deviceLabel,
  }).catch((e) => console.error('FCM token save failed:', e.message));
};

// Sets the legacy single-token field on an in-memory User document (the caller
// must still `await user.save()`) and upserts the FCMToken collection record.
// IMPORTANT: this must mutate the same document instance the handler is about
// to save — a parallel `User.updateOne` here would race the handler's own
// `user.save()` and get silently overwritten by the stale in-memory value.
const captureFcmToken = (user, req) => {
  const token = getIncomingFcmToken(req);
  if (!token) return;
  user.fcmToken = token;
  upsertFcmTokenRecord(user._id, token, req);
};

// One tagged logger for the whole device-binding path, so the full story of a
// single login can be pulled out of the logs with `grep '\[device\]'`.
//
// Values are JSON.stringify'd on purpose: an id that differs only by trailing
// whitespace, or an empty string vs. a real null, is invisible in a plain log
// line and is exactly the kind of mismatch that causes a false conflict.
const deviceLog = (stage, req, extra = {}) => {
  const b = req.body || {};
  const q = req.query || {};
  console.log('[device]', stage, JSON.stringify({
    // Which field the client actually populated — tells us at a glance whether
    // the app is sending snake_case, camelCase, the header, or nothing at all.
    sources: {
      'body.device_id': b.device_id ?? null,
      'body.deviceId': b.deviceId ?? null,
      'query.device_id': q.device_id ?? null,
      'query.deviceId': q.deviceId ?? null,
      'header.x-device-id': req.headers?.['x-device-id'] ?? null,
    },
    resolved: getIncomingDeviceId(req),
    forceFlag: wantsDeviceReplace(req),
    userAgent: req.headers?.['user-agent'] ?? null,
    ...extra,
  }));
};

// Query-string flags arrive as strings, body flags as real booleans.
const isTruthyFlag = (v) => v === true || v === 'true' || v === 1 || v === '1';

// "Sign me in here and drop the other device." Honoured from the body or the
// query string, under either casing.
const wantsDeviceReplace = (req) =>
  ['forceLogin', 'force_login', 'replaceDevice', 'replace_device', 'force']
    .some((flag) => isTruthyFlag(req.body?.[flag]) || isTruthyFlag(req.query?.[flag]));

// Decides whether `user` may sign in from this request's device and re-binds the
// account when they may; returns a 409 payload when they may not.
//
// Callers must only reach this once credentials are verified — run any earlier
// and it would tell an anonymous caller whether an account has an active
// session.
const claimDevice = async (user, req) => {
  const incoming = getIncomingDeviceId(req);
  const stored = user.device_id || null;

  deviceLog('claimDevice:enter', req, {
    userId: String(user._id),
    storedRaw: user.device_id ?? null,
    stored,
    incoming,
    // The comparison that decides everything. If these differ only by
    // whitespace/case, the mismatch is a normalisation bug, not a real
    // second device.
    equal: stored === incoming,
    storedLen: stored ? stored.length : 0,
    incomingLen: incoming ? incoming.length : 0,
  });

  // Clients that don't report a device (the web app) keep the old behaviour:
  // never blocked, and they don't disturb an existing mobile binding.
  if (!incoming) {
    deviceLog('claimDevice:allow(no-device-reported)', req, { userId: String(user._id), stored });
    return { allowed: true };
  }

  const isSameDevice = stored === incoming;
  const isUnbound = !stored;

  if (!isSameDevice && !isUnbound && !wantsDeviceReplace(req)) {
    deviceLog('claimDevice:BLOCK', req, {
      userId: String(user._id),
      stored,
      incoming,
      reason: 'account bound to a different device and no force flag sent',
    });
    return {
      allowed: false,
      status: 409,
      body: {
        message: 'This account is already logged in on another device.',
        code: 'DEVICE_ALREADY_LOGGED_IN',
        // Tells the app it may retry the same call with forceLogin: true.
        canForceLogin: true,
      },
    };
  }

  // Taking the account off a different device ends that device's session —
  // revoke its refresh tokens so it can't silently keep working. The new
  // session's token is created after this point, so it survives.
  if (!isSameDevice && !isUnbound) {
    deviceLog('claimDevice:takeover', req, {
      userId: String(user._id),
      stored,
      incoming,
      note: 'force flag present — revoking refresh tokens of the previous device',
    });
    await RefreshToken.deleteMany({ userId: user._id });
  }

  // Re-bind on every accepted login, same-device included: that is what makes a
  // reinstall (or any other stale binding) reclaimable.
  user.device_id = incoming; // keep the in-memory doc in step with later save()s
  await User.updateOne({ _id: user._id }, { device_id: incoming });

  deviceLog('claimDevice:allow(rebound)', req, {
    userId: String(user._id),
    previous: stored,
    boundTo: incoming,
    wasSameDevice: isSameDevice,
  });

  return { allowed: true };
};

// @desc    Send a verification code to a guardian's own email, for DPDPA
//          Section 9 consent when the logged-in user's profile age is under 18
// @route   POST /api/auth/guardian-otp/send  (requires auth — the child's session)
exports.requestGuardianConsentOtp = async (req, res) => {
  try {
    const guardianEmail = req.body.guardianEmail?.toLowerCase().trim();
    const { guardianName, relation } = req.body;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!guardianEmail || !emailRegex.test(guardianEmail)) {
      return res.status(400).json({ message: 'A valid guardian email is required' });
    }
    if (!guardianName?.trim()) {
      return res.status(400).json({ message: "Guardian's name is required" });
    }
    if (guardianEmail === req.user.email) {
      return res.status(400).json({ message: 'Guardian email must be different from your own account email' });
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    await Otp.findOneAndUpdate(
      { email: guardianEmail },
      { code, createdAt: Date.now() },
      { upsert: true, new: true }
    );

    const emailService = require('../services/emailService');
    const sent = await emailService.sendGuardianConsentCode(guardianEmail, req.user.name || 'A Take Health user', code);
    if (!sent?.success) return emailSendFailed(res);

    res.json({ success: true, message: 'Verification code sent to guardian email' });
  } catch (error) {
    console.error('Guardian OTP request error:', error);
    res.status(500).json({ message: 'Failed to send guardian verification code' });
  }
};

// @desc    Verify the guardian's code and record verified consent on the
//          child's account. This is the only place guardianConsent is ever
//          written — never trusted directly from a client request body.
// @route   POST /api/auth/guardian-otp/verify  (requires auth — the child's session)
exports.verifyGuardianConsentOtp = async (req, res) => {
  try {
    const guardianEmail = req.body.guardianEmail?.toLowerCase().trim();
    const { otp, guardianName, relation } = req.body;

    if (!guardianEmail || !otp) {
      return res.status(400).json({ message: 'Guardian email and code are required' });
    }

    const otpRecord = await Otp.findOne({ email: guardianEmail, code: otp });
    if (!otpRecord) {
      return res.status(400).json({ message: 'Invalid or expired verification code' });
    }
    await Otp.deleteOne({ _id: otpRecord._id });

    const consentedAt = new Date();
    const update = {
      guardianConsent: {
        given: true,
        guardianName: guardianName?.trim() || '',
        guardianEmail,
        relation: relation || '',
        consentedAt,
        verifiedViaOtp: true,
        graceNoticeSentAt: req.user.guardianConsent?.graceNoticeSentAt || null,
        graceDeadline: null, // resolved — clear so the grace cron won't re-evaluate
      },
    };
    // Only auto-cancel a deletion the *system* scheduled for this exact
    // reason — never a deletion the user requested themselves, even if it
    // happens to be in flight at the same time.
    if (req.user.dataRetention?.deletionReason === 'unconsented_minor') {
      update['dataRetention.scheduledDeletion'] = null;
      update['dataRetention.deletionRequestedAt'] = null;
      update['dataRetention.deletionReason'] = null;
      update['dataRetention.reminder48SentAt'] = null;
      update['dataRetention.reminder24SentAt'] = null;
    }
    await User.findByIdAndUpdate(req.user._id, update);

    const ConsentLog = require('../models/ConsentLog');
    await ConsentLog.create({
      userId: req.user._id,
      version: '1.0',
      action: 'granted',
      purposes: ['guardian_consent_minor'],
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: { guardianName, guardianEmail, relation, verifiedViaOtp: true },
    }).catch(err => console.error('Guardian ConsentLog failed:', err.message));

    res.json({ success: true, message: 'Guardian consent verified' });
  } catch (error) {
    console.error('Guardian OTP verify error:', error);
    res.status(500).json({ message: 'Failed to verify guardian code' });
  }
};

exports.requestRegistrationOtp = async (req, res) => {
  try {
    const { name } = req.body;
    const email = req.body.email?.toLowerCase().trim();
    if (!email) return res.status(400).json({ message: 'Email is required' });

    // Phone is optional; if given it must be valid (checked here so a bad or
    // taken number fails before the email code is sent).
    const hasPhone = req.body.phone != null && String(req.body.phone).trim() !== '';
    const phone = hasPhone ? phoneOtpService.normalizeIndianMobile(req.body.phone) : null;
    if (hasPhone && !phone) {
      return res.status(400).json({ code: 'INVALID_PHONE', message: 'A valid 10-digit mobile number is required' });
    }

    // Check if user already exists (by email or phone). Phone condition only
    // when one was given: { phone: null } would match every user without a phone.
    const existingUser = await User.findOne({ $or: [{ email }, ...(phone ? [{ phone }] : [])] });
    if (existingUser) {
      const conflictField = existingUser.email === email ? 'email' : 'phone number';
      return res.status(400).json({ message: `An account with this ${conflictField} already exists` });
    }

    // Generate 6-digit code
    const code = crypto.randomInt(100000, 1000000).toString();

    // Save/Update OTP in DB
    await Otp.findOneAndUpdate(
      { email },
      { code, createdAt: Date.now() },
      { upsert: true, new: true }
    );

    // Send email
    const emailService = require('../services/emailService');
    const sent = await emailService.sendVerificationCode(email, name || 'User', code);
    if (!sent?.success) return emailSendFailed(res);

    res.json({ success: true, message: 'Verification code sent' });
  } catch (error) {
    console.error('OTP request error:', error);
    res.status(500).json({ message: 'Failed to send verification code' });
  }
};

// @desc    Send a login OTP to an existing user's phone (passwordless login, step 1)
// @route   POST /api/auth/phone/login-otp
exports.requestPhoneLoginOtp = async (req, res) => {
  try {
    const { phone } = req.body;
    const phoneRegex = /^\d{10}$/;
    if (!phone || !phoneRegex.test(phone)) {
      return res.status(400).json({ message: 'A valid 10-digit phone number is required' });
    }

    const user = await User.findOne({ phone }).maxTimeMS(15000);
    if (!user) {
      return res.status(404).json({ message: 'No account found with this phone number' });
    }
    if (!user.isActive) {
      return res.status(403).json({ message: 'Account is deactivated. Please contact support at support@takesolutions.com' });
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    await Otp.findOneAndUpdate(
      { phone },
      { phone, code, createdAt: Date.now() },
      { upsert: true, new: true }
    );

    const smsService = require('../services/smsService');
    await smsService.sendOtpSms(phone, code);

    res.json({ success: true, message: 'Verification code sent to your phone' });
  } catch (error) {
    console.error('Phone login OTP request error:', error.message);
    res.status(500).json({ message: 'Failed to send verification code' });
  }
};


exports.loginWithPhoneOtp = async (req, res) => {
  try {
    const { phone, otp } = req.body;
    if (!phone || !otp) {
      return res.status(400).json({ message: 'Phone number and verification code are required' });
    }

    const otpRecord = await Otp.findOne({ phone, code: otp });
    if (!otpRecord) {
      return res.status(400).json({ message: 'Invalid or expired verification code' });
    }
    await Otp.deleteOne({ _id: otpRecord._id });

    const user = await User.findOne({ phone }).populate('doctorProfile').maxTimeMS(15000);
    if (!user) {
      return res.status(404).json({ message: 'No account found with this phone number' });
    }
    if (!user.isActive) {
      return res.status(403).json({ message: 'Account is deactivated. Please contact support at support@takesolutions.com' });
    }

    const deviceCheck = await claimDevice(user, req);
    if (!deviceCheck.allowed) {
      return res.status(deviceCheck.status).json(deviceCheck.body);
    }

    user.isPhoneVerified = true;
    user.loginCount = (user.loginCount || 0) + 1;
    await applyPrivacyPolicyConsent(user, req, req.body.privacyPolicyAccepted);
    await user.save();

    const rawRefreshToken = generateRefreshToken();
    await RefreshToken.create({
      userId: user._id,
      token: rawRefreshToken,
      expiresAt: RefreshToken.expiryFromNow(),
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    const response = {
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      profile: await profileOf(user), // health facts from HealthProfile
      nutritionGoal: await healthGoalService.getNutritionGoal(user._id), // built from HealthGoal (field removed 26 Nov)
      foodPreferences: user.foodPreferences,
      subscription: user.subscription,
      healthMetrics: user.healthMetrics,
      consent: user.consent,
      privacySettings: user.privacySettings,
      dataRetention: user.dataRetention,
      isOnboardingCompleted: Boolean(user.isOnboardingCompleted),
      isPhoneVerified: Boolean(user.isPhoneVerified),
      token: generateAccessToken(user._id),
      refreshToken: rawRefreshToken,
    };

    if (user.role === 'doctor' && user.doctorProfile) {
      response.doctorProfile = {
        _id: user.doctorProfile._id,
        approvalStatus: user.doctorProfile.approvalStatus,
        specialization: user.doctorProfile.specialization,
        isListed: user.doctorProfile.isListed
      };
    }

    await logActivity(user._id, 'USER_LOGIN', 'authentication', { method: 'phone_otp' }, req);
    gamificationService.awardPoints(user._id, 'login', 'Daily Login').catch(console.error);

    res.json(response);
  } catch (error) {
    console.error('Phone OTP login error:', error.message);
    res.status(500).json({ message: 'Login failed. Please try again.' });
  }
};

// Onboarding phone-verification step (and later phone changes), for a
// logged-in user: email signup and Google/Apple signup both land here.
const phoneTakenByOtherAccount = (phone, userId) =>
  User.findOne({ phone, _id: { $ne: userId } }).select('_id').maxTimeMS(15000);

// @desc    Send an SMS code to verify/change the logged-in user's phone number.
//          `phone` may be omitted to verify the number already on the account.
// @route   POST /api/auth/phone/verify-otp   (requires auth)
exports.requestPhoneVerificationOtp = async (req, res) => {
  try {
    const phone = phoneOtpService.normalizeIndianMobile(req.body.phone ?? req.user.phone);
    if (!phone) {
      return res.status(400).json({ success: false, code: 'INVALID_PHONE', message: 'A valid 10-digit mobile number is required' });
    }
    if (req.user.isPhoneVerified && req.user.phone === phone) {
      return res.json({ success: true, alreadyVerified: true, message: 'This phone number is already verified', phone, isPhoneVerified: true });
    }
    if (await phoneTakenByOtherAccount(phone, req.user._id)) {
      return res.status(400).json({ success: false, code: 'PHONE_TAKEN', message: 'This phone number is already linked to another account' });
    }

    const { resendAfterSeconds } = await phoneOtpService.sendPhoneOtp(phone, phoneOtpService.PURPOSE.VERIFY_PHONE);
    res.json({ success: true, message: 'Verification code sent to your phone', phone, resendAfterSeconds });
  } catch (error) {
    if (error instanceof phoneOtpService.PhoneOtpError) return res.status(error.status).json(error.toJSON());
    console.error('Phone verification OTP request error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to send verification code' });
  }
};

// @desc    Verify the code; saves the number on the account as verified.
// @route   POST /api/auth/phone/verify   (requires auth)
exports.verifyPhone = async (req, res) => {
  try {
    const phone = phoneOtpService.normalizeIndianMobile(req.body.phone ?? req.user.phone);
    const { otp } = req.body;
    if (!phone || !otp) {
      return res.status(400).json({ success: false, message: 'Phone number and verification code are required' });
    }

    await phoneOtpService.verifyPhoneOtp(phone, String(otp).trim(), phoneOtpService.PURPOSE.VERIFY_PHONE);

    // Checked again: another account may have taken the number since the code was sent.
    if (await phoneTakenByOtherAccount(phone, req.user._id)) {
      return res.status(400).json({ success: false, code: 'PHONE_TAKEN', message: 'This phone number is already linked to another account' });
    }

    const user = await User.findById(req.user._id).maxTimeMS(15000);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    const phoneNewlyVerified = !(user.isPhoneVerified && user.phone === phone);
    user.phone = phone;
    user.isPhoneVerified = true;
    await applyPrivacyPolicyConsent(user, req, req.body.privacyPolicyAccepted);
    await user.save();

    // Claim Shopify orders placed with this number (offer trusts verified
    // identifiers only). Never throws.
    // Shareholder first: if they are one, the Shopify offer then skips them. Never throws.
    if (phoneNewlyVerified) await shareholderOfferService.applyOnSignup(user, 'phone_verify');
    if (phoneNewlyVerified) await shopifyOfferService.applyOnSignup(user);

    res.json({
      success: true,
      message: 'Phone number verified successfully',
      phone: user.phone,
      isPhoneVerified: true,
      subscription: user.subscription, // may now include a Shopify offer
    });
  } catch (error) {
    if (error instanceof phoneOtpService.PhoneOtpError) return res.status(error.status).json(error.toJSON());
    console.error('Phone verification error:', error.message);
    res.status(500).json({ success: false, message: 'Phone verification failed. Please try again.' });
  }
};

// ---------------------------------------------------------------------------
// Mobile OTP login (passwordless)
//
//   1. POST /otp/send   { phone }          -> SMS code
//   2. POST /otp/verify { phone, otp }     ->
//        account with this VERIFIED phone : logged in, isNewUser: false
//        none                             : isNewUser: true, no session
// Signup is separate: email OTP + /register, then the phone is verified in
// onboarding (/phone/verify-otp + /phone/verify).
// ---------------------------------------------------------------------------

const sendPhoneOtpError = (res, error) => res.status(error.status).json(error.toJSON());

// @desc    Send a login/signup code by SMS. Works the same whether or not an
//          account exists, so this endpoint doesn't reveal which numbers are registered.
// @route   POST /api/auth/otp/send
exports.sendAuthOtp = async (req, res) => {
  try {
    const phone = phoneOtpService.normalizeIndianMobile(req.body.phone);
    if (!phone) {
      return res.status(400).json({ success: false, code: 'INVALID_PHONE', message: 'A valid 10-digit mobile number is required' });
    }

    const { resendAfterSeconds } = await phoneOtpService.sendPhoneOtp(phone, phoneOtpService.PURPOSE.AUTH);
    res.json({ success: true, message: 'Verification code sent to your phone', resendAfterSeconds });
  } catch (error) {
    if (error instanceof phoneOtpService.PhoneOtpError) return sendPhoneOtpError(res, error);
    console.error('Auth OTP send error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to send verification code' });
  }
};

// @desc    Verify the SMS code. Account with this verified phone -> logged in.
//          Otherwise isNewUser: true and no session.
//          Instead of `otp`, a `verificationToken` from a 409 response is
//          accepted — used to retry with forceLogin after a 409 device conflict
//          without sending another SMS.
// @route   POST /api/auth/otp/verify
exports.verifyAuthOtp = async (req, res) => {
  try {
    const phone = phoneOtpService.normalizeIndianMobile(req.body.phone);
    if (!phone) {
      return res.status(400).json({ success: false, code: 'INVALID_PHONE', message: 'A valid 10-digit mobile number is required' });
    }
    const { otp, verificationToken } = req.body;

    if (verificationToken) {
      if (phoneOtpService.readVerificationToken(verificationToken) !== phone) {
        return res.status(400).json({ success: false, code: 'PHONE_NOT_VERIFIED', message: 'Phone verification expired or invalid. Please verify your mobile number again.' });
      }
    } else {
      if (!otp) return res.status(400).json({ success: false, code: 'OTP_REQUIRED', message: 'Verification code is required' });
      await phoneOtpService.verifyPhoneOtp(phone, String(otp).trim(), phoneOtpService.PURPOSE.AUTH);
    }

    // Only an account that has itself verified this number. A phone typed at
    // signup but never verified proves nothing about the account owner, so
    // the SIM holder must not be logged into it.
    const user = await User.findOne({ phone, isPhoneVerified: true }).maxTimeMS(15000);

    // No account with this verified number: nothing to log into.
    if (!user) {
      return res.json({
        success: true,
        verified: true,
        isNewUser: true,
        phone,
        message: 'No account is linked to this mobile number. Please sign up, or log in with email and verify your number.',
      });
    }

    if (!user.isActive) {
      return res.status(403).json({ message: 'Account is deactivated. Please contact support at support@takesolutions.com' });
    }

    const deviceCheck = await claimDevice(user, req);
    if (!deviceCheck.allowed) {
      deviceLog('otpLogin:RESPONSE_409', req, { userId: String(user._id), body: deviceCheck.body });
      // The OTP is already used up — hand back a token so "log out the other
      // device" can retry with { phone, verificationToken, forceLogin: true }.
      return res.status(deviceCheck.status).json({
        ...deviceCheck.body,
        verificationToken: phoneOtpService.issueVerificationToken(phone),
      });
    }

    user.loginCount = (user.loginCount || 0) + 1;
    captureFcmToken(user, req);
    await applyPrivacyPolicyConsent(user, req, req.body.privacyPolicyAccepted);
    await user.save();

    if (user.role === 'doctor') {
      try {
        await user.populate('doctorProfile');
      } catch (e) {
        console.error('doctorProfile populate failed:', e.message);
      }
    }

    const rawRefreshToken = generateRefreshToken();
    await RefreshToken.create({
      userId: user._id,
      token: rawRefreshToken,
      expiresAt: RefreshToken.expiryFromNow(),
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    const response = {
      success: true,
      verified: true,
      isNewUser: false,
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      profile: user.profile,
      nutritionGoal: await healthGoalService.getNutritionGoal(user._id),
      foodPreferences: user.foodPreferences,
      subscription: user.subscription,
      healthMetrics: user.healthMetrics,
      consent: user.consent,
      privacySettings: user.privacySettings,
      dataRetention: user.dataRetention,
      isOnboardingCompleted: Boolean(user.isOnboardingCompleted),
      isPhoneVerified: Boolean(user.isPhoneVerified),
      token: generateAccessToken(user._id),
      refreshToken: rawRefreshToken,
    };

    if (user.role === 'doctor' && user.doctorProfile) {
      response.doctorProfile = {
        _id: user.doctorProfile._id,
        approvalStatus: user.doctorProfile.approvalStatus,
        specialization: user.doctorProfile.specialization,
        isListed: user.doctorProfile.isListed
      };
    }

    res.json(response);

    logActivity(user._id, 'USER_LOGIN', 'authentication', { method: 'phone_otp' }, req);
    gamificationService.awardPoints(user._id, 'login', 'Daily Login').catch(console.error);
  } catch (error) {
    if (error instanceof phoneOtpService.PhoneOtpError) return sendPhoneOtpError(res, error);
    console.error('Auth OTP verify error:', error.message);
    res.status(500).json({ success: false, message: 'Verification failed. Please try again.' });
  }
};

exports.register = async (req, res) => {
  try {
    const { name, password, role, profile, nutritionGoal, otp, device_id } = req.body;
    const email = req.body.email?.toLowerCase().trim();
    // Optional (also in /register-otp). If given: validated, saved as
    // 10 digits and unverified — the phone is verified in onboarding via
    // /phone/verify-otp + /phone/verify.
    const hasPhone = req.body.phone != null && String(req.body.phone).trim() !== '';
    const phone = hasPhone ? phoneOtpService.normalizeIndianMobile(req.body.phone) : null;
    const state = (req.body.state ?? profile?.state ?? req.body.foodPreferences?.state ?? '')
      .toString().trim() || null;

    // Validate required fields
    if (!name || !email || !password ) {
      return res.status(400).json({ message: 'Name, email, and password are required' });
    }

    // The "I agree to Take Health's Privacy Policy and Terms of Service"
    // checkbox on the Create Account screen — mandatory there, enforced
    // here too rather than trusting client-side validation alone.
    if (req.body.privacyPolicyAccepted !== true) {
      return res.status(400).json({ message: 'You must agree to the Privacy Policy and Terms of Service to create an account' });
    }

    if (hasPhone && !phone) {
      return res.status(400).json({ code: 'INVALID_PHONE', message: 'A valid 10-digit mobile number is required' });
    }

    // Password complexity validation
    if (password.length < 6) {
      return res.status(400).json({
        message: 'Password must be at least 6 characters long'
      });
    }

    // Check if user exists by email or phone - with extended timeout for Vercel
    let existingUser = null;
    try {
      // Phone condition only when one was given: { phone: null } would match
      // every user without a phone and wrongly report "already exists".
      existingUser = await User.findOne({
        $or: [{ email }, ...(phone ? [{ phone }] : [])]
      }).maxTimeMS(30000);
    } catch (dbError) {
      console.error('Database error checking existing user:', dbError.message);
      console.error('Database error code:', dbError.code);
      return res.status(503).json({
        message: 'Database error. Please try again.',
        error: process.env.NODE_ENV === 'development' ? dbError.message : undefined
      });
    }

    if (existingUser) {
      const conflictField = existingUser.email === email ? 'email' : 'phone number';
      return res.status(400).json({ message: `An account with this ${conflictField} already exists` });
    }

    // ✅ VALIDATE email OTP (from /register-otp) before registration
    if (!otp) return res.status(400).json({ message: 'Verification code is required' });
    const otpRecord = await Otp.findOne({ email, code: otp });
    if (!otpRecord) return res.status(400).json({ message: 'Invalid or expired verification code' });

    // Delete OTP after validation
    await Otp.deleteOne({ _id: otpRecord._id });

    // Determine role - default to user
    const userRole = role === 'doctor' ? 'doctor' : 'user';

    if (profile?.age) {
      // No account exists yet at this point, so no verified guardian consent
      // can exist either — an under-18 age here always routes through the
      // dedicated guardian-otp flow after account creation instead.
      const consentError = checkGuardianConsentRequired(profile.age, null);
      if (consentError) return res.status(403).json({ message: consentError, requiresGuardianConsent: true });
    }

    // Same guard updateProfile already applies: an empty string is not
    // "unset" to Mongoose (only `undefined` triggers the schema default), so
    // it would fail the enum validator outright instead of registration
    // succeeding with no diet type recorded.
    if (profile?.dietaryPreference === '') delete profile.dietaryPreference;

    // `email` is already lowercased/trimmed above (line 579), matching
    // WaitlistUserEmail's own lowercase-on-save, so this can't miss a real match on casing.
    const { waitlistEntry, isWaitlistedUser, subscription: trialSubscription } = await buildTrialGrant(email);

    let user = null;
    try {
      deviceLog('register:create-user', req, {
        email,
        storingRaw: device_id ?? null,
        wouldResolveTo: getIncomingDeviceId(req),
      });
      user = await User.create({
        name,
        email,
        phone: phone || undefined, // left out entirely when not given
        password,
        role: userRole,
        isEmailVerified: true,
        isPhoneVerified: false, // set by the onboarding phone-verification step
        device_id: device_id || null,
        fcmToken: getIncomingFcmToken(req),
        profile: profile || {},
        // Validated above (privacyPolicyAccepted must be exactly true) before
        // reaching this point, so it's safe to record as given here.
        privacyPolicyAccepted: true,
        consent: {
          given: true,
          version: '1.0',
          givenAt: new Date(),
          withdrawn: false,
          withdrawnAt: null,
        },
        // guardianConsent is deliberately never taken from the request body —
        // it's only ever written by verifyGuardianConsentOtp, after the
        // guardian has actually proven access to their own inbox.
        // Only set when the client actually sent one, so an absent state keeps
        // the schema default instead of writing an explicit null.
        ...(state ? { foodPreferences: { state } } : {}),
        isWaitlistedUser,
        subscription: trialSubscription,
      });

      // HealthProfile from the onboarding answers. Never throws: on failure
      // the first later profile write builds it from the same data.
      if (profile && Object.keys(profile).length) {
        const stored = user.toObject();
        await profileSync.onSignup(user._id, {
          ...stored,
          // The onboarding answers as sent: with HEALTH_PROFILE_ONLY=true the
          // User document no longer keeps the health keys.
          profile: { ...(stored.profile || {}), ...profile },
          // location from the onboarding form (foodPreferences.state) -> HealthProfile basic.state
          foodPreferences: { ...(stored.foodPreferences || {}), ...(state ? { state } : {}) },
          // Onboarding goal input (not stored on User): its target weight
          // becomes HealthProfile goals.targetWeightKg.
          nutritionGoal: nutritionGoal ? { targetWeight: nutritionGoal.targetWeight } : undefined,
        });
      }

      markWaitlistConverted(waitlistEntry);
      // Bought from the Shopify store with this email? 30-day trial instead of 14.
      // Never throws; updates `user` in memory so the response shows the new end date.
      // Shareholder first: if they are one, the Shopify offer then skips them.
      await shareholderOfferService.applyOnSignup(user);
      await shopifyOfferService.applyOnSignup(user);

      // Default notification preferences (all reminder types on, schema
      // defaults) — unconditional, no profile dependency. Without this, a
      // user whose app shows an "ON" toggle that was never actually saved
      // has no document for the reminder cron to find at all (see
      // notificationPreferenceController.getPreferences' lazy upsert, which
      // only fires once the Settings screen is opened — a real account hit
      // this: reminders looked enabled but zero had ever been sent).
      // Same atomic upsert pattern as that lazy path, so a double-submit
      // signup can't throw a duplicate-key error on the unique userId index.
      await NotificationPreference.findOneAndUpdate(
        { userId: user._id },
        { $setOnInsert: { userId: user._id } },
        { upsert: true }
      ).catch((e) => console.error(`[NotificationPreference] Default creation failed for user ${user._id}:`, e.message));

      const ConsentLog = require('../models/ConsentLog');
      await ConsentLog.create({
        userId: user._id,
        version: '1.0',
        action: 'granted',
        purposes: ['health_processing'],
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      }).catch((e) => console.error('Registration ConsentLog failed:', e.message));

      // 🆕 CREATE INITIAL HEALTHGOAL IF PROFILE PROVIDED
      if (user && profile && nutritionGoal && profile.age) {
        // The only stored goal + targets (services/healthGoalService). Uses the
        // pace the user picked (weeklyGoal) and their diabetes flag. Never
        // throws: a goal that can't be saved doesn't fail the registration.
        // One writer (goals step 7): the onboarding goal goes to HealthProfile; HealthGoal is its copy.
        await require('../modules/health-profile/services/goalAdapter').saveOnboardingGoal(user._id, nutritionGoal);

        // First diet plan, generated in the background right after signup —
        // same trigger used when a diet-type change makes an existing plan
        // stale (see updateProfile above). Without this, a brand-new user's
        // Diet Plan screen is just an empty "Generate" button until they
        // press it themselves; this gets a plan ready before they even open
        // that screen. Same gate as the HealthGoal above (profile.age present)
        // so this only fires for a signup that completed the full profile
        // step, not a bare name/email/password account finishing profile later.
        const signupDiet = normalizeDietaryPreference(profile.dietaryPreference);
        if (signupDiet) {
          const { generateDietAfterReport } = require('./dietRecommendationController');
          setImmediate(() => generateDietAfterReport(user._id).catch((e) =>
            console.error(`[DietPlan] First-plan generation failed for user ${user._id}:`, e.message)
          ));
        }
      }
    } catch (createError) {
      console.error('User creation error:', createError.message);
      console.error('User creation error code:', createError.code);
      console.error('User creation error stack:', createError.stack);
      return res.status(500).json({
        message: 'Failed to create user. Please try again.',
        error: process.env.NODE_ENV === 'development' ? createError.message : undefined
      });
    }

    if (user.fcmToken) upsertFcmTokenRecord(user._id, user.fcmToken, req);

    // Log activity
    await logActivity(user._id, 'USER_REGISTER', 'authentication', { role: user.role }, req);

    if (user.guardianConsent?.given) {
      const ConsentLog = require('../models/ConsentLog');
      await ConsentLog.create({
        userId: user._id,
        version: '1.0',
        action: 'granted',
        purposes: ['guardian_consent_minor'],
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        metadata: {
          guardianName: user.guardianConsent.guardianName,
          guardianEmail: user.guardianConsent.guardianEmail,
          relation: user.guardianConsent.relation,
        },
      }).catch(err => console.error('Guardian ConsentLog failed:', err.message));
    }

    const rawRefreshToken = generateRefreshToken();
    await RefreshToken.create({
      userId: user._id,
      token: rawRefreshToken,
      expiresAt: RefreshToken.expiryFromNow(),
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    res.status(201).json({
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      profile: await profileOf(user), // health facts from HealthProfile
      nutritionGoal: await healthGoalService.getNutritionGoal(user._id), // built from HealthGoal (field removed 26 Nov)
      subscription: user.subscription,
      isOnboardingCompleted: Boolean(user.isOnboardingCompleted),
      isPhoneVerified: Boolean(user.isPhoneVerified),
      token: generateAccessToken(user._id),
      refreshToken: rawRefreshToken
    });
  } catch (error) {
    console.error('Registration error:', error.message);
    console.error('Registration error stack:', error.stack);
    console.error('Registration error code:', error.code);

    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: error.message });
    }
    
    res.status(500).json({
      message: 'Registration failed. Please try again.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
      timestamp: new Date().toISOString()
    });
  }
};

// Doctor Registration - creates user + doctor profile (pending approval)
exports.registerDoctor = async (req, res) => {
  try {
    const {
      name, email, phone, password,
      specialization, qualifications, experience, hospital,
      licenseNumber, consultationFee, bio, device_id
    } = req.body;

    // Check if user exists - with extended timeout for Vercel
    const existingUser = await User.findOne({ email }).maxTimeMS(30000);
    if (existingUser) {
      return res.status(400).json({ message: 'User already exists with this email' });
    }

    deviceLog('registerDoctor:create-user', req, {
      email,
      storingRaw: device_id ?? null,
      wouldResolveTo: getIncomingDeviceId(req),
    });

    // Create user with doctor role - with extended timeout for Vercel
    const user = await User.create({
      name,
      email,
      phone,
      password,
      role: 'doctor',
      isActive: true,
      device_id: device_id || null
    });

    // Create doctor profile (pending approval) - with extended timeout for Vercel
    const doctor = await Doctor.create({
      user: user._id,
      name,
      email,
      phone,
      specialization,
      qualifications: qualifications || [],
      experience,
      hospital,
      licenseNumber,
      consultationFee: consultationFee || 0,
      bio,
      approvalStatus: 'pending',
      isListed: false
    });

    // Link doctor profile to user - with extended timeout for Vercel
    user.doctorProfile = doctor._id;
    await user.save();

    const rawRefreshToken = generateRefreshToken();
    await RefreshToken.create({
      userId: user._id,
      token: rawRefreshToken,
      expiresAt: RefreshToken.expiryFromNow(),
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    res.status(201).json({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      doctorProfile: {
        _id: doctor._id,
        approvalStatus: doctor.approvalStatus,
        specialization: doctor.specialization
      },
      message: 'Registration successful. Your profile is pending admin approval.',
      isOnboardingCompleted: Boolean(user.isOnboardingCompleted),
      isPhoneVerified: Boolean(user.isPhoneVerified),
      token: generateAccessToken(user._id),
      refreshToken: rawRefreshToken
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.login = async (req, res) => {
  try {
    const { phone, password, device_id } = req.body;
    const email = req.body.email?.toLowerCase().trim();

    deviceLog('login:request', req, { identifier: email || phone || null });

    // Input validation
    if (!email && !phone) {
      return res.status(400).json({ message: 'Email or phone is required' });
    }

    if (!password) {
      return res.status(400).json({ message: 'Password is required' });
    }

    // Allow login with email or phone - with extended timeout for Vercel
    const query = email ? { email } : { phone };

    let user;
    try {
      // doctorProfile is only ever read for role === 'doctor' (a few dozen accounts),
      // but populating it unconditionally cost every single patient login an extra
      // round-trip. Fetch the user first, then populate only when it's actually used.
      user = await User.findOne(query).maxTimeMS(15000);
    } catch (dbError) {
      console.error('Database error during user lookup:', dbError.message);
      console.error('Database error code:', dbError.code);
      return res.status(503).json({
        message: 'Database error. Please try again.',
        error: process.env.NODE_ENV === 'development' ? dbError.message : undefined
      });
    }

    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (!user.isActive) {
      return res.status(403).json({ message: 'Account is deactivated. Please contact support at support@takesolutions.com' });
    }

    // Compare password with proper error handling
    let passwordMatch = false;
    try {
      passwordMatch = await user.comparePassword(password);
    } catch (pwError) {
      console.error('Password comparison error:', pwError.message);
      console.error('Password comparison error stack:', pwError.stack);
      return res.status(500).json({
        message: 'Authentication error. Please try again.',
        error: process.env.NODE_ENV === 'development' ? pwError.message : undefined
      });
    }

    if (passwordMatch) {
      const deviceCheck = await claimDevice(user, req);
      if (!deviceCheck.allowed) {
        deviceLog('login:RESPONSE_409', req, { userId: String(user._id), body: deviceCheck.body });
        return res.status(deviceCheck.status).json(deviceCheck.body);
      }

      user.loginCount = (user.loginCount || 0) + 1;
      captureFcmToken(user, req);
      await user.save();

      // Issue refresh token and save to DB
      const rawRefreshToken = generateRefreshToken();
      await RefreshToken.create({
        userId: user._id,
        token: rawRefreshToken,
        expiresAt: RefreshToken.expiryFromNow(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      });

      // A full user.save() round-tripped the entire document (and re-ran every
      // validator) just to bump a counter. $inc touches one field and doesn't
      // block the response.
      User.updateOne({ _id: user._id }, { $inc: { loginCount: 1 } })
        .catch((e) => console.error('loginCount update failed:', e.message));

      // Doctors are the only role that reads this, so the extra query is paid
      // for by the few accounts that need it rather than by every login.
      if (user.role === 'doctor') {
        try {
          await user.populate('doctorProfile');
        } catch (e) {
          console.error('doctorProfile populate failed:', e.message);
        }
      }

      const response = {
        _id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        profile: await profileOf(user), // health facts from HealthProfile
        nutritionGoal: await healthGoalService.getNutritionGoal(user._id), // built from HealthGoal (field removed 26 Nov)
        foodPreferences: user.foodPreferences,
        subscription: user.subscription,
        healthMetrics: user.healthMetrics,
        consent: user.consent,
        privacySettings: user.privacySettings,
        dataRetention: user.dataRetention,
        isOnboardingCompleted: Boolean(user.isOnboardingCompleted),
        isPhoneVerified: Boolean(user.isPhoneVerified),
        token: generateAccessToken(user._id),
        refreshToken: rawRefreshToken,
      };

      // Include doctor profile info if user is a doctor
      if (user.role === 'doctor' && user.doctorProfile) {
        response.doctorProfile = {
          _id: user.doctorProfile._id,
          approvalStatus: user.doctorProfile.approvalStatus,
          specialization: user.doctorProfile.specialization,
          isListed: user.doctorProfile.isListed
        };
      }

      // Respond first. The audit log and gamification points are both
      // fire-and-forget: neither affects what the client receives, and awaiting
      // the audit write put two extra DB round-trips on the critical path of
      // every login. logActivity already swallows its own errors.
      res.json(response);

      logActivity(user._id, 'USER_LOGIN', 'authentication', { method: email ? 'email' : 'phone' }, req);
      gamificationService.awardPoints(user._id, 'login', 'Daily Login').catch(console.error);
    } else {
      res.status(401).json({ message: 'Invalid credentials' });
    }
  } catch (error) {
    console.error('Login error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Sign in (or sign up) with a Google OAuth2 access token obtained
//          client-side via google.accounts.oauth2 (see GoogleSignInButton.jsx
//          — a custom-styled button, not Google's iframe-rendered one).
//          Verified directly against Google's own endpoints (no
//          google-auth-library dependency, same raw-axios pattern used for
//          the Anthropic API in services/aiService.js).
// @route   POST /api/auth/google
exports.googleAuth = async (req, res) => {
  try {
    // Web (GoogleSignInButton.jsx) sends an OAuth2 access token via
    // google.accounts.oauth2. The mobile app (native Google Sign-In SDK)
    // sends an ID token (JWT) instead — a different token type that needs
    // a different Google verification endpoint. Support both.
    const { accessToken, idToken, device_id, privacyPolicyAccepted } = req.body;

    deviceLog('googleLogin:request', req, { tokenType: idToken ? 'idToken' : 'accessToken' });

    if (!accessToken && !idToken) {
      return res.status(400).json({ message: 'A Google access token or ID token is required' });
    }

    let tokenInfo;
    let profile;
    try {
      if (idToken) {
        const { data } = await axios.get('https://oauth2.googleapis.com/tokeninfo', { params: { id_token: idToken } });
        tokenInfo = data;
        // ID tokens already carry profile claims (with the openid/email/profile scopes) — no extra call needed.
        profile = { email: data.email, sub: data.sub, name: data.name, picture: data.picture };
      } else {
        const [tokenInfoRes, profileRes] = await Promise.all([
          axios.get('https://oauth2.googleapis.com/tokeninfo', { params: { access_token: accessToken } }),
          axios.get('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` }
          })
        ]);
        tokenInfo = tokenInfoRes.data;
        profile = profileRes.data;
      }
    } catch (verifyError) {
      console.error('Google token verification failed:', verifyError.response?.data || verifyError.message);
      return res.status(401).json({ message: 'Invalid Google token' });
    }

    // GOOGLE_CLIENT_ID may hold a single client ID or a comma-separated list
    // (web, iOS, Android each get their own client ID in Google Cloud Console —
    // an ID token's audience will be whichever one issued it).
    const allowedClientIds = (process.env.GOOGLE_CLIENT_ID || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

    // Access-token tokeninfo responses identify the requesting client via
    // `azp` (authorized party); `aud` isn't always populated the same way
    // an ID token's `aud` claim is. Check both.
    const receivedAud = tokenInfo.aud || null;
    const receivedAzp = tokenInfo.azp || null;
    const audienceOk = allowedClientIds.includes(receivedAud) || allowedClientIds.includes(receivedAzp);

    if (!audienceOk) {
      console.warn('Google token audience mismatch — receivedAud:', receivedAud, 'receivedAzp:', receivedAzp, 'expected (one of):', allowedClientIds);
      return res.status(401).json({ message: 'Google token audience mismatch' });
    }

    const email = profile.email?.toLowerCase().trim();
    const googleId = profile.sub;
    if (!email || !googleId) {
      return res.status(401).json({ message: 'Google token missing required fields' });
    }

    // Only auto-link to an existing account (below) when Google itself has
    // verified ownership of this email — otherwise a federated/Workspace
    // identity with an unverified claimed address could hijack another
    // user's account just by matching their email string.
    if (profile.email_verified === false || profile.email_verified === 'false') {
      return res.status(401).json({ message: 'Google email not verified' });
    }

    let user = await User.findOne({ $or: [{ googleId }, { email }] }).populate('doctorProfile');

    if (!user) {
      deviceLog('googleLogin:create-user', req, {
        email,
        storingRaw: device_id ?? null,
        wouldResolveTo: getIncomingDeviceId(req),
      });
      const { waitlistEntry, isWaitlistedUser, subscription } = await buildTrialGrant(email);
      user = await User.create({
        name: profile.name || email.split('@')[0],
        email,
        password: crypto.randomBytes(32).toString('hex'), // unusable random password — user only ever signs in via Google
        googleId,
        authProvider: 'google',
        isEmailVerified: true,
        device_id: device_id || null,
        profilePicture: profile.picture,
        isWaitlistedUser,
        subscription,
      });
      markWaitlistConverted(waitlistEntry);
      await shareholderOfferService.applyOnSignup(user); // shareholder -> Take+ 90 days (never throws; before Shopify)
      await shopifyOfferService.applyOnSignup(user); // Shopify buyer -> 30-day trial (never throws)
    } else if (!user.googleId) {
      // Existing password-based account with the same email — link it instead of creating a duplicate
      user.googleId = googleId;
      user.authProvider = 'google';
      await user.save();
    }

    if (!user.isActive) {
      return res.status(403).json({ message: 'Account is deactivated. Please contact support at support@takesolutions.com' });
    }

    // Google was missing this entirely — the app has always sent
    // privacyPolicyAccepted:true on every sign-in here, but nothing in this
    // handler ever read it, so a brand-new Google account stayed
    // privacyPolicyAccepted:false (and consent.given:false) forever.
    await applyPrivacyPolicyConsent(user, req, privacyPolicyAccepted);

    // The Google token is verified by this point, so the caller has proven they
    // own the account and the device state is safe to act on.
    const deviceCheck = await claimDevice(user, req);
    if (!deviceCheck.allowed) {
      deviceLog('googleLogin:RESPONSE_409', req, { userId: String(user._id), email, body: deviceCheck.body });
      return res.status(deviceCheck.status).json(deviceCheck.body);
    }

    user.loginCount = (user.loginCount || 0) + 1;
    captureFcmToken(user, req);
    await user.save();

    const rawRefreshToken = generateRefreshToken();
    await RefreshToken.create({
      userId: user._id,
      token: rawRefreshToken,
      expiresAt: RefreshToken.expiryFromNow(),
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    // Counter bump, off the critical path — see login()
    User.updateOne({ _id: user._id }, { $inc: { loginCount: 1 } })
      .catch((e) => console.error('loginCount update failed:', e.message));

    if (user.role === 'doctor') {
      try {
        await user.populate('doctorProfile');
      } catch (e) {
        console.error('doctorProfile populate failed:', e.message);
      }
    }

    const response = {
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      profile: await profileOf(user), // health facts from HealthProfile
      nutritionGoal: await healthGoalService.getNutritionGoal(user._id), // built from HealthGoal (field removed 26 Nov)
      foodPreferences: user.foodPreferences,
      subscription: user.subscription,
      healthMetrics: user.healthMetrics,
      consent: user.consent,
      privacySettings: user.privacySettings,
      dataRetention: user.dataRetention,
      isOnboardingCompleted: Boolean(user.isOnboardingCompleted),
      isPhoneVerified: Boolean(user.isPhoneVerified),
      token: generateAccessToken(user._id),
      refreshToken: rawRefreshToken,
    };

    if (user.role === 'doctor' && user.doctorProfile) {
      response.doctorProfile = {
        _id: user.doctorProfile._id,
        approvalStatus: user.doctorProfile.approvalStatus,
        specialization: user.doctorProfile.specialization,
        isListed: user.doctorProfile.isListed
      };
    }

    res.json(response);

    // Fire-and-forget bookkeeping — see login()
    logActivity(user._id, 'USER_LOGIN', 'authentication', { method: 'google' }, req);
    gamificationService.awardPoints(user._id, 'login', 'Daily Login').catch(console.error);
  } catch (error) {
    console.error('Google auth error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Sign in (or sign up) with an Apple identity token obtained
//          client-side via AppleID.auth.signIn() (see AppleSignInButton.jsx).
//          Verified against Apple's own JWKS (no client secret needed for
//          verification — that's only required for server-to-Apple calls
//          like token revocation, which this flow doesn't need).
// @route   POST /api/auth/apple
exports.appleAuth = async (req, res) => {
  try {
    const { idToken, user: appleUserRaw, device_id, privacyPolicyAccepted } = req.body;

    deviceLog('appleLogin:request', req, {});

    if (!idToken) {
      return res.status(400).json({ message: 'An Apple identity token is required' });
    }

    let payload;
    try {
      payload = await verifyAppleIdToken(idToken);
    } catch (verifyError) {
      console.error('Apple token verification failed:', verifyError.message);
      return res.status(401).json({ message: 'Invalid Apple token' });
    }

    // APPLE_CLIENT_ID may hold a single identifier or a comma-separated list
    // (the web Services ID and the native app's Bundle ID are different
    // identifiers under the same Apple Developer team).
    const allowedClientIds = (process.env.APPLE_CLIENT_ID || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

    if (!allowedClientIds.includes(payload.aud)) {
      console.warn('Apple token audience mismatch — received:', payload.aud, 'expected (one of):', allowedClientIds);
      return res.status(401).json({ message: 'Apple token audience mismatch' });
    }

    // Apple only ever includes `email` on a user's very first authorization
    // for this app, ever — every later sign-in (this is the normal case, not
    // an edge case) omits it entirely. So email can only be required when
    // there's no existing account to fall back to; `sub` is the one field
    // that's always present.
    const email = payload.email?.toLowerCase().trim();
    const appleId = payload.sub;
    if (!appleId) {
      return res.status(401).json({ message: 'Apple token missing required fields' });
    }

    if (payload.email_verified === false || payload.email_verified === 'false') {
      return res.status(401).json({ message: 'Apple email not verified' });
    }

    // Apple only ever hands back the user's name in the client-side
    // authorization response, and only on the very first authorization ever
    // — never inside the token, never again after that. Parse it
    // defensively: native SDKs send it as a JSON string, some web flows as
    // an object already.
    let appleName;
    try {
      const parsedAppleUser = typeof appleUserRaw === 'string' ? JSON.parse(appleUserRaw) : appleUserRaw;
      const { firstName, lastName } = parsedAppleUser?.name || {};
      appleName = [firstName, lastName].filter(Boolean).join(' ') || undefined;
    } catch {
      appleName = undefined;
    }

    let user = await User.findOne(email ? { $or: [{ appleId }, { email }] } : { appleId }).populate('doctorProfile');

    if (!user && !email) {
      // Brand-new account with no email available — this only happens if the
      // client itself never captured the email from its own first-ever
      // authorization response either (see AppleSignInButton.jsx / the
      // Flutter credential.email caveat). Nothing to create an account with.
      return res.status(401).json({ message: 'Apple did not provide an email for this account. Please try signing in again.' });
    }

    if (!user) {
      deviceLog('appleLogin:create-user', req, {
        email,
        storingRaw: device_id ?? null,
        wouldResolveTo: getIncomingDeviceId(req),
      });
      const { waitlistEntry, isWaitlistedUser, subscription } = await buildTrialGrant(email);
      user = await User.create({
        name: appleName || email.split('@')[0],
        email,
        password: crypto.randomBytes(32).toString('hex'), // unusable random password — user only ever signs in via Apple
        appleId,
        authProvider: 'apple',
        isEmailVerified: true,
        device_id: device_id || null,
        isWaitlistedUser,
        subscription,
      });
      markWaitlistConverted(waitlistEntry);
      await shareholderOfferService.applyOnSignup(user); // shareholder -> Take+ 90 days (never throws; before Shopify)
      await shopifyOfferService.applyOnSignup(user); // Shopify buyer -> 30-day trial (never throws)
    } else if (!user.appleId) {
      // Existing password-based account with the same email — link it instead of creating a duplicate
      user.appleId = appleId;
      user.authProvider = 'apple';
      await user.save();
    }

    if (!user.isActive) {
      return res.status(403).json({ message: 'Account is deactivated. Please contact support at support@takesolutions.com' });
    }

    await applyPrivacyPolicyConsent(user, req, privacyPolicyAccepted);

    // The Apple token is verified by this point, so the caller has proven they
    // own the account and the device state is safe to act on.
    const deviceCheck = await claimDevice(user, req);
    if (!deviceCheck.allowed) {
      deviceLog('appleLogin:RESPONSE_409', req, { userId: String(user._id), email, body: deviceCheck.body });
      return res.status(deviceCheck.status).json(deviceCheck.body);
    }

    user.loginCount = (user.loginCount || 0) + 1;
    captureFcmToken(user, req);
    await user.save();

    const rawRefreshToken = generateRefreshToken();
    await RefreshToken.create({
      userId: user._id,
      token: rawRefreshToken,
      expiresAt: RefreshToken.expiryFromNow(),
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    // Counter bump, off the critical path — see login()
    User.updateOne({ _id: user._id }, { $inc: { loginCount: 1 } })
      .catch((e) => console.error('loginCount update failed:', e.message));

    if (user.role === 'doctor') {
      try {
        await user.populate('doctorProfile');
      } catch (e) {
        console.error('doctorProfile populate failed:', e.message);
      }
    }

    const response = {
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      profile: await profileOf(user), // health facts from HealthProfile
      nutritionGoal: await healthGoalService.getNutritionGoal(user._id), // built from HealthGoal (field removed 26 Nov)
      foodPreferences: user.foodPreferences,
      subscription: user.subscription,
      healthMetrics: user.healthMetrics,
      consent: user.consent,
      privacySettings: user.privacySettings,
      dataRetention: user.dataRetention,
      isOnboardingCompleted: Boolean(user.isOnboardingCompleted),
      isPhoneVerified: Boolean(user.isPhoneVerified),
      token: generateAccessToken(user._id),
      refreshToken: rawRefreshToken,
    };

    if (user.role === 'doctor' && user.doctorProfile) {
      response.doctorProfile = {
        _id: user.doctorProfile._id,
        approvalStatus: user.doctorProfile.approvalStatus,
        specialization: user.doctorProfile.specialization,
        isListed: user.doctorProfile.isListed
      };
    }

    res.json(response);

    // Fire-and-forget bookkeeping — see login()
    logActivity(user._id, 'USER_LOGIN', 'authentication', { method: 'apple' }, req);
    gamificationService.awardPoints(user._id, 'login', 'Daily Login').catch(console.error);
  } catch (error) {
    console.error('Apple auth error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Logout user & revoke refresh token
// @route   POST /api/auth/logout
exports.logout = async (req, res) => {
  try {
    const { refreshToken, fcmToken } = req.body;
    if (typeof refreshToken === 'string' && refreshToken) {
      await RefreshToken.deleteOne({ token: refreshToken });
    }
    // Stop pushes to the device that is logging out, or the next person on a
    // shared phone keeps receiving this user's health notifications.
    if (fcmToken) {
      await deactivateToken(fcmToken, req.user?._id);
    }
    if (req.user) {
      deviceLog('logout:clearing-binding', req, {
        userId: String(req.user._id),
        wasBoundTo: req.user.device_id ?? null,
      });
      await User.updateOne({ _id: req.user._id }, { device_id: null });
      await logActivity(req.user._id, 'USER_LOGOUT', 'authentication', {}, req);
    } else {
      // No req.user means the access token was missing/expired, so the binding
      // is NOT cleared here — the account stays bound and the next login on a
      // freshly-generated device id will look like a conflict.
      deviceLog('logout:NO_AUTH_BINDING_NOT_CLEARED', req, {
        hadRefreshToken: Boolean(refreshToken),
      });
    }
    res.json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Refresh access token using refresh token
// @route   POST /api/auth/refresh
exports.refresh = async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(401).json({ message: 'Refresh token required' });

    // Validates and slides the session expiry forward (see RefreshToken.consume).
    const stored = await RefreshToken.consume(refreshToken);
    if (!stored) {
      return res.status(401).json({ code: 'REFRESH_EXPIRED', message: 'Session expired. Please login again.' });
    }

    const newAccessToken = generateAccessToken(stored.userId);
    res.json({ token: newAccessToken });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};


exports.getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('-password').maxTimeMS(30000);
    // nutritionGoal: same key as before, built from HealthGoal (the field is gone).
    res.json({ ...user.toObject(), profile: await profileOf(user), nutritionGoal: await healthGoalService.getNutritionGoal(user._id) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).maxTimeMS(30000);
    if (user) {
      const oldHeight = user.profile?.height;
      const oldWeight = user.profile?.weight;
      const oldDietaryPreference = normalizeDietaryPreference(user.profile?.dietaryPreference);
      let legacyEdit = null;

      captureFcmToken(user, req);

      user.name = req.body.name || user.name;
      // A number changed here hasn't been proven by OTP, so it loses its
      // verified status (phone login and Shopify matching trust only verified
      // numbers). Verify the new one via /phone/verify-otp + /phone/verify.
      if (req.body.phone && req.body.phone !== user.phone) {
        user.phone = req.body.phone;
        user.isPhoneVerified = false;
      }

      // Sent by the app on the last onboarding step. One-way: a later profile
      // edit can't put a user back into onboarding.
      if (isTruthyFlag(req.body.onboardingCompleted) || isTruthyFlag(req.body.isOnboardingCompleted)) {
        user.isOnboardingCompleted = true;
      }

      // Properly merge profile object and sanitize strict enums
      if (req.body.profile) {
        const sanitizedProfile = { ...req.body.profile };

        // Remove empty strings for fields with fixed enums to prevent validation errors
        if (sanitizedProfile.gender === "") delete sanitizedProfile.gender;
        if (sanitizedProfile.dietaryPreference === "") delete sanitizedProfile.dietaryPreference;
        if (sanitizedProfile.activityLevel === "") delete sanitizedProfile.activityLevel;
        if (sanitizedProfile.isDiabetic === "") delete sanitizedProfile.isDiabetic;
        if (sanitizedProfile.profession === "") delete sanitizedProfile.profession;

        const mergedProfile = { ...user.profile.toObject(), ...sanitizedProfile };

        // Checked on every update that touches `profile` — not just ones that
        // include `age` — so an account whose *stored* age is already under
        // 18 without verified guardian consent (e.g. a pre-existing record)
        // can't keep updating other fields forever by simply omitting age
        // from the request. guardianConsent here is whatever's already on
        // the user record — written only by verifyGuardianConsentOtp once
        // the guardian actually verified. Nothing from this request body is trusted.
        const consentError = checkGuardianConsentRequired(mergedProfile.age, user.guardianConsent);
        if (consentError) {
          return res.status(403).json({ message: consentError, requiresGuardianConsent: true });
        }

        user.profile = mergedProfile;
        // What the old app sent, merged: goes to HealthProfile below. With
        // HEALTH_PROFILE_ONLY=true the User save drops these health keys.
        legacyEdit = { _id: user._id, profile: structuredClone(mergedProfile) };
      }

      // Handle foodPreferences update
      if (req.body.foodPreferences) {
        // `region` is derived from `state`, never taken from the request — the
        // two used to be collected as separate inputs and could contradict each
        // other ("south" + "Rajasthan"), and both then went into the diet
        // prompt. Dropped here so this path agrees with
        // userController.saveFoodPreferences, which also ignores it.
        const { region: _ignoredRegion, ...incomingPrefs } = req.body.foodPreferences;

        const merged = {
          ...user.foodPreferences,
          ...incomingPrefs,
          lastUpdated: new Date()
        };

        if (merged.state !== undefined && merged.state !== null) {
          merged.state = canonicalizeStateName(merged.state) || null;
        }
        // Only derive when a state is actually present: users who set the old
        // Region dropdown before `state` existed have a region and no state,
        // and deriving unconditionally would reset them to 'other' and discard
        // the only location signal they ever gave us.
        if (merged.state) {
          merged.region = deriveRegionFromState(merged.state);
        } else if (!merged.region) {
          merged.region = 'other';
        }

        user.foodPreferences = merged;
        user.markModified('foodPreferences');
      }

      // Jain is the diet type 'jain', not a free-text tag. A leftover "Jain"
      // entry in the preference lists (from before it was a diet type) would
      // contradict whatever diet the user has now, so it is removed whenever the
      // diet is anything other than 'jain' (utils/dietConstraints). The diet
      // type alone decides what is served — nothing is mixed. Runs after both
      // merges above so it also covers a request that sets both together.
      const finalDiet = normalizeDietaryPreference(user.profile?.dietaryPreference);
      if (finalDiet && user.foodPreferences) {
        const { prefs: cleanedPrefs, dropped } = reconcileFoodPreferences(finalDiet, user.foodPreferences);
        if (dropped.length) {
          user.foodPreferences = cleanedPrefs;
          user.markModified('foodPreferences');
          console.log(`[Profile] User ${user._id} is now "${finalDiet}" — removed stale Jain preference(s): ${dropped.join(', ')}`);
        }
      }

      const newHeight = user.profile?.height;
      const newWeight = user.profile?.weight;
      let bmiChanged = false;
      let newBmi = user.healthMetrics?.bmi;

      // Detecting changes in height, weight, age, or gender
      if (newHeight !== oldHeight || newWeight !== oldWeight || req.body.profile?.age || req.body.profile?.gender) {
        if (newHeight && newWeight) {
          // Recalculate BMI
          newBmi = Number((newWeight / Math.pow(newHeight / 100, 2)).toFixed(1));
          user.healthMetrics = {
            ...user.healthMetrics,
            bmi: newBmi
          };
          bmiChanged = true;
        }
      }

      // What the old app sent (profile and / or food preferences), merged: goes to
      // HealthProfile below. With HEALTH_PROFILE_ONLY=true the User save drops these keys.
      if (req.body.profile || req.body.foodPreferences) {
        const plain = user.toObject();
        legacyEdit = { _id: user._id, profile: structuredClone(plain.profile || {}), foodPreferences: structuredClone(plain.foodPreferences || {}) };
      }

      // Mark profile as modified to ensure Mongoose saves it
      user.markModified('profile');
      if (bmiChanged) user.markModified('healthMetrics');

      const updatedUser = await user.save();

      // Old app versions still edit the profile here: bring the change into
      // HealthProfile (master copy). Never fails the request.
      // Only when profile facts were sent, and always from what was sent: the
      // stored User has no health keys with HEALTH_PROFILE_ONLY=true, and syncing
      // from it would read as "every fact removed" (a goal-only edit wiped age /
      // height / weight on staging, 26 Nov).
      if (legacyEdit) {
        await profileSync.syncLegacyEdit(updatedUser._id, { legacy: legacyEdit });
      }

      // Goal + targets: HealthGoal is the only stored goal (services/healthGoalService).
      // Onboarding's goal input (goal, targetWeight, weeklyGoal) creates or updates it;
      // a plain profile edit (weight, height, age, activity, diabetes) recalculates it.
      const goalInput = req.body.nutritionGoal && typeof req.body.nutritionGoal === 'object' ? req.body.nutritionGoal : null;
      // One writer (goals step 7): the goal input goes to HealthProfile; the profile
      // edit above was already copied to HealthGoal after its commit.
      if (goalInput) await require('../modules/health-profile/services/goalAdapter').saveOnboardingGoal(updatedUser._id, goalInput);
      const nutritionGoal = await healthGoalService.getNutritionGoal(updatedUser._id);

      // Diet type changed -> any already-generated plan was built for the OLD
      // preference and its 21 stored meals can include dishes that now break
      // the new one (e.g. non-veg dishes left over after switching to veg —
      // see the complaint this was built for). Regenerating per meal only
      // fixes the slot touched, so the whole plan is rebuilt in the background
      // instead. Only fires when there's an active plan to replace, and only
      // on a REAL change (not every profile save) to avoid needless AI spend.
      // From HealthProfile: the saved document has no health keys with HEALTH_PROFILE_ONLY=true.
      const savedView = await viewOf(updatedUser);
      const savedProfile = savedView.profile;
      const newDietaryPreference = normalizeDietaryPreference(savedProfile?.dietaryPreference);
      if (newDietaryPreference && newDietaryPreference !== oldDietaryPreference) {
        PersonalizedDietPlan.exists({ userId: updatedUser._id, isActive: true, status: 'completed' })
          .then((hasActivePlan) => {
            if (!hasActivePlan) return;
            console.log(`[DietPlan] User ${updatedUser._id} changed diet type ${oldDietaryPreference || 'unset'} -> ${newDietaryPreference}; regenerating active plan in background`);
            const { generateDietAfterReport } = require('./dietRecommendationController');
            return generateDietAfterReport(updatedUser._id);
          })
          .catch((e) => console.error(`[DietPlan] Background regenerate on diet-type change failed for user ${updatedUser._id}:`, e.message));
      }

      const responseBody = {
        ...updatedUser.toObject(),
        profile: savedProfile, // health facts from HealthProfile
        foodPreferences: savedView.foodPreferences,
        password: undefined,
        // Same key the app always read; built from HealthGoal.
        nutritionGoal,
        bmiChanged,
        newBmi
      };

      res.json(responseBody);
    } else {
      res.status(404).json({ message: 'User not found' });
    }
  } catch (error) {
  if (error.name === 'ValidationError') {
    return res.status(400).json({ message: error.message });
  }
  res.status(500).json({ message: error.message });
}

};

exports.getSubscription = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('subscription').maxTimeMS(30000);
    res.json(user.subscription);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Change password for a logged-in user (Profile > Account Details)
// @route   POST /api/auth/change-password
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: 'Current password and new password are required' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'New password must be at least 6 characters long' });
    }

    const user = await User.findById(req.user._id).maxTimeMS(15000);
    if (!user) return res.status(404).json({ message: 'User not found' });

    // Google/Apple-only accounts have a random, never-shared password —
    // there's nothing real for the user to "verify" here.
    if (user.authProvider === 'google' || user.authProvider === 'apple') {
      return res.status(400).json({ message: `This account uses ${user.authProvider === 'google' ? 'Google' : 'Apple'} Sign-In and has no password to change` });
    }

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      // 400, not 401 — this is a wrong-input error, not an invalid/expired
      // auth token. The global axios interceptor treats any 401 as "your
      // session is dead" and force-logs the user out, which would silently
      // swallow this message before it ever reaches the UI.
      return res.status(400).json({ message: 'Current password is incorrect' });
    }

    if (currentPassword === newPassword) {
      return res.status(400).json({ message: 'New password must be different from your current password' });
    }

    user.password = newPassword; // hashed by the pre-save hook
    await user.save();

    // Revoke all other sessions — force re-login everywhere except this device
    await RefreshToken.deleteMany({ userId: user._id });
    user.device_id = null;
    await user.save();

    await logActivity(user._id, 'PASSWORD_CHANGED', 'authentication', {}, req);

    // Security alert email — fire-and-forget so a slow/down SMTP server
    // never delays this response.
    require('../services/emailService').sendPasswordChangedAlert(user.email, user.name).catch((e) => {
      console.error('Failed to send password-changed alert email:', e.message);
    });
    // Same alert as a push, so it reaches the phone straight away. Never blocks
    // the response; a user with no active token simply gets the email only.
    require('../services/fcmService').sendToUser(user._id, {
      title: 'Your password was changed',
      body: 'Not you? Secure your account now.',
      data: { type: 'password_changed' },
    }).catch((e) => console.error('Failed to send password-changed push:', e.message));

    res.json({ message: 'Password changed successfully. Please log in again on your other devices.' });
  } catch (error) {
    console.error('Change password error:', error.message);
    res.status(500).json({ message: 'Failed to change password. Please try again.' });
  }
};

// Admin only - create admin user
exports.createAdmin = async (req, res) => {
  try {
    const { name, email, password } = req.body;

    const existingUser = await User.findOne({ email }).maxTimeMS(30000);
    if (existingUser) {
      return res.status(400).json({ message: 'User already exists' });
    }

    const admin = await User.create({
      name,
      email,
      password,
      role: 'admin',
      subscription: { plan: 'take_plus', status: 'active', startDate: new Date() }
    });

    res.status(201).json({
      _id: admin._id,
      name: admin.name,
      email: admin.email,
      role: admin.role
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Upload profile picture to Cloudinary
exports.uploadProfilePicture = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    try {
      const dataBuffer = req.file.buffer || (req.file.path ? fs.readFileSync(req.file.path) : null);

      if (!dataBuffer) {
        console.error('❌ No file data found in req.file');
        throw new Error('File data is missing or corrupted');
      }

      const imageUrl = await cloudinary.uploadImage(dataBuffer, 'profile_pictures');

      if (!imageUrl) {
        console.error('❌ Cloudinary returned null URL. Check your environment variables.');
        throw new Error('Cloudinary upload failed - check server configuration');
      }

      user.profilePicture = imageUrl;
      await user.save();

      res.json({
        message: 'Profile picture uploaded successfully',
        profilePicture: user.profilePicture
      });
    } catch (uploadError) {
      console.error('Cloudinary upload error details:', uploadError);
      res.status(500).json({
        message: 'Cloudinary upload failed',
        error: uploadError.message,
        details: uploadError.toString()
      });
    }
  } catch (error) {
    console.error('Upload profile picture general error:', error);
    res.status(500).json({ message: 'Server error during upload', error: error.message });
  }
};

// --- Forgot Password Flow ---

// @desc    Forgot Password - Send code
// @route   POST /api/auth/forgot-password
exports.forgotPassword = async (req, res) => {
  try {
    const email = req.body.email?.toLowerCase().trim();
    const user = await User.findOne({ email });

    if (!user) {
      return res.status(404).json({ message: 'No user found with that email' });
    }

    // Generate 4-digit numeric code
    const resetCode = crypto.randomInt(1000, 10000).toString();

    // Set expiry (10 minutes); reset the attempt counter for the new code
    user.resetPasswordCode = resetCode;
    user.resetPasswordExpire = Date.now() + 10 * 60 * 1000;
    user.resetPasswordAttempts = 0;

    await user.save();

    // Send email
    const emailService = require('../services/emailService');
    const sent = await emailService.sendPasswordResetCode(user.email, user.name, resetCode);
    if (!sent?.success) return emailSendFailed(res);

    res.json({ success: true, message: 'Verification code sent to your email' });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ message: 'Failed to send reset code' });
  }
};

// @desc    Verify Reset Code
// @route   POST /api/auth/verify-reset-code
const MAX_RESET_CODE_ATTEMPTS = 5;

exports.verifyResetCode = async (req, res) => {
  try {
    const { code } = req.body;
    const email = req.body.email?.toLowerCase().trim();

    // Look up by email first (not by code) so failed guesses count against
    // this account's attempt limit — matching by code+email together would
    // let a distributed attacker (many IPs) brute-force the 4-digit code
    // since the per-IP rate limiter can't see it's the same target account.
    const user = await User.findOne({
      email,
      resetPasswordExpire: { $gt: Date.now() }
    });

    if (!user || !user.resetPasswordCode) {
      return res.status(400).json({ message: 'Invalid or expired verification code' });
    }

    if (user.resetPasswordAttempts >= MAX_RESET_CODE_ATTEMPTS) {
      return res.status(429).json({ message: 'Too many attempts. Please request a new code.' });
    }

    if (user.resetPasswordCode !== code) {
      user.resetPasswordAttempts += 1;
      await user.save();
      return res.status(400).json({ message: 'Invalid or expired verification code' });
    }

    res.json({ success: true, message: 'Code verified successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Reset Password
// @route   POST /api/auth/reset-password
exports.resetPassword = async (req, res) => {
  try {
    const { code, password } = req.body;
    const email = req.body.email?.toLowerCase().trim();
    const user = await User.findOne({
      email,
      resetPasswordExpire: { $gt: Date.now() }
    });

    if (!user || !user.resetPasswordCode) {
      return res.status(400).json({ message: 'Token expired or invalid. Please request a new code.' });
    }

    if (user.resetPasswordAttempts >= MAX_RESET_CODE_ATTEMPTS) {
      return res.status(429).json({ message: 'Too many attempts. Please request a new code.' });
    }

    if (user.resetPasswordCode !== code) {
      user.resetPasswordAttempts += 1;
      await user.save();
      return res.status(400).json({ message: 'Token expired or invalid. Please request a new code.' });
    }

    // Password complexity check (same as registration)
    if (password.length < 6) {
      return res.status(400).json({
        message: 'Password must be at least 6 characters long'
      });
    }

    // Set new password
    user.password = password;
    user.resetPasswordCode = undefined;
    user.resetPasswordExpire = undefined;
    user.resetPasswordAttempts = 0;

    await user.save();

    res.json({ success: true, message: 'Password reset successful. You can now login.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
// @desc    Verify Email
// @route   POST /api/auth/verify-email
exports.verifyEmail = async (req, res) => {
  try {
    const { email, code } = req.body;

    const user = await User.findOne({
      email,
      emailVerificationCode: code,
      emailVerificationExpire: { $gt: Date.now() }
    });

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired verification code' });
    }

    user.isEmailVerified = true;
    user.emailVerificationCode = undefined;
    user.emailVerificationExpire = undefined;
    await user.save();

    res.json({
      success: true,
      message: 'Email verified successfully',
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        isEmailVerified: user.isEmailVerified
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Resend Verification Code
// @route   POST /api/auth/resend-verify-code
exports.resendVerificationCode = async (req, res) => {
  try {
    const { email } = req.body;
    const user = await User.findOne({ email });

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (user.isEmailVerified) {
      return res.status(400).json({ message: 'Email already verified' });
    }

    const verificationCode = crypto.randomInt(100000, 1000000).toString();
    user.emailVerificationCode = verificationCode;
    user.emailVerificationExpire = Date.now() + 15 * 60 * 1000;
    await user.save();

    const emailService = require('../services/emailService');
    const sent = await emailService.sendVerificationCode(user.email, user.name, verificationCode);
    if (!sent?.success) return emailSendFailed(res);

    res.json({ success: true, message: 'Verification code resent' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
