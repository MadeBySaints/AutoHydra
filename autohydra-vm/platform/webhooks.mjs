/**
 * Outgoing webhooks.
 *
 * AutoHydra only ever sends an HTTP POST to a URL the owner gave it: there is
 * no inbound listener here. The record stored in platform.json carries the
 * name, format, events, enabled flag and host; the URL and signing secret live
 * in the vault and never leave it except on the outgoing request.
 */
import crypto from 'node:crypto';

export const WEBHOOK_EVENTS = [
  'run.started', 'run.completed', 'run.failed', 'run.capped',
  'approval.needed', 'question.asked', 'agent.hired', 'task.created',
  'webhook.test',
];
export const WEBHOOK_DEFAULT_EVENTS = ['run.completed', 'run.failed', 'approval.needed'];
export const WEBHOOK_FORMATS = ['autohydra', 'slack', 'discord', 'generic'];
export const WEBHOOK_DELIVERY_LOG_LIMIT = 50;
export const WEBHOOK_SECRET_HEADER = 'x-autohydra-signature';
export const WEBHOOK_MAX_ATTEMPTS = 3;
export const WEBHOOK_RETRY_WAITS_MS = [5000, 30000];
export const WEBHOOK_TIMEOUT_MS = 10000;

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

const cleanText = (value, max = 200) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

/** Validate the record fields that are safe to store in platform.json. */
export function validWebhookRecord(body, existing = {}) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};

  const rawName = input.name !== undefined ? input.name : (base.name ?? 'Webhook');
  if (typeof rawName !== 'string') throw badRequest('Webhook `name` must be text.');
  const name = rawName.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!name || name.length > 80) throw badRequest('Webhook `name` must be 1 to 80 characters.');

  const format = String(input.format !== undefined ? input.format : (base.format ?? 'autohydra'));
  if (!WEBHOOK_FORMATS.includes(format)) {
    throw badRequest(`Webhook \`format\` must be one of: ${WEBHOOK_FORMATS.join(', ')}.`);
  }

  const rawEvents = input.events !== undefined ? input.events : (base.events ?? WEBHOOK_DEFAULT_EVENTS);
  if (!Array.isArray(rawEvents)) throw badRequest('Webhook `events` must be a list.');
  const events = [...new Set(rawEvents.map((event) => String(event)))];
  if (events.some((event) => !WEBHOOK_EVENTS.includes(event))) {
    throw badRequest('Webhook `events` contains an unknown event name.');
  }
  if (events.length < 1 || events.length > WEBHOOK_EVENTS.length) {
    throw badRequest(`Webhook \`events\` must have 1 to ${WEBHOOK_EVENTS.length} entries.`);
  }

  const enabled = input.enabled !== undefined ? input.enabled : (base.enabled ?? true);
  if (typeof enabled !== 'boolean') throw badRequest('Webhook `enabled` must be true or false.');

  return { name, format, events, enabled };
}

/**
 * Validate the URL the owner pasted. HTTPS is the default; plain HTTP is only
 * allowed for a loopback host and only when the owner ticked "allow local".
 * No userinfo, no fragment.
 */
export function validWebhookUrl(value, { allowLocal = false } = {}) {
  if (typeof value !== 'string') throw badRequest('Webhook URL must be text.');
  const text = value.trim();
  if (!text) throw badRequest('Webhook URL is required.');
  if (text.length > 2000) throw badRequest('Webhook URL is too long.');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw badRequest('Webhook URL must be a valid URL.');
  }
  if (url.username || url.password) throw badRequest('Webhook URL must not contain a username or password.');
  if (url.hash) throw badRequest('Webhook URL must not contain a fragment.');
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol === 'https:') return url.toString();
  if (url.protocol === 'http:' && local && allowLocal) return url.toString();
  if (url.protocol === 'http:' && local) throw badRequest('Local HTTP webhooks need the "allow local" option.');
  throw badRequest('Webhook URL must start with https:// (http:// only for localhost with "allow local").');
}

/** Safe display form: host plus the last four path characters, never the secret. */
export function maskWebhookUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    const path = parsed.pathname.replace(/^\/+|\/+$/g, '');
    const tail = path ? path.slice(-4) : '';
    return tail ? `${parsed.hostname}/…/${tail}` : `${parsed.hostname}/…`;
  } catch {
    return '';
  }
}

export function webhookHost(url) {
  try {
    return new URL(String(url || '')).hostname;
  } catch {
    return '';
  }
}

/** A copy-once signing secret; 24 random bytes render as 32 URL-safe characters. */
export function generateWebhookSecret() {
  return crypto.randomBytes(24).toString('base64url');
}

