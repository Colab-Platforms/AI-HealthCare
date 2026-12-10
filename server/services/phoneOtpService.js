const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const Otp = require('../models/Otp');
const smsService = require('./smsService');

// SMS OTP issue + verify, shared by flows that prove phone ownership.
// Each code is stored per (phone, purpose), so a code sent for signup can't be
// used for another flow and the reverse.

const RESEND_COOLDOWN_SECONDS = 60;
const MAX_VERIFY_ATTEMPTS = 5;

class PhoneOtpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }

  toJSON() {
    return { success: false, code: this.code, message: this.message, ...this.extra };
  }
}

// Indian mobile numbers: 10 digits starting 6-9. Accepts "+91 98765 43210",
// "919876543210", "09876543210" etc. and returns the 10-digit form we store on
// User.phone, or null if it isn't a valid mobile number.
const normalizeIndianMobile = (raw) => {
  if (raw === undefined || raw === null) return null;
  let digits = String(raw).replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
};

const codesMatch = (expected, given) => {
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(given));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const isExpired = (record) =>
  !record.createdAt || Date.now() - new Date(record.createdAt).getTime() > Otp.TTL_SECONDS * 1000;

/**
 * Creates a fresh 6-digit code for (phone, purpose) and sends it by SMS.
 * Throws PhoneOtpError:
 *   429 OTP_RESEND_COOLDOWN  a code was sent less than 60s ago (retryAfterSeconds)
 *   503 SMS_SEND_FAILED      MSG91 failed; the stored code is removed so the user can retry at once
 */
const sendPhoneOtp = async (phone, purpose) => {
  const existing = await Otp.findOne({ phone, purpose });
  if (existing && !isExpired(existing)) {
    const elapsedSeconds = (Date.now() - new Date(existing.createdAt).getTime()) / 1000;
    if (elapsedSeconds < RESEND_COOLDOWN_SECONDS) {
      const retryAfterSeconds = Math.ceil(RESEND_COOLDOWN_SECONDS - elapsedSeconds);
      throw new PhoneOtpError(
        429,
        'OTP_RESEND_COOLDOWN',
        `Please wait ${retryAfterSeconds} seconds before requesting a new code.`,
        { retryAfterSeconds }
      );
    }
  }

  const code = crypto.randomInt(100000, 1000000).toString();
  await Otp.findOneAndUpdate(
    { phone, purpose },
    { phone, purpose, code, attempts: 0, createdAt: new Date() },
    { upsert: true, new: true }
  );

  try {
    await smsService.sendOtpSms(phone, code);
  } catch (err) {
    console.error(`[phoneOtp] SMS send failed (purpose=${purpose}):`, err.message);
    await Otp.deleteOne({ phone, purpose }).catch(() => {});
    throw new PhoneOtpError(
      503,
      'SMS_SEND_FAILED',
      'We could not send the code to your phone right now. Please try again in a few minutes.'
    );
  }

  return { resendAfterSeconds: RESEND_COOLDOWN_SECONDS };
};

/**
 * Checks the code and consumes it (single use). Throws PhoneOtpError:
 *   400 OTP_INVALID            wrong, expired or already-used code (attemptsLeft when known)
 *   429 OTP_TOO_MANY_ATTEMPTS  too many wrong guesses; the code is deleted, request a new one
 */
const verifyPhoneOtp = async (phone, otp, purpose) => {
  const invalid = (extra) =>
    new PhoneOtpError(400, 'OTP_INVALID', 'Invalid or expired verification code', extra);

  if (!otp) throw invalid();

  const record = await Otp.findOne({ phone, purpose });
  // MongoDB's TTL sweep runs about once a minute, so check expiry ourselves too.
  if (!record || isExpired(record)) {
    if (record) await Otp.deleteOne({ _id: record._id }).catch(() => {});
    throw invalid();
  }

  if ((record.attempts || 0) >= MAX_VERIFY_ATTEMPTS) {
    await Otp.deleteOne({ _id: record._id }).catch(() => {});
    throw new PhoneOtpError(429, 'OTP_TOO_MANY_ATTEMPTS', 'Too many incorrect attempts. Please request a new code.');
  }

  if (!codesMatch(record.code, otp)) {
    const updated = await Otp.findOneAndUpdate(
      { _id: record._id },
      { $inc: { attempts: 1 } },
      { new: true }
    );
    const attemptsUsed = updated?.attempts ?? (record.attempts || 0) + 1;
    if (attemptsUsed >= MAX_VERIFY_ATTEMPTS) {
      await Otp.deleteOne({ _id: record._id }).catch(() => {});
      throw new PhoneOtpError(429, 'OTP_TOO_MANY_ATTEMPTS', 'Too many incorrect attempts. Please request a new code.');
    }
    throw invalid({ attemptsLeft: MAX_VERIFY_ATTEMPTS - attemptsUsed });
  }

  // Delete only if still the same code, so two parallel requests can't both use it.
  const consumed = await Otp.findOneAndDelete({ _id: record._id, code: record.code });
  if (!consumed) throw invalid();
};

// ---------------------------------------------------------------------------
// Phone verification token
//
// After /otp/verify succeeds for a number with no account, the client gets
// this token and sends it to /register to prove the phone was verified (the
// OTP itself is single use and already consumed). Also returned with a
// device-conflict 409, so the client can retry login with forceLogin without
// a new SMS.
//
// Signed with a key derived from JWT_SECRET, not JWT_SECRET itself, so this
// token can never pass as an access token in middleware/auth.js.
// ---------------------------------------------------------------------------

const VERIFICATION_TOKEN_TTL_SECONDS = 15 * 60;
const VERIFICATION_TOKEN_PURPOSE = 'phone_verified';

const verificationSecret = () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update('phone-verification-token').digest('hex');
};

const issueVerificationToken = (phone) =>
  jwt.sign({ phone, purpose: VERIFICATION_TOKEN_PURPOSE }, verificationSecret(), {
    expiresIn: VERIFICATION_TOKEN_TTL_SECONDS,
  });

// Returns the verified 10-digit phone, or throws PhoneOtpError 400 PHONE_NOT_VERIFIED.
const readVerificationToken = (token) => {
  try {
    const payload = jwt.verify(String(token || ''), verificationSecret());
    const phone = payload?.purpose === VERIFICATION_TOKEN_PURPOSE ? normalizeIndianMobile(payload.phone) : null;
    if (phone) return phone;
  } catch {
    // fall through
  }
  throw new PhoneOtpError(
    400,
    'PHONE_NOT_VERIFIED',
    'Phone verification expired or invalid. Please verify your mobile number again.'
  );
};

module.exports = {
  PhoneOtpError,
  normalizeIndianMobile,
  sendPhoneOtp,
  verifyPhoneOtp,
  issueVerificationToken,
  readVerificationToken,
  RESEND_COOLDOWN_SECONDS,
  MAX_VERIFY_ATTEMPTS,
  VERIFICATION_TOKEN_TTL_SECONDS,
  // AUTH: login code from /otp/send. VERIFY_PHONE: logged-in user verifying
  // or changing their number (onboarding step). REGISTER: unused, kept so old
  // records stay readable.
  PURPOSE: { REGISTER: 'register', AUTH: 'auth', VERIFY_PHONE: 'verify_phone' },
};
