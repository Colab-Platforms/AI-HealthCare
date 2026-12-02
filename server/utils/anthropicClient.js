// One place that sends an Anthropic Messages API request.
// CLAUDE_VIA_OPENROUTER=true sends the same request to the same Claude model
// through OpenRouter (paid from OpenRouter credit) and returns the answer in
// the Anthropic response shape, so callers do not change.
const axios = require('axios');

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';

const viaOpenRouter = () => process.env.CLAUDE_VIA_OPENROUTER === 'true';

// claude-sonnet-4-6 -> anthropic/claude-sonnet-4.6
const toOpenRouterModel = (model) => (model.includes('/')
  ? model
  : `anthropic/${model.replace(/-(\d+)-(\d+)$/, '-$1.$2')}`);

const blockText = (b) => (typeof b === 'string' ? b : b?.text || '');

function toOpenAIPart(block) {
  if (typeof block === 'string') return { type: 'text', text: block };
  if (block.type === 'text') return { type: 'text', text: block.text };
  const src = block.source || {};
  if (block.type === 'image' && src.type === 'base64') {
    return { type: 'image_url', image_url: { url: `data:${src.media_type};base64,${src.data}` } };
  }
  if (block.type === 'image' && src.type === 'url') {
    return { type: 'image_url', image_url: { url: src.url } };
  }
  if (block.type === 'document' && src.type === 'base64') {
    return { type: 'file', file: { filename: 'document.pdf', file_data: `data:${src.media_type};base64,${src.data}` } };
  }
  throw new Error(`anthropicClient: unsupported content block "${block.type}"`);
}

function toOpenAIMessages(body) {
  const out = [];
  const system = Array.isArray(body.system) ? body.system.map(blockText).join('\n') : body.system;
  if (system) out.push({ role: 'system', content: system });
  for (const m of body.messages || []) {
    out.push({
      role: m.role,
      content: typeof m.content === 'string' ? m.content : m.content.map(toOpenAIPart),
    });
  }
  return out;
}

const STOP_REASONS = { length: 'max_tokens', stop: 'end_turn', end_turn: 'end_turn' };

async function postViaOpenRouter(body, { timeout } = {}) {
  const key = (process.env.OPENROUTER_API_KEY || '').trim();
  if (!key) throw new Error('OPENROUTER_API_KEY missing');
  const resp = await axios.post(OPENROUTER_API_URL, {
    model: toOpenRouterModel(body.model),
    messages: toOpenAIMessages(body),
    max_tokens: body.max_tokens,
    temperature: body.temperature,
    reasoning: { enabled: false },
  }, {
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': process.env.APP_URL || 'https://takehealth.app',
      'X-Title': 'Take Health',
    },
    timeout,
  });
  const choice = resp.data?.choices?.[0];
  const text = choice?.message?.content;
  if (!text) throw new Error(`OpenRouter returned no text (${resp.data?.error?.message || 'empty'})`);
  const usage = resp.data?.usage || {};
  return {
    status: resp.status,
    data: {
      content: [{ type: 'text', text }],
      stop_reason: STOP_REASONS[choice.finish_reason] || choice.finish_reason || null,
      usage: {
        input_tokens: usage.prompt_tokens || 0,
        output_tokens: usage.completion_tokens || 0,
        cache_read_input_tokens: usage.prompt_tokens_details?.cached_tokens || 0,
        cache_creation_input_tokens: 0,
      },
      model: resp.data?.model,
    },
  };
}

/**
 * Same as axios.post(ANTHROPIC_API_URL, body, options) — the result has the
 * Anthropic shape (data.content[0].text, data.usage, data.stop_reason).
 * Streaming is only possible on the direct path; callers check isStreamable().
 */
function postMessages(body, { headers = {}, timeout = 120000, ...rest } = {}) {
  if (viaOpenRouter()) return postViaOpenRouter(body, { timeout });
  return axios.post(ANTHROPIC_API_URL, body, {
    headers: {
      'x-api-key': (process.env.ANTHROPIC_API_KEY || '').trim(),
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
      ...headers,
    },
    timeout,
    ...rest,
  });
}

module.exports = {
  postMessages,
  viaOpenRouter,
  isStreamable: () => !viaOpenRouter(),
  hasKey: () => (viaOpenRouter() ? !!process.env.OPENROUTER_API_KEY : !!process.env.ANTHROPIC_API_KEY),
  toOpenRouterModel,
  toOpenAIMessages,
};