export function signWebhookBody(secret, rawBody) {
  const digest = crypto
    .createHmac('sha256', String(secret ?? ''))
    .update(String(rawBody ?? ''), 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

function pair(value) {
  const row = value && typeof value === 'object' ? value : {};
  return { id: String(row.id ?? ''), name: String(row.name ?? '') };
}

function normalizeEnvelope(envelope) {
  const row = envelope && typeof envelope === 'object' ? envelope : {};
  const run = row.run && typeof row.run === 'object' ? row.run : {};
  return {
    event: String(row.event ?? ''),
    at: String(row.at ?? ''),
    office: pair(row.office),
    studio: pair(row.studio),
    department: pair(row.department),
    crew: pair(row.crew),
    agent: pair(row.agent),
    task: pair(row.task),
    run: { id: String(run.id ?? ''), status: String(run.status ?? ''), url: String(run.url ?? '') },
    summary: String(row.summary ?? ''),
  };
}

function summaryLine(envelope) {
  const event = cleanText(envelope.event, 60);
  const summary = cleanText(envelope.summary, 280);
  return summary ? `${event}: ${summary}` : event;
}

/** Turn the shared envelope into the raw JSON body for one format. */
export function formatWebhookBody(format, envelope) {
  if (!WEBHOOK_FORMATS.includes(format)) throw badRequest('Unknown webhook format.');
  const data = normalizeEnvelope(envelope);
  if (format === 'autohydra') return JSON.stringify(data);
  const line = summaryLine(data);
  if (format === 'slack') return JSON.stringify({ text: line });
  if (format === 'generic') return JSON.stringify({ event: data.event, summary: data.summary });
  const embed = { title: data.event || 'AutoHydra' };
  if (data.summary) embed.description = data.summary;
  if (data.at) embed.timestamp = data.at;
  return JSON.stringify({ content: line, embeds: [embed] });
}

function redact(text, url, secret) {
  let out = cleanText(text, 200);
  for (const value of [url, secret]) {
    if (value && value.length >= 4) out = out.split(String(value)).join('[redacted]');
  }
  return out.slice(0, 200);
}

function retryAfterMs(response) {
  try {
    const header = response?.headers?.get?.('retry-after');
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(60000, Math.round(seconds * 1000));
  } catch {
    /* no usable header */
  }
  return 0;
}

async function oneAttempt({ url, secret, body, event, fetchImpl, timeoutMs }) {
  const headers = {
    'content-type': 'application/json',
    'user-agent': 'AutoHydra-Webhook/1',
    'x-autohydra-event': event,
  };
  if (secret) headers[WEBHOOK_SECRET_HEADER] = signWebhookBody(secret, body);

  const controller = new AbortController();
  let timer;
  let timedOut = false;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      try { controller.abort(); } catch { /* already gone */ }
      reject(Object.assign(new Error('timed out'), { name: 'AbortError' }));
    }, timeoutMs);
  });
  try {
    const res = await Promise.race([
      Promise.resolve().then(() => fetchImpl(url, {
        method: 'POST', headers, body, redirect: 'manual', signal: controller.signal,
      })),
      timeout,
    ]);
    const status = Number(res?.status) || 0;
    let responseText = '';
    try { responseText = await res.text(); } catch { /* body is optional */ }
    return {
      status,
      ok: status >= 200 && status < 300,
      responseText: redact(responseText, url, secret),
      retryAfter: retryAfterMs(res),
      error: '',
    };
  } catch (error) {
    const timeoutHit = timedOut || error?.name === 'AbortError' || /timed out/i.test(String(error?.message || ''));
    if (timeoutHit) return { status: 0, ok: false, responseText: '', retryAfter: 0, error: 'timed out', retry: true };
    const code = error?.cause?.code || error?.code || error?.message || 'request failed';
    return {
      status: 0, ok: false, responseText: '', retryAfter: 0, retry: true,
      error: `network error: ${redact(code, url, secret)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deliver one event. Three attempts at most (immediately, after 5 s, after
 * 30 s), retrying only a network error, a 5xx or a 429. A redirect is never
 * followed, so the signature cannot be forwarded to another host.
 */
export async function deliverWebhook({
  url, secret = '', format = 'autohydra', envelope,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = WEBHOOK_TIMEOUT_MS,
  allowLocal = false,
  onAttempt,
} = {}) {
  const empty = (error) => ({ ok: false, status: 0, attempts: 0, durationMs: 0, responseText: '', error });
  let safeUrl;
  try { safeUrl = validWebhookUrl(url, { allowLocal }); }
  catch { return empty('invalid URL'); }

  let body;
  try { body = formatWebhookBody(format, envelope); }
  catch { return empty('invalid format'); }

  const event = cleanText(envelope?.event ?? '', 80);
  const started = Date.now();
  let attempts = 0;
  let last = { status: 0, ok: false, responseText: '', error: 'request failed' };

  for (let index = 0; index < WEBHOOK_MAX_ATTEMPTS; index += 1) {
    attempts = index + 1;
    const got = await oneAttempt({ url: safeUrl, secret: String(secret || ''), body, event, fetchImpl, timeoutMs });
    const status = got.status;
    let error = got.error;
    if (!error && !got.ok) {
      if (status >= 300 && status < 400) error = 'redirect refused';
      else error = `HTTP ${status}`;
    }
    last = { status, ok: got.ok, responseText: got.responseText, error };
    const retryable = Boolean(got.ok === false && (got.retry || status === 429 || (status >= 500 && status <= 599)));
    const more = retryable && attempts < WEBHOOK_MAX_ATTEMPTS;
    const waitMs = more
      ? (status === 429 && got.retryAfter > 0 ? got.retryAfter : WEBHOOK_RETRY_WAITS_MS[index])
      : 0;
    if (onAttempt) {
      try { onAttempt({ attempt: attempts, status, ok: got.ok, error, waitMs }); } catch { /* observer must not break delivery */ }
    }
    if (!more) break;
    await sleep(waitMs);
  }

  const result = {
    ok: Boolean(last.ok),
    status: last.status,
    attempts,
    durationMs: Date.now() - started,
    responseText: last.responseText || '',
    error: last.ok ? '' : redact(last.error, safeUrl, String(secret || '')),
  };
  return result;
}

/** One bounded delivery-log row: status and timing only, never the payload. */
export function deliveryLogRow(result, { event = '', webhookId = '', now = Date.now() } = {}) {
  return {
    at: new Date(now).toISOString(),
    event: cleanText(event, 80),
    webhookId: String(webhookId || ''),
    status: Number(result?.status) || 0,
    ok: Boolean(result?.ok),
    attempts: Number(result?.attempts) || 0,
    durationMs: Number(result?.durationMs) || 0,
    error: cleanText(result?.error || '', 160),
  };
}
