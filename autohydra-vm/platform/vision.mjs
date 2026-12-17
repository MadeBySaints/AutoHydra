/**
 * The vision station's engine. A model that can see gets screenshots directly
 * from its run loop; for a text model, `look` sends one image to one model that can see and brings back
 * words; the agent's history and every other tool stay untouched.
 *
 * Which model sees images, in order: the agent's own model when its name says it
 * can, the first local model whose name is a vision family, and otherwise
 * nothing — a clear refusal naming the way out beats a text model pretending.
 */
import { ANTHROPIC_BASE, ANTHROPIC_DEFAULT_MODEL, LOCAL_BASE } from './providers.mjs';

// Families known to accept image input. A name that matches none of these is
// treated as text-only, which is the safe direction: a refusal is visible.
export const VISION_HINTS = /(claude-(3|(sonnet|opus|haiku|fable)-[4-9])|gpt-4o|gpt-4\.1|gpt-5|gemini|qwen[\d.]*[-_.]?vl|llava|vision|minicpm-v|moondream|pixtral|internvl)/i;

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export function seesImages(provider, model) {
  // Delegates keep their own model and history; there is no image channel here.
  if (provider === 'codex' || provider === 'opencode') return false;
  if (provider === 'anthropic') return true;
  // A gateway is a pipe, not a promise: `compatible` may route a text-only model,
  // so it is judged by its model's name like every other route instead of being
  // assumed able. Guessing wrong here is the one thing the station cannot do.
  return VISION_HINTS.test(String(model || ''));
}

/** The model a `look` call will use, or null when this machine has none. */
export function pickVisionModel({ provider, model, localModels = [] } = {}) {
  if (seesImages(provider, model)) return { provider, model, source: 'agent' };
  const local = (Array.isArray(localModels) ? localModels : [])
    .map((name) => String(name || '').trim())
    .find((name) => name && VISION_HINTS.test(name));
  if (local) return { provider: 'local', model: local, source: 'local' };
  return null;
}

/** What to say when no model can see: name the two ways out for this route. */
export function visionHint(provider, model) {
  const wayOut = provider === 'compatible' || provider === 'openrouter'
    ? 'or point this route at a model that can see (gpt-4o, gemini, llava) under Models.'
    : 'or put the agent on Claude.';
  return `No model on this machine can read images: this run uses ${model || 'a text model'} (${provider}). `
    + `Pull a vision model into Ollama (llava, qwen2.5vl or moondream) and it is used automatically, ${wayOut}`;
}

export function imageMediaType(name = '') {
  const lower = String(name).toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

/**
 * One image, one prompt, one answer. Anthropic takes a base64 block; every
 * other route (Ollama's /v1, OpenRouter, FreeLLMAPI) takes an image_url data URI.
 */
export async function describeImage({
  provider,
  baseUrl,
  model,
  key = '',
  bytes,
  mediaType = 'image/png',
  question = '',
  note = '',
  timeoutMs = Number(process.env.PLATFORM_MODEL_TIMEOUT_MS) || 120000,
} = {}) {
  const buffer = Buffer.from(bytes || []);
  if (!buffer.length) throw new Error('The image is empty.');
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error(`The image is too large to look at (${buffer.length} bytes, max ${MAX_IMAGE_BYTES}).`);
  }
  const base = String(baseUrl || (provider === 'anthropic' ? ANTHROPIC_BASE : LOCAL_BASE)).replace(/\/$/, '');
  const asked = String(question || '').trim().slice(0, 800)
    || 'Describe this image for someone who cannot see it: the layout, every readable label, and anything that looks wrong.';
  const ask = note ? `${asked}\n\n${note}` : asked;
  const data = buffer.toString('base64');
  const anthropic = provider === 'anthropic';
  const body = anthropic
    ? {
      model: model || ANTHROPIC_DEFAULT_MODEL,
      max_tokens: 1024,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
          { type: 'text', text: ask },
        ],
      }],
    }
    : {
      model,
      max_tokens: 1024,
      stream: false,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: ask },
          { type: 'image_url', image_url: { url: `data:${mediaType};base64,${data}` } },
        ],
      }],
    };

  let res;
  try {
    res = await fetch(anthropic ? `${base}/v1/messages` : `${base}/chat/completions`, {
      method: 'POST',
      headers: anthropic
        ? { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }
        : { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(5000, Number(timeoutMs) || 120000)),
    });
  } catch (error) {
    throw new Error(`Cannot reach the vision model at ${base}: ${(error && error.message) || error}`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const json = JSON.parse(text);
      detail = json.error?.message || json.message || detail;
    } catch { /* keep the raw excerpt */ }
    if (res.status === 401 || res.status === 403) {
      throw new Error('The vision model rejected its key. Check the route under Models.');
    }
    throw new Error(`The vision model refused the request (${res.status}). ${detail}`.trim());
  }
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`The vision model returned non-JSON: ${text.slice(0, 200)}`);
  }
  const out = anthropic
    ? (Array.isArray(json?.content) ? json.content : []).filter((block) => block.type === 'text').map((block) => block.text).join('\n')
    : (json?.choices?.[0]?.message?.content ?? '');
  const words = String(out || '').trim();
  if (!words) throw new Error('The vision model returned no words.');
  return words;
}
