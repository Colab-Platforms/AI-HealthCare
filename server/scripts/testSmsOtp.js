// Sends one real OTP SMS through MSG91 to check the DLT + MSG91 setup works.
// Uses the same code path as signup (services/smsService.sendOtpSms), but
// touches no database and creates no OTP record — the code is only printed.
//
// Run from the server folder:
//   node scripts/testSmsOtp.js 9876543210
//   node scripts/testSmsOtp.js +919876543210 --otp 123456   (send a fixed code)
require('dotenv').config();
const crypto = require('crypto');
const smsService = require('../services/smsService');
const { normalizeIndianMobile } = require('../services/phoneOtpService');

const args = process.argv.slice(2);
const rawPhone = args.find((a) => !a.startsWith('--'));
const otpFlag = args.indexOf('--otp');
const fixedOtp = otpFlag !== -1 ? args[otpFlag + 1] : null;

const fail = (msg) => {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
};

(async () => {
  if (!rawPhone) fail('Usage: node scripts/testSmsOtp.js <mobile number> [--otp 123456]');

  const phone = normalizeIndianMobile(rawPhone);
  if (!phone) fail(`"${rawPhone}" is not a valid Indian mobile number (10 digits starting 6-9).`);
  if (fixedOtp && !/^\d{4,8}$/.test(fixedOtp)) fail('--otp must be 4-8 digits.');

  // Check config here, so the script never falls back to smsService's
  // "not configured — log the code instead" development mode.
  const missing = ['MSG91_AUTH_KEY', 'MSG91_OTP_TEMPLATE_ID'].filter((k) => !process.env[k]);
  if (missing.length) fail(`Missing in server/.env: ${missing.join(', ')}`);

  const otp = fixedOtp || crypto.randomInt(100000, 1000000).toString();
  const varName = process.env.MSG91_OTP_VAR_NAME || 'OTP';

  console.log('\nMSG91 SMS test');
  console.log('  To:           +91', phone);
  console.log('  Template ID: ', process.env.MSG91_OTP_TEMPLATE_ID);
  console.log('  Variable:    ', `${varName} (template must contain ##${varName}##)`);
  console.log('  Auth key:    ', `set (${process.env.MSG91_AUTH_KEY.length} chars)`);
  console.log('  OTP sent:    ', otp);
  console.log('\nSending...');

  const started = Date.now();
  try {
    const data = await smsService.sendOtpSms(phone, otp);
    console.log(`\n✅ MSG91 accepted the SMS (${Date.now() - started} ms)`);
    console.log('  Response:', JSON.stringify(data));
    console.log(`
"Accepted" means MSG91 took the request — not yet that the phone received it.
  1. Check the phone for an SMS with code ${otp}.
  2. If it doesn't arrive in ~1 minute: MSG91 dashboard -> Reports / Logs,
     search this number (or the request ID above). The delivery status there
     shows DLT rejections, e.g. template/sender ID mismatch or DND blocking.
`);
    process.exit(0);
  } catch (err) {
    console.error(`\n❌ MSG91 did not accept the SMS (${Date.now() - started} ms)`);
    console.error('  Reason:', err.message);
    console.error(`
Common causes:
  - "Invalid authkey" / 401       -> wrong MSG91_AUTH_KEY, or IP whitelisting is on
                                     and this machine's IP isn't added
  - template / flow not found     -> MSG91_OTP_TEMPLATE_ID is the DLT ID instead of
                                     MSG91's own template ID
  - insufficient balance          -> add SMS credits in MSG91
`);
    process.exit(1);
  }
})();
