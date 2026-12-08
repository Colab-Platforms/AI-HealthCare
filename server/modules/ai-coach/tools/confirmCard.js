// The "save this? yes / no" card (8 Dec, production pass). One card per reply:
// profile facts, a meal and logs asked in the same reply share one confirmId,
// so one "haan" answers all of them and nothing is dropped.
//
// What counts as an answer:
//   - the app's button: { confirm: { id, answer } } -> exact, no text parsing
//   - typed text, strictly: the WHOLE message is a yes / no phrase
//       "haan", "yes please", "haan bhai", "save karo"         -> yes
//       "nahi", "mat karo", "no thanks"                         -> no
//       "haan par 40 min tha", "45 min", "nahi 2 glass tha"     -> edit (new numbers:
//                                                                  the card is rebuilt, never saved as is)
//       "haan acha tha", "ok so what should I eat?"             -> null (not an answer: the
//                                                                  card is asked again once)
// A confirmId is claimed once in the DB (coachStateRepo.claimConfirm), so a
// double tap or a retried request never saves twice.

const crypto = require('crypto');

const norm = (m) => String(m || '').toLowerCase()
    .replace(/[\u{1F300}-\u{1FAFF}☀-➿]/gu, ' ') // emoji
    .replace(/[^a-z0-9\s']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Stretched spellings ("haaan", "yesss", "okkk") collapse to one letter run.
const squeeze = (w) => w.replace(/(.)\1+/g, '$1');
const FILLER = new Set(['bhai', 'bro', 'please', 'pls', 'plz', 'yaar', 'ji', 'sir', 'na', 'dear', 'thanks', 'thank', 'you', 'its', 'fine', 'just', 'go', 'ahead']);
const YES = new Set([
    'yes', 'yeah', 'yea', 'yep', 'yup', 'ha', 'han', 'hn', 'haji', 'ok', 'okay', 'oky', 'k', 'sure', 'bilkul', 'zarur', 'zaroor', 'correct', 'right',
    'save', 'save it', 'save karo', 'save kar do', 'save kardo', 'save kr do', 'kar do', 'kardo', 'kr do', 'krdo', 'kar de', 'karde',
    'log karo', 'log kar do', 'log kardo', 'log kr do', 'theek hai', 'thik hai', 'thk hai', 'ha kar do', 'han kar do', 'ha kardo', 'han kardo',
    'do it', 'ha save karo', 'han save karo', 'yes save', 'yes log', 'yes do it', 'ha log karo', 'han log karo', 'ji han', 'ji ha',
]);
const NO = new Set([
    'no', 'nope', 'nah', 'nahi', 'nai', 'nhi', 'nahin', 'mat', 'mat karo', 'mat kar', 'mat karna', 'cancel', 'rehne do', 'rehne de',
    'no thanks', 'nahi chahiye', 'nhi chahiye', 'dont', "don't", 'do not', 'skip', 'chhodo', 'chodo', 'mat save karo', 'save mat karo', 'log mat karo',
]);
const YES_START = /^(yes|yeah|yep|yup|ha|han|ok|okay|ji|haji|theek|thik)\b/;
const NO_START = /^(no|nahi|nai|nhi|nahin|mat|nope|nah)\b/;

// -> 'yes' | 'no' | 'edit' | null
const sq = (set) => new Set([...set].map((x) => x.split(' ').map(squeeze).join(' ')));
const YES_SQ = sq(YES);
const NO_SQ = sq(NO);
function answerOf(message) {
    const all = norm(message).split(' ').filter(Boolean).map(squeeze);
    if (all.length === 1 && all[0] === 'ji') return 'yes'; // "ji" alone is a yes
    const words = [...all];
    while (words.length && FILLER.has(words[words.length - 1])) words.pop();
    while (words.length > 1 && FILLER.has(words[0])) words.shift();
    if (!words.length) return null;
    const phrase = words.join(' ');
    if (YES_SQ.has(phrase)) return 'yes';
    if (NO_SQ.has(phrase)) return 'no';
    // A number or a correction rides on the card: rebuild it, don't save it as is.
    if (/\d/.test(phrase) || ((YES_START.test(phrase) || NO_START.test(phrase)) && /\b(par|but|lekin|magar|actually|galat|wrong|change|badal)\b/.test(phrase))) return 'edit';
    return null;
}

const newConfirmId = () => crypto.randomUUID();

// The pending card in a coach state, if still answerable.
//   -> { id, reasked, facts, food, log } | null
function pendingCard(cs, now, windowMs) {
    const live = (p) => p && p.askedAt && (now.getTime() - new Date(p.askedAt).getTime()) < windowMs && (now.getTime() - new Date(p.askedAt).getTime()) > -5 * 60 * 1000;
    const facts = live(cs?.pendingConfirm) ? cs.pendingConfirm : null;
    const food = live(cs?.pendingFoodLog) ? cs.pendingFoodLog : null;
    const log = live(cs?.pendingLog) && cs.pendingLog.entries?.length ? cs.pendingLog : null;
    const doctor = live(cs?.pendingDoctor) && cs.pendingDoctor.key ? cs.pendingDoctor : null;
    if (!facts && !food && !log && !doctor) return null;
    const id = facts?.confirmId || food?.confirmId || log?.confirmId || doctor?.confirmId || null;
    return { id, reasked: Boolean(facts?.reasked || food?.reasked || log?.reasked), facts, food, log, doctor };
}

// What the card holds, for "you didn't answer" lines and the fallback question.
function cardLabels(card) {
    const out = [];
    if (card?.facts?.facts?.length) out.push(...card.facts.facts.map((f) => String(f.value || f.target || '').slice(0, 60)).filter(Boolean));
    if (card?.food?.entry) out.push(String(card.food.entry.name || card.food.entry.description || 'meal').slice(0, 60));
    if (card?.log?.entries?.length) out.push(...card.log.entries.map((e) => e.label).filter(Boolean));
    if (card?.doctor?.question?.english) out.push(card.doctor.question.english);
    return out;
}

// Does the reply already end with the yes / no question?
const ASKS = /\?\s*$|\((haan|han|yes)\s*\/\s*(nahi|nahin|no)\)\s*[.!]?\s*$/i;
const replyAsks = (reply) => ASKS.test(String(reply || '').trim().slice(-200));

function fallbackQuestion(card, hinglish) {
    if (card.doctor) {
        if (card.doctor.needOption) return `${hinglish ? 'Kaunsa' : 'Which one'}: ${card.doctor.options.join(hinglish ? ' ya ' : ' or ')}?`;
        return `${(hinglish ? card.doctor.question?.hinglish : card.doctor.question?.english) || card.doctor.question?.english} ${hinglish ? '(haan / nahi)' : '(yes / no)'}`;
    }
    const what = [];
    if (card.facts) what.push(hinglish ? 'profile mein save' : 'save to your profile');
    if (card.food || card.log) what.push(hinglish ? 'app mein log' : 'log in the app');
    return hinglish ? `${what.join(' aur ')} kar doon? (haan / nahi)`.replace(/^./, (c) => c.toUpperCase())
        : `Shall I ${what.join(' and ')}? (yes / no)`;
}

// The same log, whatever its label says ("Walking 25 min (medium)" twice).
// Real staging 8 Dec: the classifier re-read the earlier message from the
// history, the old and new card merged and one walk was saved twice.
function entryKey(e) {
    return [e.kind, e.activityType, e.duration, e.type, e.value, e.systolic, e.diastolic, e.readingContext, e.amount, e.unit, e.drinkType]
        .map((v) => (v === undefined || v === null ? '' : String(v).toLowerCase())).join('|');
}
// Later entries win (an edit replaces the earlier numbers' twin, if any).
function dedupeEntries(entries = []) {
    const byKey = new Map();
    for (const e of entries) byKey.set(entryKey(e), e);
    return [...byKey.values()];
}

// Old card + new card: a new entry replaces the old one in the same slot (a
// workout of that activity, or that reading kind): "haan par 40 min tha"
// leaves one 40 min run, not a 30 and a 40.
const slotKey = (e) => (e.kind === 'exercise' ? `exercise|${e.activityType}` : String(e.kind));
function mergeEntries(oldEntries = [], newEntries = []) {
    const slots = new Set(newEntries.map(slotKey));
    return dedupeEntries([...oldEntries.filter((e) => !slots.has(slotKey(e))), ...newEntries]);
}

// Which of a question's options the message names ("prediabetes", "type 2",
// "gout hai"), else null. Words common to all options don't decide.
function optionOf(message, options = []) {
    const m = ` ${norm(message).replace(/type\s*2/g, 'type2')} `;
    const words = (o) => norm(o).replace(/type\s*2/g, 'type2').split(' ').filter((w) => w.length > 2);
    const all = options.map(words);
    const shared = new Set(all.length > 1 ? all[0].filter((w) => all.every((ws) => ws.includes(w))) : []);
    // A word inside another option's word ("diabetes" in "prediabetes") is ambiguous: ask.
    const inOther = (w, i) => all.some((ws, j) => j !== i && ws.some((x) => x !== w && x.includes(w)));
    const hits = options.filter((o, i) => all[i].some((w) => !shared.has(w) && !inOther(w, i) && m.includes(` ${w} `)));
    return hits.length === 1 ? hits[0] : null;
}

module.exports = { optionOf, answerOf, newConfirmId, pendingCard, cardLabels, replyAsks, fallbackQuestion, entryKey, dedupeEntries, mergeEntries };
