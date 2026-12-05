const axios = require('axios');

// MSG91 Flow API (DLT-compliant template-based SMS) — https://docs.msg91.com/p/tf9GTextN/e/kFJ0KEC5xk
//
// Env (read on each call, so tests and config reloads see the current values):
//   MSG91_AUTH_KEY         MSG91 dashboard -> API -> Auth Key
//   MSG91_OTP_TEMPLATE_ID  MSG91's own template ID (NOT the DLT template ID) for
//                          the template mapped to your DLT-approved OTP text
//   MSG91_OTP_VAR_NAME     The variable name in that MSG91 template, without the
//                          ## marks: ##OTP## -> "OTP", ##var1## -> "var1".
//                          Defaults to "OTP".
const getConfig = () => ({
  authKey: process.env.MSG91_AUTH_KEY,
  templateId: process.env.MSG91_OTP_TEMPLATE_ID,
  varName: process.env.MSG91_OTP_VAR_NAME || 'OTP',
});

// MSG91 expects country code + 10-digit number, no '+' or leading zeros (e.g. 919876543210)
const toMsg91Mobile = (phone) => {
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  throw new Error('Invalid phone number format');
};

// Sends a 6-digit OTP via SMS. Throws if MSG91 rejects it.
//
// When MSG91 isn't configured: outside production the code is logged instead
// of sent, so local development works without SMS credits. In production that
// would tell users "code sent" while nothing was sent, so it throws instead.
exports.sendOtpSms = async (phone, otp) => {
  const { authKey, templateId, varName } = getConfig();

  if (!authKey || !templateId) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('MSG91 is not configured (MSG91_AUTH_KEY / MSG91_OTP_TEMPLATE_ID missing)');
    }
    console.warn(`[smsService] MSG91 not configured — OTP for ${phone} is: ${otp}`);
    return { skipped: true };
  }

  const mobile = toMsg91Mobile(phone);

  let data;
  try {
    ({ data } = await axios.post(
      'https://control.msg91.com/api/v5/flow/',
      {
        template_id: templateId,
        short_url: '0',
        recipients: [{ mobiles: mobile, [varName]: otp }],
      },
      {
        headers: { authkey: authKey, 'Content-Type': 'application/json' },
        timeout: 10000,
      }
    ));
  } catch (err) {
    // Log MSG91's own reason (e.g. "Invalid template", "Insufficient balance"),
    // never the request — its headers carry the auth key.
    const reason = err.response?.data?.message || err.message;
    console.error(`[smsService] MSG91 request failed (status ${err.response?.status ?? 'none'}):`, reason);
    throw new Error(`MSG91 request failed: ${reason}`);
  }

  if (data?.type !== 'success') {
    console.error('[smsService] MSG91 rejected the SMS:', data?.message);
    throw new Error(data?.message || 'Failed to send SMS via MSG91');
  }

  return data;
};

exports.toMsg91Mobile = toMsg91Mobile;
