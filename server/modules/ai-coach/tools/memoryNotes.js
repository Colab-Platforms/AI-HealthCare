// What the coach remembers about the user across chats (8 Dec, memory pass C):
// short notes on routine and habits ("walks at 6 am", "works night shifts",
// "gym Mon / Wed / Fri"). Health facts never live here: conditions, medicines,
// allergies, symptoms and food likes go to the HealthProfile (with a yes), the
// single source every module reads.
//
// Written only off the request path (QStash job every few messages, or "bhool
// jao") with one atomic update, never by the chat graph's own save, so a
// running chat can't overwrite fresh notes with stale ones.

const MAX_NOTES = 15;
const MAX_NOTE_CHARS = 120;
const NOTE_EVERY_USER_MESSAGES = 4;

// Anything health-shaped is refused, whatever the model returned.
const HEALTH_RE = /\b(diabet\w*|sugar|bp|blood pressure|hypertension|thyroid|cholesterol|asthma|pcos|cancer|heart|kidney|liver|depress\w*|anxiety|bipolar|adhd|pregnan\w*|allerg\w*|medicine|medication|tablet|dawai|dawa|pill|insulin|metformin|mg\b|dose|symptom|pain|dard|injur\w*|surgery|operation|disease|bimari|diagnos\w*|condition|period|hiv|std)\b/i;

const SCHEMA = {
    type: 'object', additionalProperties: false, required: ['add', 'remove'],
    properties: {
        add: { type: 'array', items: { type: 'string' } },
        remove: { type: 'array', items: { type: 'string' } },
    },
};
const SYSTEM = `You keep a short list of notes a health coach remembers about a user across chats.
Notes are ONLY lasting routine, schedule, lifestyle and practical context: when they walk / work out / sleep / eat, work shifts, travel, family setup, gym days, cooking situation, budget, goals they are working towards with a date.
NEVER write notes about health conditions, medicines, allergies, symptoms, mental health, body numbers or food likes / dislikes (those are kept elsewhere). Never note one-off events ("ate pizza today").
Write each note in short plain English, third person, max 15 words ("Walks at 6 am before work").
Return add (new notes) and remove (existing notes, copied exactly, that the new messages make wrong or outdated). If nothing new: both empty.`;

// recent: [{ role, content }], notes: [{ text, at }] -> { add: [text], remove: [text] }
async function extractNoteChanges({ client, recent, notes, model = 'claude-haiku-5-5' }) {
    const chat = recent.slice(-12).map((m) => `${m.role === 'user' ? 'User' : 'Coach'}: ${String(m.content).slice(0, 500)}`).join('\n');
    const r = await client.messages.create({
        model,
        max_tokens: 600,
        thinking: { type: 'disabled' },
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content: `Current notes:\n${notes.map((n) => `- ${n.text}`).join('\n') || '(none)'}\n\nRecent chat:\n${chat}` }],
    }, { timeout: 15000 });
    if (r.stop_reason === 'refusal' || r.stop_reason === 'max_tokens') return { add: [], remove: [], usage: r.usage };
    const out = JSON.parse(r.content.find((b) => b.type === 'text').text);
    return { add: out.add || [], remove: out.remove || [], usage: r.usage };
}

// Pure merge: drop removed, refuse health-shaped and duplicate notes, newest
// first, at most MAX_NOTES.
function mergeNotes(notes = [], { add = [], remove = [] } = {}, now = new Date()) {
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    const gone = new Set(remove.map(norm));
    const kept = notes.filter((n) => !gone.has(norm(n.text)));
    const seen = new Set(kept.map((n) => norm(n.text)));
    const fresh = [];
    for (const raw of add) {
        const text = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE_CHARS);
        if (!text || HEALTH_RE.test(text) || seen.has(norm(text))) continue;
        seen.add(norm(text));
        fresh.push({ text, at: now });
    }
    return [...fresh, ...kept].slice(0, MAX_NOTES);
}

// "bhool jao": all notes, or the ones containing the words the user named.
function forgetNotes(notes = [], words = '') {
    const keys = String(words).toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    if (!keys.length) return [];
    return notes.filter((n) => !keys.some((k) => n.text.toLowerCase().includes(k)));
}

module.exports = { extractNoteChanges, mergeNotes, forgetNotes, HEALTH_RE, MAX_NOTES, NOTE_EVERY_USER_MESSAGES };
