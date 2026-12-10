// Whose report is this? (3 Dec). A user may upload a parent's or a child's
// report; before this, every report changed the user's own health score,
// supplement suggestions and report comparison. Pure and synchronous: runs on
// the name / age / gender the report analysis already extracted, so it adds
// no AI call and no time to the upload.
//
// Rules (strict, 3 Dec: a wrong owner is worse than one extra tap):
//   - self ONLY when the name on the report is exactly the user's name
//     (titles / case / word order ignored) and age / gender do not differ
//   - everything else asks the user once: a close name ("Amish K", "A. Kumar",
//     a spelling change), another first name (a father shares the surname),
//     no name on the report, gender differs, age differs by more than 3 years
//
//   reportOwnership(report, { userName, hp }) -> { verdict: 'self' | 'needs_confirmation', reasons: [...] }

const { ageFrom } = require('./profileFacts');

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'master', 'baby', 'smt', 'shri', 'shree', 'sri', 'kumari', 'kum', 'mst', 'md']);
const AGE_TOLERANCE = 3;

function nameTokens(name) {
    return String(name || '')
        .toLowerCase()
        .normalize('NFKD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z\s.]/g, ' ')
        .split(/[\s.]+/)
        .filter((t) => t && !TITLES.has(t));
}

function genderOf(v) {
    const g = String(v || '').trim().toLowerCase();
    if (/^(m|male|man|boy|purush)$/.test(g)) return 'male';
    if (/^(f|female|woman|girl|mahila|stree)$/.test(g)) return 'female';
    return null;
}

// 'exact': the same words as the user's name (titles, case and word order
// ignored: "MR. KUMAR AMISH" = "Amish Kumar"). 'partial': close but not the
// same ("Amish K", "A. Kumar", "Mr Amish", a spelling change): ask.
// false: another first name. null: no name to compare.
function namesMatch(reportName, userName) {
    const r = nameTokens(reportName);
    const u = nameTokens(userName);
    if (!r.length || !u.length) return null; // unknown
    const same = r.length === u.length && [...r].sort().join(' ') === [...u].sort().join(' ');
    if (same) return 'exact';
    const [uFirst] = u;
    // Only the first name on the report ("Amish", "Mr Amish"), or only a first
    // name in the app and the report adds a surname: the user's (3 Dec).
    if (r.length === 1 && r[0] === uFirst) return 'exact';
    if (u.length === 1 && r[0] === uFirst) return 'exact';
    const uLast = u.length > 1 ? u[u.length - 1] : null;
    if (r.includes(uFirst)) return 'partial';
    const initialOnly = r.some((t) => t.length === 1 && t === uFirst[0]);
    if (initialOnly && uLast && r.includes(uLast)) return 'partial';
    return false;
}

function reportOwnership(report = {}, { userName = '', hp = null } = {}) {
    const reasons = [];
    const at = report.reportDate ? new Date(report.reportDate) : new Date();
    const userAge = ageFrom(hp?.basic, Number.isNaN(at.getTime()) ? new Date() : at);
    const userGender = genderOf(hp?.basic?.gender);
    const repGender = genderOf(report.patientGender);
    const repAge = Number(report.patientAge);

    if (userGender && repGender && userGender !== repGender) reasons.push('gender_differs');
    if (typeof userAge === 'number' && Number.isFinite(repAge) && repAge > 0 && Math.abs(repAge - userAge) > AGE_TOLERANCE) reasons.push('age_differs');
    const name = namesMatch(report.patientName, userName);
    if (name === false) reasons.push('name_differs');

    // Health data is sensitive: only the exact name is taken as the user's
    // own report; anything less (close spelling, initials, no name) is asked once.
    if (name === 'partial') reasons.push('name_not_exact');
    if (name === null) reasons.push('no_name_on_report');

    if (reasons.length) return { verdict: 'needs_confirmation', reasons };
    return { verdict: 'self', reasons };
}

module.exports = { reportOwnership, namesMatch, nameTokens };

// Mongo filter for "the user's own reports" (old reports without owner count as own).
module.exports.OWN_REPORT_FILTER = Object.freeze({ 'owner.verdict': { $nin: ['needs_confirmation', 'family', 'other'] } });
