/**
 * Mobile OTP login / signup:
 *   POST /otp/send   -> SMS code (cooldown, MSG91 failure handling)
 *   POST /otp/verify -> existing user: logged in; new number: verificationToken
 *   POST /register   -> with phoneVerificationToken, no email code needed
 * plus phoneOtpService's single-use / expiry / attempt-limit rules and
 * Shopify matching on an OTP-verified phone.
 *
 * No DB or network: model methods and smsService are mocked.
 * Run: node --test tests/phoneOtpAuth.test.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const smsService = require('../services/smsService');
const phoneOtp = require('../services/phoneOtpService');
const shopifyOfferService = require('../services/shopifyOfferService');
const { hashIdentifier } = require('../utils/shopifyOrder');
const User = require('../models/User');
const Otp = require('../models/Otp');
const RefreshToken = require('../models/RefreshToken');
const auth = require('../controllers/authController');

const run = (handler, body) => new Promise((resolve) => {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { resolve({ status: this.statusCode, body: payload }); },
  };
  handler({ body, headers: {}, query: {}, ip: '127.0.0.1' }, res);
});

const PHONE = '9876543210';
const secondsAgo = (s) => new Date(Date.now() - s * 1000);
const validOtpRecord = () => ({ _id: 'otp1', code: '123456', attempts: 0, createdAt: secondsAgo(30) });

// User.findOne(...) is chained with .maxTimeMS() in the controller.
const findOneReturning = (value) => () => ({ maxTimeMS: async () => value, then: (r) => r(value) });

// ---------------------------------------------------------------- normalize

test('normalizeIndianMobile accepts common formats, rejects non-mobiles', () => {
  assert.equal(phoneOtp.normalizeIndianMobile('9876543210'), PHONE);
  assert.equal(phoneOtp.normalizeIndianMobile('+91 98765 43210'), PHONE);
  assert.equal(phoneOtp.normalizeIndianMobile('919876543210'), PHONE);
  assert.equal(phoneOtp.normalizeIndianMobile('09876543210'), PHONE);
  assert.equal(phoneOtp.normalizeIndianMobile('1234567890'), null); // must start 6-9
  assert.equal(phoneOtp.normalizeIndianMobile('98765'), null);
  assert.equal(phoneOtp.normalizeIndianMobile(undefined), null);
});

// ---------------------------------------------------------------- /otp/send

test('otp/send: invalid phone -> 400, no SMS', async (t) => {
  const sms = t.mock.method(smsService, 'sendOtpSms', async () => ({}));
  const r = await run(auth.sendAuthOtp, { phone: '12345' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'INVALID_PHONE');
  assert.equal(sms.mock.callCount(), 0);
});

test('otp/send: sends a 6-digit code under purpose "auth"', async (t) => {
  t.mock.method(Otp, 'findOne', async () => null);
  const save = t.mock.method(Otp, 'findOneAndUpdate', async () => ({}));
  const sms = t.mock.method(smsService, 'sendOtpSms', async () => ({ type: 'success' }));

  const r = await run(auth.sendAuthOtp, { phone: '+91 98765 43210' });

  assert.equal(r.status, 200);
  assert.equal(r.body.resendAfterSeconds, 60);
  const [phone, code] = sms.mock.calls[0].arguments;
  assert.equal(phone, PHONE);
  assert.match(code, /^\d{6}$/);
  assert.deepEqual(save.mock.calls[0].arguments[0], { phone: PHONE, purpose: 'auth' });
});

test('otp/send: resend within 60s -> 429 with retryAfterSeconds', async (t) => {
  t.mock.method(Otp, 'findOne', async () => ({ createdAt: secondsAgo(20), code: '111111' }));
  const sms = t.mock.method(smsService, 'sendOtpSms', async () => ({}));
  const r = await run(auth.sendAuthOtp, { phone: PHONE });
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'OTP_RESEND_COOLDOWN');
  assert.ok(r.body.retryAfterSeconds > 0 && r.body.retryAfterSeconds <= 40);
  assert.equal(sms.mock.callCount(), 0);
});

test('otp/send: MSG91 failure -> 503 SMS_SEND_FAILED, stored code removed', async (t) => {
  t.mock.method(Otp, 'findOne', async () => null);
  t.mock.method(Otp, 'findOneAndUpdate', async () => ({}));
  const del = t.mock.method(Otp, 'deleteOne', async () => ({}));
  t.mock.method(smsService, 'sendOtpSms', async () => { throw new Error('Insufficient balance'); });
  t.mock.method(console, 'error', () => {});

  const r = await run(auth.sendAuthOtp, { phone: PHONE });

  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'SMS_SEND_FAILED');
  assert.deepEqual(del.mock.calls[0].arguments[0], { phone: PHONE, purpose: 'auth' });
});

// ---------------------------------------------------------------- /otp/verify

test('otp/verify: new number -> verified, isNewUser, verificationToken for this phone', async (t) => {
  t.mock.method(Otp, 'findOne', async () => validOtpRecord());
  t.mock.method(Otp, 'findOneAndDelete', async () => validOtpRecord());
  t.mock.method(User, 'findOne', findOneReturning(null));

  const r = await run(auth.verifyAuthOtp, { phone: PHONE, otp: '123456' });

  assert.equal(r.status, 200);
  assert.equal(r.body.verified, true);
  assert.equal(r.body.isNewUser, true);
  assert.equal(r.body.token, undefined); // no session for a number with no account
  assert.equal(phoneOtp.readVerificationToken(r.body.verificationToken), PHONE);
});

test('otp/verify: existing user -> logged in with access + refresh token', async (t) => {
  t.mock.method(Otp, 'findOne', async () => validOtpRecord());
  t.mock.method(Otp, 'findOneAndDelete', async () => validOtpRecord());
  const user = {
    _id: '64b000000000000000000001', name: 'A', email: 'a@b.com', phone: PHONE, role: 'user', isActive: true,
    isPhoneVerified: true, device_id: null, save: async () => {},
  };
  t.mock.method(User, 'findOne', findOneReturning(user));
  t.mock.method(RefreshToken, 'create', async () => ({}));
  t.mock.method(require('../services/healthGoalService'), 'getNutritionGoal', async () => null);
  t.mock.method(require('../services/gamificationService'), 'awardPoints', async () => {});  t.mock.method(console, 'log', () => {});

  const r = await run(auth.verifyAuthOtp, { phone: PHONE, otp: '123456' });

  assert.equal(r.status, 200);
  assert.equal(r.body.isNewUser, false);
  assert.equal(r.body._id, '64b000000000000000000001');
  assert.equal(jwt.verify(r.body.token, process.env.JWT_SECRET).id, '64b000000000000000000001');
  assert.match(r.body.refreshToken, /^[0-9a-f]{80}$/);
});

test('otp/verify: wrong code -> 400 OTP_INVALID with attemptsLeft, no login', async (t) => {
  t.mock.method(Otp, 'findOne', async () => validOtpRecord());
  t.mock.method(Otp, 'findOneAndUpdate', async () => ({ attempts: 1 }));
  const findUser = t.mock.method(User, 'findOne', findOneReturning(null));

  const r = await run(auth.verifyAuthOtp, { phone: PHONE, otp: '000000' });

  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'OTP_INVALID');
  assert.equal(r.body.attemptsLeft, 4);
  assert.equal(findUser.mock.callCount(), 0);
});

test('otp/verify: verificationToken for another phone is refused', async (t) => {
  const otherToken = phoneOtp.issueVerificationToken('9123456789');
  const r = await run(auth.verifyAuthOtp, { phone: PHONE, verificationToken: otherToken });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'PHONE_NOT_VERIFIED');
});

// ---------------------------------------------------------------- verification token

test('verification token cannot pass as an access token', () => {
  const token = phoneOtp.issueVerificationToken(PHONE);
  assert.throws(() => jwt.verify(token, process.env.JWT_SECRET));
});

test('an access token is not accepted as a verification token', () => {
  const access = jwt.sign({ id: '64b000000000000000000001', phone: PHONE, purpose: 'phone_verified' }, process.env.JWT_SECRET);
  assert.throws(() => phoneOtp.readVerificationToken(access), (e) => e.code === 'PHONE_NOT_VERIFIED');
});

// ---------------------------------------------------------------- /register

test('register: bad phoneVerificationToken -> 400 before anything else', async (t) => {
  const create = t.mock.method(User, 'create', async () => { throw new Error('should not be called'); });
  const r = await run(auth.register, {
    name: 'A', email: 'a@b.com', privacyPolicyAccepted: true, phoneVerificationToken: 'nope',
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'PHONE_NOT_VERIFIED');
  assert.equal(create.mock.callCount(), 0);
});

test('register: valid token -> no email code needed, phone verified, password optional', async (t) => {
  t.mock.method(User, 'findOne', findOneReturning(null));
  t.mock.method(require('../models/WaitlistUserEmail'), 'findOne', async () => null);
  const otpLookup = t.mock.method(Otp, 'findOne', async () => null);
  let created;
  // Stop right after User.create — the rest of signup isn't under test here.
  t.mock.method(User, 'create', async (doc) => { created = doc; throw new Error('stop'); });
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});

  const r = await run(auth.register, {
    name: 'A', email: 'A@B.com', privacyPolicyAccepted: true,
    phone: '9000000000', // ignored: the token's phone wins
    phoneVerificationToken: phoneOtp.issueVerificationToken(PHONE),
  });

  assert.equal(r.status, 500); // the 'stop' above
  assert.equal(otpLookup.mock.callCount(), 0);
  assert.equal(created.phone, PHONE);
  assert.equal(created.isPhoneVerified, true);
  assert.equal(created.isEmailVerified, false);
  assert.ok(created.password.length >= 32);
});

// ---------------------------------------------------------------- verifyPhoneOtp rules

const expectOtpError = async (promise, status, code) => {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof phoneOtp.PhoneOtpError);
    assert.equal(err.status, status);
    assert.equal(err.code, code);
    return true;
  });
};

test('verify: correct code is consumed (single use)', async (t) => {
  t.mock.method(Otp, 'findOne', async () => validOtpRecord());
  const consume = t.mock.method(Otp, 'findOneAndDelete', async () => validOtpRecord());
  await phoneOtp.verifyPhoneOtp(PHONE, '123456', 'auth');
  assert.deepEqual(consume.mock.calls[0].arguments[0], { _id: 'otp1', code: '123456' });
});

test('verify: already consumed by a parallel request -> OTP_INVALID', async (t) => {
  t.mock.method(Otp, 'findOne', async () => validOtpRecord());
  t.mock.method(Otp, 'findOneAndDelete', async () => null);
  await expectOtpError(phoneOtp.verifyPhoneOtp(PHONE, '123456', 'auth'), 400, 'OTP_INVALID');
});

test('verify: expired code (TTL sweep not run yet) -> OTP_INVALID', async (t) => {
  t.mock.method(Otp, 'findOne', async () => ({ ...validOtpRecord(), createdAt: secondsAgo(601) }));
  t.mock.method(Otp, 'deleteOne', async () => ({}));
  await expectOtpError(phoneOtp.verifyPhoneOtp(PHONE, '123456', 'auth'), 400, 'OTP_INVALID');
});

test('verify: 5th wrong code deletes it -> OTP_TOO_MANY_ATTEMPTS', async (t) => {
  t.mock.method(Otp, 'findOne', async () => ({ ...validOtpRecord(), attempts: 4 }));
  t.mock.method(Otp, 'findOneAndUpdate', async () => ({ attempts: 5 }));
  const del = t.mock.method(Otp, 'deleteOne', async () => ({}));
  await expectOtpError(phoneOtp.verifyPhoneOtp(PHONE, '000000', 'auth'), 429, 'OTP_TOO_MANY_ATTEMPTS');
  assert.equal(del.mock.callCount(), 1);
});

test('verify: right code refused once attempts are used up', async (t) => {
  t.mock.method(Otp, 'findOne', async () => ({ ...validOtpRecord(), attempts: 5 }));
  t.mock.method(Otp, 'deleteOne', async () => ({}));
  await expectOtpError(phoneOtp.verifyPhoneOtp(PHONE, '123456', 'auth'), 429, 'OTP_TOO_MANY_ATTEMPTS');
});

// ---------------------------------------------------------------- Shopify matching

test('shopify: verified phone matches an order placed with that phone', () => {
  const secret = 's';
  const { identityMatches } = shopifyOfferService._internal;
  const purchase = { emailHashes: [], phoneHashes: [hashIdentifier('phone', PHONE, secret)] };
  assert.equal(identityMatches(purchase, { phone: PHONE, isPhoneVerified: true }, secret), true);
  assert.equal(identityMatches(purchase, { phone: PHONE, isPhoneVerified: false }, secret), false);
});

test('shopify: verified email still matches; unverified email does not', () => {
  const secret = 's';
  const { identityMatches } = shopifyOfferService._internal;
  const purchase = { emailHashes: [hashIdentifier('email', 'a@b.com', secret)], phoneHashes: [] };
  assert.equal(identityMatches(purchase, { email: 'a@b.com', isEmailVerified: true }, secret), true);
  assert.equal(identityMatches(purchase, { email: 'a@b.com', isEmailVerified: false }, secret), false);
});

// ---------------------------------------------------------------- smsService

test('smsService: unconfigured in production throws instead of pretending to send', async (t) => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  delete process.env.MSG91_AUTH_KEY;
  delete process.env.MSG91_OTP_TEMPLATE_ID;
  process.env.NODE_ENV = 'production';
  await assert.rejects(smsService.sendOtpSms(PHONE, '123456'), /not configured/);
});
