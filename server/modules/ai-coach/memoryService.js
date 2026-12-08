// Refreshes the coach's routine notes (tools/memoryNotes.js) off the request
// path (8 Dec). Every 4th user message the chat schedules a job; the job reads
// the saved chat (ChatHistory: the app saves it, Redis first) and the current
// notes, asks Haiku what changed, and writes the merged notes in one update.
//
//   scheduleMemoryUpdate(userId)  QStash (30 s later, so the app's history save
//                                 lands first), else in this process; only the
//                                 user id travels, never chat text. Never throws.
//   runMemoryUpdate(userId)       the worker (POST /api/coach/internal/memory-update)

const { extractNoteChanges, mergeNotes } = require('./tools/memoryNotes');

const WORKER_PATH = '/api/coach/internal/memory-update';
const DELAY_SECONDS = 30;

function workerUrl() {
    const base = String(process.env.API_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    return /^https?:\/\//.test(base) ? `${base}${WORKER_PATH}` : null;
}

async function runMemoryUpdate(userId, {
    client = new (require('@anthropic-ai/sdk'))({ apiKey: process.env.ANTHROPIC_API_KEY }),
    loadChat = async (id) => (await require('../../services/chatHistoryService').getHistory(id))?.messages || [],
    repo = require('./orchestrator/coachStateRepo').mongoRepo,
    now = new Date(),
    logger = console,
} = {}) {
    const [chat, state] = await Promise.all([loadChat(userId), repo.load(userId)]);
    const recent = (chat || []).filter((m) => m && typeof m.content === 'string' && m.content.trim()).slice(-12);
    if (!recent.some((m) => m.role === 'user')) return { status: 'no_chat' };
    const notes = state.memoryNotes || [];
    const changes = await extractNoteChanges({ client, recent, notes });
    const next = mergeNotes(notes, changes, now);
    await repo.setMemoryNotes(userId, next);
    logger.info?.(`[AICoach] memory notes ${notes.length} -> ${next.length} (+${changes.add.length} / -${changes.remove.length})`);
    return { status: 'done', before: notes.length, after: next.length };
}

async function scheduleMemoryUpdate(userId, {
    url = workerUrl(),
    client = process.env.QSTASH_TOKEN ? new (require('@upstash/qstash').Client)({ token: process.env.QSTASH_TOKEN }) : null,
    runLocal = (id) => setImmediate(() => { runMemoryUpdate(id).catch((e) => console.error(`[AICoach] memory update failed: ${e.message}`)); }),
    logger = console,
} = {}) {
    if (!userId) return 'skipped';
    if (client && url) {
        try {
            await client.publishJSON({ url, body: { userId: String(userId) }, delay: DELAY_SECONDS, retries: 2 });
            return 'queued';
        } catch (err) {
            logger.warn(`[AICoach] memory job not queued, running here: ${err.message}`);
        }
    }
    runLocal(String(userId));
    return 'local';
}

module.exports = { runMemoryUpdate, scheduleMemoryUpdate, WORKER_PATH };
