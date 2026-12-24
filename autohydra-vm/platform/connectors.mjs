/**
 * Connector layer: bring-your-own credentials, mostly read-only tools.
 *
 * Every connector stores non-secret configuration on the connection record and
 * secrets in the encrypted vault. Tools are offered to the local/Claude agent
 * loops for the duration of a run; each tool is a thin wrapper over a public
 * HTTP API, an ICS/RSS feed, Postgres, or an MCP server.
 *
 * Built-in tools are read-only by default. A driver may mark an individual tool
 * `requiresApproval: true` (BoardHydra's writes do), and the executor then asks
 * the user before that call runs, exactly as it does for an MCP tool.
 *
 * OAuth connectors (Gmail, Google Drive, OneDrive) use the user's own OAuth
 * client and a loopback callback on 127.0.0.1/localhost:53682. No shared
 * client secret ships with AutoHydra.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { McpClient } from './mcp-client.mjs';

const FETCH_TIMEOUT = 25000;
const MAX_TEXT = 200000;
const OAUTH_PORT = 53682;
const OAUTH_REDIRECT = `http://localhost:${OAUTH_PORT}/callback`;
const OAUTH_STATE_TTL = 10 * 60 * 1000;

/* ------------------------------ small helpers ----------------------------- */

const now = () => new Date().toISOString();
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * A base URL that will carry a credential must be https, or plain http only
 * on this machine (loopback). Returns the parsed URL.
 */
export function secureCredentialBase(value, what = 'This service') {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    throw new Error(`${what} needs a full http(s) URL.`);
  }
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return url;
  throw new Error(`${what} must use https://. Plain http:// is allowed only for 127.0.0.1, localhost or ::1.`);
}

async function request(url, options = {}) {
  return fetch(url, {
    ...options,
    redirect: options.redirect || 'follow',
    signal: AbortSignal.timeout(Number(options.timeout) || FETCH_TIMEOUT),
  });
}

async function readCapped(res, max = MAX_TEXT) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      const keep = Math.max(0, max - (size - value.length));
      if (keep) chunks.push(value.subarray(0, keep));
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

async function requestJson(url, options = {}, what = 'Request') {
  // These requests carry credentials, so a redirect is refused: a 3xx to
  // another host could replay the Authorization header there.
  const res = await request(url, { redirect: 'error', ...options });
  const text = await readCapped(res, 2 * 1024 * 1024);
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* handled below */
  }
  if (!res.ok) {
    const detail = json?.message
      || json?.error?.message
      || (typeof json?.error === 'string' ? json.error : '')
      || json?.errors?.[0]?.message
      || text.slice(0, 300);
    throw new Error(`${what} failed (${res.status}). ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.trim());
  }
  if (json === null) throw new Error(`${what} returned a non-JSON response.`);
  return json;
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripHtml(html) {
  return decodeEntities(String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function trimText(value, max = 6000) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}\n… [truncated ${text.length - max} chars]` : text;
}

const stringArray = (items) => items.filter((item) => typeof item === 'string' && item.length > 0);

export function splitArgs(text) {
  const out = [];
  let current = '';
  let quote = null;
  for (const char of String(text || '')) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current) {
        out.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  if (current) out.push(current);
  return out;
}

function parseEnv(text) {
  const env = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const at = trimmed.indexOf('=');
    if (at <= 0) continue;
    env[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1);
  }
  return env;
}

function safeName(name, fallback = 'connector') {
  const cleaned = String(name || '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || fallback).slice(0, 32);
}

function validToolName(name) {
  return String(name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

/* ------------------------------- custom API -------------------------------- */

const CUSTOM_AUTH = ['bearer', 'header', 'query'];
const CUSTOM_AUTH_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

const customBadRequest = (message) => Object.assign(new Error(message), { status: 400 });

/** The API link, parsed and checked. Only http(s) is accepted, and no userinfo. */
function customBase(config) {
  let url;
  try {
    url = new URL(String(config?.apiBase || ''));
  } catch {
    throw customBadRequest('"API link" must be a full http(s) URL, e.g. https://api.example.com/v1.');
  }
  if (!/^https?:$/.test(url.protocol)) {
    throw customBadRequest('"API link" must start with http:// or https://.');
  }
  // A remote key over cleartext is a leak. Local services may stay http.
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw customBadRequest('Use https:// for a remote API. http:// is allowed only for 127.0.0.1, localhost or ::1.');
  }
  if (url.username || url.password) {
    throw customBadRequest('"API link" must not contain a username or password. Put the key in the token field.');
  }
  url.hash = '';
  return url;
}

/** Fill the defaults that depend on the chosen auth style, and reject unsafe names. */
function normalizeCustomConfig(config) {
  const base = customBase(config);
  // A key in the link would be served back by publicConnection(), so keep it in the
  // vault. Common auth parameter names are rejected with a direct instruction.
  for (const name of ['key', 'apikey', 'api_key', 'token', 'access_token']) {
    if (base.searchParams.has(name)) {
      throw customBadRequest(`Put the ${name} value in the token field, not in the API link.`);
    }
  }
  config.apiBase = base.toString();
  config.auth = CUSTOM_AUTH.includes(config.auth) ? config.auth : 'bearer';
  if (config.auth === 'bearer') {
    delete config.authName;
  } else {
    config.authName = String(config.authName || (config.auth === 'header' ? 'X-API-Key' : 'api_key')).trim();
    if (!CUSTOM_AUTH_NAME.test(config.authName)) {
      throw customBadRequest('"Header or parameter name" may use letters, numbers, dot, dash and underscore only.');
    }
  }
  if (config.notes) config.notes = String(config.notes).trim().slice(0, 600);
  return config;
}

function customToolSlug(connection) {
  return safeName(connection?.name, 'api').toLowerCase().slice(0, 30);
}

/** The final URL for one call. The key never travels to another origin. */
function customUrl(ctx, pathArg = '', query = {}) {
  const base = customBase(ctx.config);
  const extra = String(pathArg || '').trim();
  let url;
  if (!extra) {
    url = new URL(base.toString());
  } else if (/^https?:\/\//i.test(extra) || extra.startsWith('//')) {
    throw new Error('`path` must be a path on the connected API, not a full URL.');
  } else if (extra.startsWith('/')) {
    url = new URL(extra, base.origin);
  } else {
    url = new URL(`${base.pathname.replace(/\/+$/, '')}/${extra}`, base.origin);
  }
  if (url.origin !== base.origin) throw new Error('That path leaves the connected API.');
  url.hash = '';
  for (const [key, value] of base.searchParams) {
    if (!url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      url.searchParams.delete(key);
      for (const item of value) url.searchParams.append(key, String(item));
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

/** Add the saved key in the style the owner chose. */
function customAuth(ctx, url, headers) {
  const token = String(ctx.secret?.token || '').trim();
  if (!token) throw new Error('This connection has no token saved. Delete it and add it again.');
  const auth = ctx.config?.auth || 'bearer';
  if (auth === 'query') {
    url.searchParams.set(ctx.config?.authName || 'api_key', token);
  } else if (auth === 'header') {
    headers[ctx.config?.authName || 'X-API-Key'] = token;
  } else {
    headers.authorization = `Bearer ${token}`;
  }
}

async function readCustomResponse(res) {
  const text = await readCapped(res, 200000);
  const contentType = res.headers.get('content-type') || '';
  let json = null;
  if (/json/i.test(contentType) || /^[\[{]/.test(text.trim())) {
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON after all */
    }
  }
  return { ok: res.ok, status: res.status, contentType, json, text };
}

function customError(result, name = 'The API', secret = '') {
  const body = result.json;
  const detail = body && typeof body === 'object'
    ? body.error?.message
      || (typeof body.error === 'string' ? body.error : '')
      || body.message
      || body.detail
      || body.error?.code
      || ''
    : '';
  let snippet = detail ? String(detail) : String(result.text || '').trim().slice(0, 240);
  if (secret) snippet = snippet.split(String(secret)).join('[redacted]');
  return `${name} answered ${result.status}${snippet ? `: ${snippet}` : '.'}`;
}

function customResult(result) {
  const out = { status: result.status };
  if (result.json !== null) out.json = result.json;
  else out.text = trimText(result.text, 30000);
  if (result.contentType && !/json/i.test(result.contentType)) out.content_type = result.contentType;
  return out;
}

/** One request, following only same-origin redirects so the key cannot leak. */
async function customFetch(ctx, { method = 'GET', path: pathArg = '', query = {}, body = null } = {}) {
  const base = customBase(ctx.config);
  const url = customUrl(ctx, pathArg, query);
  const headers = { accept: 'application/json, text/plain;q=0.9, */*;q=0.8' };
  customAuth(ctx, url, headers);
  const verb = String(method || 'GET').toUpperCase();
  const options = { method: verb, headers, redirect: 'manual' };
  if (body !== undefined && body !== null && !['GET', 'HEAD'].includes(verb)) {
    options.body = typeof body === 'string' ? body : JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  let target = url;
  for (let hop = 0; hop < 4; hop += 1) {
    const res = await request(target.toString(), options);
    if (![301, 302, 303, 307, 308].includes(res.status)) return readCustomResponse(res);
    const location = res.headers.get('location');
    if (!location) return readCustomResponse(res);
    const next = new URL(location, target);
    if (next.origin !== base.origin) {
      await res.body?.cancel().catch(() => {});
      throw new Error('The API redirected to another host. Point the connection at that host instead.');
    }
    await res.body?.cancel().catch(() => {});
    if (res.status === 303 || ([301, 302].includes(res.status) && verb === 'POST')) {
      options.method = 'GET';
      delete options.body;
      delete headers['content-type'];
    }
    customAuth(ctx, next, headers);
    target = next;
  }
  throw new Error('The API redirected too many times.');
}

/* ------------------------------- ICS / RSS -------------------------------- */

function parseIcsDate(value, params = []) {
  const raw = String(value || '').trim();
  const tzid = (params.find((p) => /^TZID=/i.test(p)) || '').slice(5);
  let match = raw.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!match) return null;
  const [, y, m, d, hh, mm, ss, z] = match;
  if (!hh) {
    return { ms: Date.UTC(Number(y), Number(m) - 1, Number(d)), allDay: true, iso: `${y}-${m}-${d}` };
  }
  let ms;
  if (z) ms = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
  else ms = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)).getTime();
  return { ms, allDay: false, iso: new Date(ms).toISOString(), tzid };
}

function unescapeIcs(value) {
  return decodeEntities(String(value || '').replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\'));
}

export function parseIcsEvents(text, { from = Date.now() - 86400000, to = Date.now() + 7 * 86400000 } = {}) {
  const unfolded = String(text || '').replace(/\r?\n[ \t]/g, '');
  const events = [];
  let current = null;
  for (const line of unfolded.split(/\r?\n/)) {
    if (/^BEGIN:VEVENT$/i.test(line)) {
      current = {};
      continue;
    }
    if (/^END:VEVENT$/i.test(line)) {
      if (current) events.push(current);
      current = null;
      continue;
    }
    if (!current) continue;
    const at = line.indexOf(':');
    if (at < 0) continue;
    const left = line.slice(0, at);
    const value = line.slice(at + 1);
    const [name, ...params] = left.split(';');
    const key = name.toUpperCase();
    if (['SUMMARY', 'DESCRIPTION', 'LOCATION', 'UID', 'STATUS'].includes(key)) current[key] = unescapeIcs(value);
    else if (key === 'DTSTART' || key === 'DTEND') current[key] = parseIcsDate(value, params);
  }
  return events
    .map((event) => {
      const start = event.DTSTART;
      if (!start || typeof start.ms !== 'number') return null;
      if (start.ms < from || start.ms > to) return null;
      return {
        summary: event.SUMMARY || '(no title)',
        start: start.iso,
        end: event.DTEND?.iso || '',
        allDay: Boolean(start.allDay),
        location: event.LOCATION || '',
        description: trimText(event.DESCRIPTION || '', 700),
        status: event.STATUS || '',
        uid: event.UID || '',
        startMs: start.ms,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.startMs - b.startMs)
    .map(({ startMs, ...rest }) => rest);
}

function xmlTag(block, tag) {
  const match = String(block).match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'));
  if (!match) return '';
  return decodeEntities(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim());
}

function xmlAttr(block, tag, attr) {
  const match = String(block).match(new RegExp(`<${tag}[^>]*\\s${attr}=["']([^"']+)["']`, 'i'));
  return match ? decodeEntities(match[1]) : '';
}

export function parseFeedXml(xml) {
  const text = String(xml || '');
  const isAtom = /<feed[\s>]/i.test(text);
  let blocks = [...text.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map((m) => m[0]);
  if (!blocks.length) blocks = [...text.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)].map((m) => m[0]);
  return blocks.map((block) => {
    const link = isAtom
      ? (xmlAttr(block, 'link', 'href') || xmlTag(block, 'link'))
      : (xmlTag(block, 'link') || xmlAttr(block, 'link', 'href'));
    return {
      title: stripHtml(xmlTag(block, 'title')) || '(untitled)',
      link: decodeEntities(link).trim(),
      date: (xmlTag(block, 'pubDate') || xmlTag(block, 'published') || xmlTag(block, 'updated') || '').trim(),
      summary: trimText(stripHtml(xmlTag(block, 'description') || xmlTag(block, 'summary') || xmlTag(block, 'content')), 600),
    };
  }).filter((item) => item.title || item.link);
}

/* ---------------------------------- Gmail --------------------------------- */

function gmailUrl(pathname, params = {}) {
  const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me${pathname}`);
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) if (item !== undefined && item !== '') url.searchParams.append(key, String(item));
    } else if (value !== undefined && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

async function gmailJson(ctx, pathname, params = {}) {
  const token = await ctx.accessToken();
  return requestJson(gmailUrl(pathname, params).toString(), {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  }, 'Gmail');
}

function gmailHeader(headers, name) {
  const wanted = String(name).toLowerCase();
  const found = (Array.isArray(headers) ? headers : []).find((item) => String(item?.name || '').toLowerCase() === wanted);
  return found?.value || '';
}

function gmailSummary(message) {
  const headers = message?.payload?.headers || [];
  const internal = Number(message?.internalDate || 0);
  return {
    id: message?.id || '',
    threadId: message?.threadId || '',
    from: gmailHeader(headers, 'From'),
    to: gmailHeader(headers, 'To'),
    subject: gmailHeader(headers, 'Subject') || '(no subject)',
    date: internal ? new Date(internal).toISOString() : gmailHeader(headers, 'Date'),
    snippet: trimText(message?.snippet || '', 300),
  };
}

function gmailPartText(part, depth = 0) {
  if (!part || depth > 8) return { plain: '', html: '' };
  const type = String(part.mimeType || '');
  const data = part.body?.data;
  if (data && /^text\//i.test(type)) {
    let decoded = '';
    try {
      decoded = Buffer.from(data, 'base64url').toString('utf8');
    } catch {
      decoded = '';
    }
    return /text\/html/i.test(type) ? { plain: '', html: decoded } : { plain: decoded, html: '' };
  }
  let plain = '';
  let html = '';
  for (const child of part.parts || []) {
    const found = gmailPartText(child, depth + 1);
    if (found.plain && !plain) plain = found.plain;
    if (found.html && !html) html = found.html;
  }
  return { plain, html };
}

export function gmailPayloadText(payload) {
  const { plain, html } = gmailPartText(payload || {});
  const text = plain || stripHtml(html);
  return text.replace(/\r\n/g, '\n').trim();
}

async function gmailList(ctx, { query = '', limit = 10 } = {}) {
  const capped = Math.max(1, Math.min(25, Number(limit) || 10));
  const list = await gmailJson(ctx, '/messages', { q: query, maxResults: capped });
  const messages = [];
  for (const entry of list.messages || []) {
    if (!entry?.id) continue;
    const message = await gmailJson(ctx, `/messages/${encodeURIComponent(entry.id)}`, {
      format: 'metadata',
      metadataHeaders: ['From', 'To', 'Subject', 'Date'],
    });
    messages.push(gmailSummary(message));
  }
  return { count: messages.length, messages, query: query || '(all mail)' };
}

async function gmailRead(ctx, { id } = {}) {
  const wanted = String(id || '').trim();
  if (!wanted) throw new Error('`id` is required (get it from gmail_list_messages).');
  const message = await gmailJson(ctx, `/messages/${encodeURIComponent(wanted)}`, { format: 'full' });
  const text = gmailPayloadText(message.payload) || message.snippet || '';
  return {
    ...gmailSummary(message),
    labels: message.labelIds || [],
    text: trimText(text, 30000),
  };
}

/* -------------------------------- providers ------------------------------- */

function githubRepoPath(args) {
  const parts = String(args.repo || '').split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error('`repo` must look like "owner/name".');
  return `${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`;
}

function githubJson(ctx, pathname, query = {}, options = {}) {
  const base = String(ctx.config.apiBase || 'https://api.github.com').replace(/\/$/, '');
  secureCredentialBase(base, 'GitHub API base');
  const url = new URL(`${base}${pathname}`);
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  return requestJson(url.toString(), {
    ...options,
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'AutoHydra',
      authorization: `Bearer ${ctx.secret.token}`,
      ...(options.headers || {}),
    },
  }, 'GitHub');
}

async function linearGraphql(ctx, query, variables = {}) {
  const res = await request('https://api.linear.app/graphql', {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: String(ctx.secret.apiKey || '') },
    body: JSON.stringify({ query, variables }),
  });
  const text = await readCapped(res, 2 * 1024 * 1024);
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Linear returned a non-JSON response (${res.status}).`);
  }
  if (!res.ok || body?.errors?.length) {
    const detail = body?.errors?.map((error) => error.message).join('; ') || text.slice(0, 300);
    throw new Error(`Linear request failed (${res.status}). ${detail}`);
  }
  return body?.data || {};
}

function jiraJson(ctx, pathname, query = {}) {
  const base = String(ctx.config.baseUrl || '').replace(/\/$/, '');
  if (!/^https?:\/\//i.test(base)) throw new Error('Jira needs a site URL such as https://your-site.atlassian.net.');
  secureCredentialBase(base, 'Jira site URL');
  const url = new URL(`${base}${pathname}`);
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  const auth = Buffer.from(`${ctx.config.email}:${ctx.secret.apiToken}`, 'utf8').toString('base64');
  return requestJson(url.toString(), {
    headers: { accept: 'application/json', authorization: `Basic ${auth}` },
  }, 'Jira');
}

function boardhydraUrl(ctx, pathname, query = {}) {
  const base = String(ctx.config.baseUrl || 'https://boardhydra.com').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new Error('BoardHydra needs a base URL such as https://boardhydra.com.');
  secureCredentialBase(base, 'BoardHydra base URL');
  const url = new URL(`${base}/api/v1${pathname}`);
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  return url.toString();
}

function boardhydraJson(ctx, pathname, query = {}, options = {}) {
  return requestJson(boardhydraUrl(ctx, pathname, query), {
    ...options,
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${ctx.secret.apiKey}`,
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  }, 'BoardHydra');
}

async function boardhydraSnapshot(ctx, boardId) {
  const data = await boardhydraJson(ctx, `/boards/${encodeURIComponent(boardId)}`);
  const lists = Array.isArray(data.lists) ? data.lists : [];
  const labels = Array.isArray(data.labels) ? data.labels : [];
  const members = Array.isArray(data.members) ? data.members : [];
  const cards = Array.isArray(data.cards) ? data.cards : [];
  return { data, lists, labels, members, cards, maps: { lists: boardhydraIndex(lists), labels: boardhydraIndex(labels), members: boardhydraIndex(members) } };
}

// A list may be named or given by id; the id wins when given, the name is matched exactly then loosely.
function boardhydraListId(lists, value) {
  const wanted = String(value || '').trim();
  if (!wanted) throw new Error('Name the list to put the card in.');
  if (lists.some((list) => list.id === wanted)) return wanted;
  const lower = wanted.toLowerCase();
  const match = lists.find((list) => String(list.name || '').toLowerCase() === lower)
    || lists.find((list) => String(list.name || '').toLowerCase().includes(lower));
  if (!match) throw new Error(`No list named "${wanted}". Lists: ${lists.map((list) => list.name).join(', ') || 'none'}.`);
  return match.id;
}

// Uploads leave the machine, so a file that is or contains a credential is refused before
// it is posted. Names catch the files we ship and the ones every tool writes; the content
// patterns catch a secret pasted into a screenshot's log, a notes file or a config dump.
const UPLOAD_BLOCKED_NAMES = /^(\.env(\..+)?|secrets\.json|connections\.enc|vault\.key\.safe|credentials(\..+)?|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|pfx|p12|kdbx))$/i;
const UPLOAD_BLOCKED_DIRS = /([\\/]platform[\\/]data[\\/]|[\\/]AutoHydra[\\/]data[\\/]|[\\/]\.ssh[\\/]|[\\/]\.aws[\\/]|[\\/]\.config[\\/]gh[\\/])/i;
const UPLOAD_BLOCKED_CONTENT = [
  { label: 'a private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: 'a BoardHydra key', re: /\bbh_live_[A-Za-z0-9]{8,}/ },
  { label: 'an OpenAI-style key', re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { label: 'a GitHub token', re: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { label: 'a Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { label: 'an AWS access key', re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: 'a Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: 'a bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/ },
  { label: 'a secret assignment', re: /["']?(client_secret|api[_-]?key|access[_-]?token|password|passwd|secret)["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i },
];

function assertUploadable(file, buffer) {
  const base = path.basename(file);
  if (UPLOAD_BLOCKED_NAMES.test(base)) {
    throw new Error(`Refusing to upload ${base}: that is a credential file. Secrets stay on this machine; upload a redacted copy instead.`);
  }
  if (UPLOAD_BLOCKED_DIRS.test(file)) {
    throw new Error(`Refusing to upload ${base}: it lives in a data or credential folder. Copy what you need into the workspace first, then upload that.`);
  }
  const sample = buffer.subarray(0, 1024 * 1024).toString('latin1');
  const hit = UPLOAD_BLOCKED_CONTENT.find((rule) => rule.re.test(sample));
  if (hit) {
    throw new Error(`Refusing to upload ${base}: the contents contain ${hit.label}. Redact it and upload the redacted copy.`);
  }
}

// Labels and members are matched by id or name; unknown values are refused rather than guessed.
function boardhydraIds(items, values, what) {
  const wanted = (Array.isArray(values) ? values : []).map((value) => String(value || '').trim()).filter(Boolean);
  if (!wanted.length) return [];
  const lower = wanted.map((value) => value.toLowerCase());
  const ids = items.filter((item) => lower.includes(String(item.id || '').toLowerCase()) || lower.includes(String(item.name || item.email || '').toLowerCase())).map((item) => item.id);
  if (ids.length !== wanted.length) {
    const known = items.map((item) => item.name || item.email).filter(Boolean);
    throw new Error(`Unknown ${what} on this board: ${wanted.join(', ')}. Known: ${known.join(', ') || 'none'}.`);
  }
  return ids;
}

async function boardhydraText(ctx, pathname, query = {}) {
  const res = await request(boardhydraUrl(ctx, pathname, query), {
    redirect: 'error',
    headers: { accept: 'text/markdown, text/plain', authorization: `Bearer ${ctx.secret.apiKey}` },
  });
  const text = await readCapped(res, 200000);
  if (!res.ok) throw new Error(`BoardHydra failed (${res.status}). ${text.slice(0, 200)}`);
  return text;
}

// `GET /boards` answers a bare array; a board name can be given wherever an id is expected.
const boardhydraBoards = (data) => (Array.isArray(data) ? data : Array.isArray(data?.boards) ? data.boards : []);

async function boardhydraBoard(ctx, value) {
  const wanted = String(value || '').trim();
  if (!wanted) throw new Error('Name a board id or a board name.');
  if (/^[0-9a-f]{24}$/i.test(wanted)) return wanted;
  const boards = boardhydraBoards(await boardhydraJson(ctx, '/boards'));
  const lower = wanted.toLowerCase();
  const match = boards.find((board) => String(board.name || '').toLowerCase() === lower)
    || boards.find((board) => String(board.name || '').toLowerCase().includes(lower));
  if (!match) {
    const names = boards.map((board) => board.name).filter(Boolean).slice(0, 12);
    throw new Error(`No BoardHydra board matches "${wanted}". Boards on this key: ${names.join(', ') || 'none'}.`);
  }
  return match.id;
}

const boardhydraIndex = (items) => new Map((Array.isArray(items) ? items : []).filter((item) => item && item.id).map((item) => [item.id, item]));

function boardhydraCard(card, maps, { full = false } = {}) {
  const checkpoint = (card.checklists || []).flatMap((list) => (Array.isArray(list.checkItems) ? list.checkItems : []));
  const done = checkpoint.filter((item) => item.state === 'complete').length;
  const row = {
    id: card.id,
    name: card.name || '',
    list: maps.lists.get(card.idList)?.name || '',
    done: Boolean(card.dueComplete),
    due: card.due || '',
    labels: (card.idLabels || []).map((id) => maps.labels.get(id)?.name).filter(Boolean),
    pinned: Boolean(card.pinned),
    updated: card.dateLastActivity || '',
  };
  const members = (card.idMembers || []).map((id) => maps.members.get(id)?.name || maps.members.get(id)?.email).filter(Boolean);
  if (members.length) row.members = members;
  if (checkpoint.length) row.checklist = `${done}/${checkpoint.length}`;
  if (full) {
    row.board = card.idBoard || '';
    row.desc = trimText(String(card.desc || ''), 8000);
    if (Array.isArray(card.links) && card.links.length) row.links = card.links;
    if (Array.isArray(card.checklists) && card.checklists.length) {
      row.checklists = card.checklists.map((list) => ({
        name: list.name || '',
        items: (Array.isArray(list.checkItems) ? list.checkItems : []).map((item) => ({ name: item.name || '', done: item.state === 'complete' })),
      }));
    }
  } else {
    row.desc = trimText(String(card.desc || ''), 240);
  }
  return row;
}

function flattenAdf(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(flattenAdf).join('');
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  const inner = flattenAdf(node.content || []);
  return ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(node.type) ? `${inner}\n` : inner;
}

function notionHeaders(ctx) {
  return {
    authorization: `Bearer ${ctx.secret.token}`,
    'notion-version': '2022-06-28',
    'content-type': 'application/json',
  };
}

function notionJson(ctx, pathname, options = {}) {
  return requestJson(`https://api.notion.com/v1${pathname}`, { ...options, headers: { ...notionHeaders(ctx), ...(options.headers || {}) } }, 'Notion');
}

function notionRichText(items) {
  return (Array.isArray(items) ? items : []).map((item) => item?.plain_text || item?.text?.content || '').join('');
}

function notionBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : []).map((block) => {
    const type = block.type || '';
    const body = block[type] || {};
    const text = notionRichText(body.rich_text) || (body.title ? notionRichText(body.title) : '');
    if (type === 'child_page') return `page: ${body.title || ''}`;
    return text ? `${type}: ${text}` : '';
  }).filter(Boolean).join('\n');
}

function notionProperty(value) {
  if (!value || typeof value !== 'object') return '';
  const type = value.type;
  if (type === 'title') return notionRichText(value.title);
  if (type === 'rich_text') return notionRichText(value.rich_text);
  if (type === 'select') return value.select?.name || '';
  if (type === 'multi_select') return (value.multi_select || []).map((item) => item.name).join(', ');
  if (type === 'status') return value.status?.name || '';
  if (type === 'people') return (value.people || []).map((person) => person.name || person.id).join(', ');
  if (type === 'relation') return (value.relation || []).map((item) => item.id).join(', ');
  if (type === 'date') return value.date?.start || '';
  if (type === 'number') return value.number == null ? '' : String(value.number);
  if (type === 'checkbox') return value.checkbox ? 'true' : 'false';
  if (type === 'url') return value.url || '';
  if (type === 'email') return value.email || '';
  if (type === 'phone_number') return value.phone_number || '';
  if (type === 'formula') return value.formula?.string ?? value.formula?.number ?? '';
  return '';
}

export function notionRowText(page) {
  const props = page?.properties || {};
  const out = {};
  for (const [name, value] of Object.entries(props)) out[name] = notionProperty(value);
  return { id: page.id, url: page.url || '', properties: out };
}

/* ---------------------------------- OAuth --------------------------------- */

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function oauthProvider(type) {
  return type === 'gmail' || type === 'drive' ? 'google' : type === 'onedrive' ? 'microsoft' : '';
}

export function authorizeUrl(type, config, { state, challenge }) {
  if (oauthProvider(type) === 'google') {
    const scope = type === 'gmail'
      ? 'https://www.googleapis.com/auth/gmail.readonly'
      : 'https://www.googleapis.com/auth/drive.readonly';
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', config.clientId);
    url.searchParams.set('redirect_uri', OAUTH_REDIRECT);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scope);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('include_granted_scopes', 'true');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }
  const url = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', OAUTH_REDIRECT);
  url.searchParams.set('response_mode', 'query');
  url.searchParams.set('scope', 'offline_access Files.Read User.Read');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

async function exchangeCode(provider, config, secret, code, verifier) {
  const form = {
    client_id: config.clientId,
    code,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: OAUTH_REDIRECT,
  };
  if (secret.clientSecret) form.client_secret = secret.clientSecret;
  if (provider === 'microsoft') form.scope = 'offline_access Files.Read User.Read';
  const endpoint = provider === 'google'
    ? 'https://oauth2.googleapis.com/token'
    : 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
  const json = await requestJson(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  }, 'OAuth token exchange');
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || '',
    expiresAt: Date.now() + Number(json.expires_in || 3600) * 1000,
    scope: json.scope || '',
  };
}

/* ------------------------------- Postgres -------------------------------- */

async function pgClient(connectionString, ssl = false) {
  let pg;
  try {
    pg = (await import('pg')).default;
  } catch {
    throw new Error('The Postgres driver is not installed in this build (npm install pg under autohydra-vm/platform).');
  }
  if (!connectionString) throw new Error('Postgres needs a connection string.');
  const client = new pg.Client({
    connectionString,
    ssl: ssl ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 12000,
  });
  await client.connect();
  return client;
}

/**
 * One read-only statement against a connection string. Used by the Postgres
 * connector and by the Database skill station, so both share the same guard:
 * the statement must start with a reading verb and runs in a READ ONLY
 * transaction that is always rolled back.
 */
export async function queryPostgres(connectionString, { sql, limit = 50, ssl = false } = {}) {
  const text = String(sql || '').trim().replace(/;+\s*$/, '');
  if (!text) throw new Error('`sql` is required.');
  if (!/^(select|with|show|explain|table|values)\b/i.test(text)) {
    throw new Error('Only read-only queries are allowed (SELECT, WITH, SHOW, EXPLAIN, TABLE, VALUES).');
  }
  if (text.includes(';')) throw new Error('Send one statement at a time.');
  const client = await pgClient(connectionString, ssl);
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL statement_timeout = 15000');
    const result = await client.query({ text, rowMode: 'array' });
    await client.query('ROLLBACK');
    const cap = Math.max(1, Math.min(200, Number(limit) || 50));
    const rows = result.rows.slice(0, cap).map((row) => row.map((value) => {
      if (value === null) return null;
      if (value instanceof Date) return value.toISOString();
      if (Buffer.isBuffer(value)) return `[${value.length} bytes]`;
      if (typeof value === 'object') return JSON.stringify(value).slice(0, 800);
      return typeof value === 'string' ? value.slice(0, 800) : value;
    }));
    return {
      columns: result.fields.map((field) => field.name),
      rows,
      rowCount: typeof result.rowCount === 'number' ? result.rowCount : rows.length,
      truncated: result.rows.length > cap,
    };
  } finally {
    await client.end().catch(() => {});
  }
}

const pgQuery = (ctx, args) => queryPostgres(ctx.secret.connectionString, {
  ...args,
  ssl: ctx.config.ssl === 'require',
});

/* --------------------------------- Drive --------------------------------- */

function driveHeaders(token) {
  return { authorization: `Bearer ${token}`, accept: 'application/json' };
}

async function driveJson(ctx, pathname, query = {}) {
  const token = await ctx.accessToken();
  const url = new URL(`https://www.googleapis.com/drive/v3${pathname}`);
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  return requestJson(url.toString(), { headers: driveHeaders(token) }, 'Google Drive');
}

function graphJson(ctx, pathname, query = {}) {
  const url = new URL(`https://graph.microsoft.com/v1.0${pathname}`);
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  return ctx.accessToken().then((token) => requestJson(url.toString(), {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  }, 'OneDrive'));
}

/* -------------------------------- catalog -------------------------------- */

const DRIVERS = {
  github: {
    type: 'github',
    name: 'GitHub',
    group: 'Developer',
    description: 'Repositories, issues, pull requests and file contents. Read-only.',
    fields: [
      { key: 'token', label: 'Personal access token', secret: true, required: true, placeholder: 'github_pat_… or ghp_…', help: 'Fine-grained token with read-only Contents, Issues and Pull requests. Classic tokens need the repo scope.' },
      { key: 'apiBase', label: 'API base (optional)', placeholder: 'https://api.github.com', help: 'Change only for GitHub Enterprise.' },
    ],
    async test(ctx) {
      const me = await githubJson(ctx, '/user');
      return `Signed in as ${me.login}${me.name ? ` (${me.name})` : ''}.`;
    },
    tools(ctx) {
      return [
        {
          name: 'github_list_repos',
          description: 'List repositories you can see, most recently updated first.',
          parameters: {
            type: 'object',
            properties: {
              owner: { type: 'string', description: 'Optional user or organization. Omit for repositories you own or collaborate on.' },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
          },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const data = args.owner
              ? await githubJson(ctx, `/users/${encodeURIComponent(args.owner)}/repos`, { sort: 'updated', per_page: limit })
              : await githubJson(ctx, '/user/repos', { sort: 'updated', per_page: limit, affiliation: 'owner,collaborator,organization_member' });
            return {
              count: data.length,
              repos: data.map((repo) => ({
                full_name: repo.full_name,
                description: repo.description || '',
                private: repo.private,
                language: repo.language || '',
                updated_at: repo.updated_at,
                url: repo.html_url,
              })),
            };
          },
        },
        {
          name: 'github_list_issues',
          description: 'List issues in a repository (newest first). Pull requests are included and marked.',
          parameters: {
            type: 'object',
            properties: {
              repo: { type: 'string', description: 'owner/name' },
              state: { type: 'string', enum: ['open', 'closed', 'all'] },
              labels: { type: 'string', description: 'Comma-separated labels.' },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
            required: ['repo'],
          },
          async run(args) {
            const repo = githubRepoPath(args);
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const data = await githubJson(ctx, `/repos/${repo}/issues`, {
              state: args.state || 'open',
              labels: args.labels || '',
              per_page: limit,
            });
            return {
              repo: args.repo,
              count: data.length,
              issues: data.map((issue) => ({
                number: issue.number,
                title: issue.title,
                state: issue.state,
                pull_request: Boolean(issue.pull_request),
                author: issue.user?.login || '',
                labels: (issue.labels || []).map((label) => label.name),
                updated_at: issue.updated_at,
                url: issue.html_url,
              })),
            };
          },
        },
        {
          name: 'github_get_issue',
          description: 'Read one issue or pull request with its most recent comments.',
          parameters: {
            type: 'object',
            properties: {
              repo: { type: 'string', description: 'owner/name' },
              number: { type: 'integer' },
            },
            required: ['repo', 'number'],
          },
          async run(args) {
            const repo = githubRepoPath(args);
            const issue = await githubJson(ctx, `/repos/${repo}/issues/${Number(args.number)}`);
            let comments = [];
            try {
              const rows = await githubJson(ctx, `/repos/${repo}/issues/${Number(args.number)}/comments`, { per_page: 10 });
              comments = rows.map((row) => ({ author: row.user?.login || '', at: row.created_at, body: trimText(row.body || '', 1200) }));
            } catch {
              /* comments are optional */
            }
            return {
              number: issue.number,
              title: issue.title,
              state: issue.state,
              author: issue.user?.login || '',
              body: trimText(issue.body || '', 8000),
              labels: (issue.labels || []).map((label) => label.name),
              url: issue.html_url,
              comments,
            };
          },
        },
        {
          name: 'github_list_pull_requests',
          description: 'List pull requests in a repository.',
          parameters: {
            type: 'object',
            properties: {
              repo: { type: 'string', description: 'owner/name' },
              state: { type: 'string', enum: ['open', 'closed', 'all'] },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
            required: ['repo'],
          },
          async run(args) {
            const repo = githubRepoPath(args);
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const data = await githubJson(ctx, `/repos/${repo}/pulls`, { state: args.state || 'open', per_page: limit });
            return {
              repo: args.repo,
              count: data.length,
              pull_requests: data.map((pr) => ({
                number: pr.number,
                title: pr.title,
                state: pr.state,
                draft: pr.draft,
                author: pr.user?.login || '',
                updated_at: pr.updated_at,
                url: pr.html_url,
              })),
            };
          },
        },
        {
          name: 'github_read_file',
          description: 'Read a UTF-8 text file from a repository.',
          parameters: {
            type: 'object',
            properties: {
              repo: { type: 'string', description: 'owner/name' },
              path: { type: 'string', description: 'Path inside the repository, e.g. README.md' },
              ref: { type: 'string', description: 'Optional branch, tag or commit SHA.' },
            },
            required: ['repo', 'path'],
          },
          async run(args) {
            const repo = githubRepoPath(args);
            const clean = String(args.path || '').replace(/^\/+/, '');
            if (!clean) throw new Error('`path` is required.');
            const data = await githubJson(ctx, `/repos/${repo}/contents/${clean.split('/').map(encodeURIComponent).join('/')}`, { ref: args.ref || '' });
            if (Array.isArray(data)) return { directory: true, entries: data.map((item) => ({ name: item.name, type: item.type, size: item.size })) };
            if (data.size > 200000) throw new Error('That file is larger than 200 KB.');
            return {
              path: data.path,
              sha: data.sha,
              size: data.size,
              text: trimText(Buffer.from(data.content || '', 'base64').toString('utf8'), 100000),
            };
          },
        },
      ];
    },
  },

  linear: {
    type: 'linear',
    name: 'Linear',
    group: 'Work',
    description: 'Issues, projects and teams from your Linear workspace. Read-only.',
    fields: [
      { key: 'apiKey', label: 'Personal API key', secret: true, required: true, placeholder: 'lin_api_…', help: 'Linear → Settings → API → Personal API keys.' },
    ],
    async test(ctx) {
      const data = await linearGraphql(ctx, 'query { viewer { name email } }');
      return `Signed in as ${data.viewer?.name || data.viewer?.email || 'a Linear user'}.`;
    },
    tools(ctx) {
      const issueFields = 'identifier title description priority updatedAt url state { name } assignee { name } team { key name }';
      return [
        {
          name: 'linear_list_issues',
          description: 'List recent Linear issues, optionally filtered to one team key.',
          parameters: {
            type: 'object',
            properties: {
              team: { type: 'string', description: 'Team key, e.g. ENG.' },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
          },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const filter = args.team ? `filter: { team: { key: { eq: ${JSON.stringify(String(args.team))} } } }` : '';
            const data = await linearGraphql(ctx, `query { issues(first: ${limit}, orderBy: updatedAt, ${filter}) { nodes { ${issueFields} } } }`);
            return {
              count: data.issues.nodes.length,
              issues: data.issues.nodes.map((issue) => ({
                id: issue.identifier,
                title: issue.title,
                state: issue.state?.name || '',
                team: issue.team?.key || '',
                assignee: issue.assignee?.name || '',
                priority: issue.priority,
                updated_at: issue.updatedAt,
                url: issue.url,
                description: trimText(issue.description || '', 500),
              })),
            };
          },
        },
        {
          name: 'linear_search_issues',
          description: 'Search Linear issues by text in the title or description.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 30 },
            },
            required: ['query'],
          },
          async run(args) {
            const limit = Math.max(1, Math.min(30, Number(args.limit) || 15));
            const q = JSON.stringify(String(args.query || ''));
            const data = await linearGraphql(ctx, `query { issues(first: ${limit}, filter: { or: [ { title: { containsIgnoreCase: ${q} } }, { description: { containsIgnoreCase: ${q} } } ] }) { nodes { ${issueFields} } } }`);
            return {
              count: data.issues.nodes.length,
              issues: data.issues.nodes.map((issue) => ({
                id: issue.identifier,
                title: issue.title,
                state: issue.state?.name || '',
                team: issue.team?.key || '',
                assignee: issue.assignee?.name || '',
                updated_at: issue.updatedAt,
                url: issue.url,
              })),
            };
          },
        },
        {
          name: 'linear_get_issue',
          description: 'Read one Linear issue by its identifier (e.g. ENG-42) or UUID.',
          parameters: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
          async run(args) {
            const data = await linearGraphql(ctx, `query($id: String!) { issue(id: $id) { identifier title description priority updatedAt url state { name } assignee { name } team { key name } comments { nodes { body user { name } createdAt } } } }`, { id: String(args.id || '') });
            const issue = data.issue;
            if (!issue) throw new Error('Linear returned no issue for that id.');
            return {
              id: issue.identifier,
              title: issue.title,
              state: issue.state?.name || '',
              team: issue.team?.key || '',
              assignee: issue.assignee?.name || '',
              priority: issue.priority,
              url: issue.url,
              description: trimText(issue.description || '', 10000),
              comments: (issue.comments?.nodes || []).slice(0, 10).map((comment) => ({
                author: comment.user?.name || '',
                at: comment.createdAt,
                body: trimText(comment.body || '', 1500),
              })),
            };
          },
        },
        {
          name: 'linear_list_projects',
          description: 'List Linear projects.',
          parameters: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } } },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const data = await linearGraphql(ctx, `query { projects(first: ${limit}) { nodes { id name state startDate targetDate url progress } } }`);
            return { count: data.projects.nodes.length, projects: data.projects.nodes };
          },
        },
      ];
    },
  },

  jira: {
    type: 'jira',
    name: 'Jira + Confluence',
    group: 'Work',
    description: 'Search Jira issues, read issues, and search Confluence pages. Read-only.',
    fields: [
      { key: 'baseUrl', label: 'Site URL', required: true, placeholder: 'https://your-site.atlassian.net' },
      { key: 'email', label: 'Account email', required: true, placeholder: 'you@company.com' },
      { key: 'apiToken', label: 'API token', secret: true, required: true, placeholder: 'ATATT…', help: 'Create one at id.atlassian.com → Security → API tokens.' },
    ],
    async test(ctx) {
      const me = await jiraJson(ctx, '/rest/api/2/myself');
      return `Signed in as ${me.displayName || me.emailAddress || 'an Atlassian user'}.`;
    },
    tools(ctx) {
      return [
        {
          name: 'jira_search',
          description: 'Search Jira issues with JQL, e.g. "project = ABC AND status != Done ORDER BY updated DESC".',
          parameters: {
            type: 'object',
            properties: {
              jql: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
            required: ['jql'],
          },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const query = { jql: args.jql, maxResults: limit, fields: 'summary,status,assignee,priority,updated,labels' };
            let data;
            try {
              // Atlassian's newer search endpoint; older Cloud sites and Server
              // still use the classic /search path.
              data = await jiraJson(ctx, '/rest/api/3/search/jql', query);
            } catch (error) {
              if (!/\b(404|410)\b/.test(String(error.message))) throw error;
              data = await jiraJson(ctx, '/rest/api/2/search', query);
            }
            return {
              count: data.issues?.length || 0,
              total: data.total,
              issues: (data.issues || []).map((issue) => ({
                key: issue.key,
                summary: issue.fields?.summary || '',
                status: issue.fields?.status?.name || '',
                assignee: issue.fields?.assignee?.displayName || '',
                priority: issue.fields?.priority?.name || '',
                labels: issue.fields?.labels || [],
                updated: issue.fields?.updated || '',
              })),
            };
          },
        },
        {
          name: 'jira_get_issue',
          description: 'Read one Jira issue with description and recent comments.',
          parameters: {
            type: 'object',
            properties: { key: { type: 'string', description: 'Issue key, e.g. ABC-123' } },
            required: ['key'],
          },
          async run(args) {
            const data = await jiraJson(ctx, `/rest/api/2/issue/${encodeURIComponent(args.key)}`);
            const fields = data.fields || {};
            const description = typeof fields.description === 'string' ? fields.description : flattenAdf(fields.description);
            let comments = [];
            try {
              const commentData = await jiraJson(ctx, `/rest/api/2/issue/${encodeURIComponent(args.key)}/comment`, { maxResults: 10 });
              comments = (commentData.comments || []).map((comment) => ({
                author: comment.author?.displayName || '',
                at: comment.created,
                body: trimText(typeof comment.body === 'string' ? comment.body : flattenAdf(comment.body), 1200),
              }));
            } catch {
              /* optional */
            }
            return {
              key: data.key,
              summary: fields.summary || '',
              status: fields.status?.name || '',
              assignee: fields.assignee?.displayName || '',
              reporter: fields.reporter?.displayName || '',
              priority: fields.priority?.name || '',
              labels: fields.labels || [],
              description: trimText(stripHtml(description), 15000),
              comments,
            };
          },
        },
        {
          name: 'jira_list_projects',
          description: 'List Jira projects visible to this account.',
          parameters: { type: 'object', properties: {} },
          async run() {
            const data = await jiraJson(ctx, '/rest/api/2/project');
            return { count: data.length, projects: data.map((project) => ({ key: project.key, name: project.name, type: project.projectTypeKey || '' })) };
          },
        },
        {
          name: 'confluence_search',
          description: 'Search Confluence pages by text (CQL). Returns page ids, titles and links.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Plain text to look for.' },
              limit: { type: 'integer', minimum: 1, maximum: 30 },
            },
            required: ['query'],
          },
          async run(args) {
            const limit = Math.max(1, Math.min(30, Number(args.limit) || 10));
            const cql = `text ~ ${JSON.stringify(String(args.query || ''))}`;
            const data = await jiraJson(ctx, '/wiki/rest/api/content/search', { cql, limit, expand: 'space' });
            return {
              count: data.results?.length || 0,
              pages: (data.results || []).map((page) => ({
                id: page.id,
                title: page.title,
                space: page.space?.key || '',
                url: page._links?.webui ? `${String(ctx.config.baseUrl || '').replace(/\/$/, '')}/wiki${page._links.webui}` : '',
              })),
            };
          },
        },
        {
          name: 'confluence_get_page',
          description: 'Read one Confluence page as plain text.',
          parameters: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
          async run(args) {
            const data = await jiraJson(ctx, `/wiki/rest/api/content/${encodeURIComponent(args.id)}`, { expand: 'body.storage,space' });
            return {
              id: data.id,
              title: data.title,
              space: data.space?.key || '',
              text: trimText(stripHtml(data.body?.storage?.value || ''), 30000),
            };
          },
        },
      ];
    },
  },

  boardhydra: {
    type: 'boardhydra',
    name: 'BoardHydra',
    group: 'Work',
    description: 'Read boards, lists, cards, checklists and notes — and create, move, complete and annotate cards, which asks for approval first.',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'bh_live_…', help: 'BoardHydra → Account → Developer → New key. boards:read is enough: this connector never writes.' },
      { key: 'baseUrl', label: 'Base URL (optional)', placeholder: 'https://boardhydra.com', help: 'Change only for a self-hosted server, e.g. http://127.0.0.1:8080.' },
    ],
    async test(ctx) {
      const me = await boardhydraJson(ctx, '/me');
      const user = me.user || me;
      const boards = boardhydraBoards(await boardhydraJson(ctx, '/boards'));
      const who = user.name || user.email || 'a BoardHydra user';
      return `Signed in as ${who} — ${boards.length} board${boards.length === 1 ? '' : 's'} reachable.`;
    },
    tools(ctx) {
      const cardFilters = {
        board: { type: 'string', description: 'Board id or board name.' },
        query: { type: 'string', description: 'Text to look for in a card name or description.' },
        list: { type: 'string', description: 'Only cards in this list (name).' },
        member: { type: 'string', description: 'Only cards with this member (name or email).' },
        status: { type: 'string', enum: ['open', 'done', 'all'], description: 'Default open.' },
        due: { type: 'string', enum: ['overdue', 'today', 'week', 'none'], description: 'Due-date filter. none = cards without a due date.' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      };
      return [
        {
          name: 'boardhydra_whoami',
          description: 'Show the BoardHydra account this key belongs to and how many boards it can reach.',
          parameters: { type: 'object', properties: {} },
          async run() {
            const me = await boardhydraJson(ctx, '/me');
            const user = me.user || me;
            const boards = boardhydraBoards(await boardhydraJson(ctx, '/boards'));
            return {
              user: { id: user.id || '', name: user.name || '', email: user.email || '', username: user.username || '' },
              boards: boards.length,
            };
          },
        },
        {
          name: 'boardhydra_list_boards',
          description: 'List the boards this key can read, with their ids, descriptions, role and card counts.',
          parameters: {
            type: 'object',
            properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } },
          },
          async run(args) {
            const limit = Math.max(1, Math.min(100, Number(args.limit) || 25));
            const boards = boardhydraBoards(await boardhydraJson(ctx, '/boards'));
            return {
              count: boards.length,
              boards: boards.slice(0, limit).map((board) => ({
                id: board.id,
                name: board.name || '',
                desc: trimText(String(board.desc || ''), 300),
                role: board.role || '',
                team: board.teamName || '',
                cards: Number(board.cardCount) || 0,
                starred: Boolean(board.starred),
              })),
            };
          },
        },
        {
          name: 'boardhydra_get_board',
          description: 'Read one board: its lists, labels, members and every open card with list, due date, labels and checklist progress.',
          parameters: {
            type: 'object',
            properties: {
              board: { type: 'string', description: 'Board id or board name.' },
              cards: { type: 'boolean', description: 'Include the cards. Default true.' },
            },
            required: ['board'],
          },
          async run(args) {
            const id = await boardhydraBoard(ctx, args.board);
            const data = await boardhydraJson(ctx, `/boards/${encodeURIComponent(id)}`);
            const lists = Array.isArray(data.lists) ? data.lists : [];
            const labels = Array.isArray(data.labels) ? data.labels : [];
            const members = Array.isArray(data.members) ? data.members : [];
            const cards = Array.isArray(data.cards) ? data.cards : [];
            const maps = { lists: boardhydraIndex(lists), labels: boardhydraIndex(labels), members: boardhydraIndex(members) };
            const board = data.board || {};
            return {
              board: {
                id: board.id || id,
                name: board.name || '',
                desc: trimText(String(board.desc || ''), 1000),
                role: board.role || '',
                team: board.teamName || '',
              },
              lists: lists.map((list, index) => ({
                id: list.id,
                name: list.name || '',
                pos: Number(list.pos) || index + 1,
                cards: cards.filter((card) => card.idList === list.id).length,
              })),
              labels: labels.map((label) => ({ id: label.id, name: label.name || '', color: label.color || '' })),
              members: members.map((member) => ({ id: member.id || member.userId || '', name: member.name || member.email || '' })),
              totalCards: cards.length,
              ...(args.cards === false ? {} : { cards: cards.map((card) => boardhydraCard(card, maps)) }),
            };
          },
        },
        {
          name: 'boardhydra_find_cards',
          description: 'Find cards on a board by text, list, member, done state or due date. Answers compact rows.',
          parameters: { type: 'object', properties: cardFilters, required: ['board'] },
          async run(args) {
            const id = await boardhydraBoard(ctx, args.board);
            const data = await boardhydraJson(ctx, `/boards/${encodeURIComponent(id)}`);
            const lists = Array.isArray(data.lists) ? data.lists : [];
            const labels = Array.isArray(data.labels) ? data.labels : [];
            const members = Array.isArray(data.members) ? data.members : [];
            const maps = { lists: boardhydraIndex(lists), labels: boardhydraIndex(labels), members: boardhydraIndex(members) };
            const query = String(args.query || '').trim().toLowerCase();
            const wantedList = String(args.list || '').trim().toLowerCase();
            const wantedMember = String(args.member || '').trim().toLowerCase();
            const status = ['open', 'done', 'all'].includes(args.status) ? args.status : 'open';
            const today = new Date();
            const startOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
            const weekEnd = startOfDay + 7 * 86400000;
            const due = ['overdue', 'today', 'week', 'none'].includes(args.due) ? args.due : '';
            const matches = (Array.isArray(data.cards) ? data.cards : []).filter((card) => {
              if (status === 'open' && card.dueComplete) return false;
              if (status === 'done' && !card.dueComplete) return false;
              if (query && !`${card.name || ''}\n${card.desc || ''}`.toLowerCase().includes(query)) return false;
              if (wantedList && !String(maps.lists.get(card.idList)?.name || '').toLowerCase().includes(wantedList)) return false;
              if (wantedMember) {
                const names = (card.idMembers || []).map((memberId) => `${maps.members.get(memberId)?.name || ''} ${maps.members.get(memberId)?.email || ''}`.toLowerCase());
                if (!names.some((name) => name.includes(wantedMember))) return false;
              }
              const when = card.due ? Date.parse(card.due) : NaN;
              if (due === 'none' && !Number.isNaN(when)) return false;
              if (due === 'overdue' && !(when < startOfDay)) return false;
              if (due === 'today' && !(when >= startOfDay && when < startOfDay + 86400000)) return false;
              if (due === 'week' && !(when >= startOfDay && when < weekEnd)) return false;
              return true;
            });
            const limit = Math.max(1, Math.min(200, Number(args.limit) || 50));
            return {
              board: maps.lists.size ? String(data.board?.name || id) : id,
              count: matches.length,
              cards: matches.slice(0, limit).map((card) => boardhydraCard(card, maps)),
              truncated: matches.length > limit,
            };
          },
        },
        {
          name: 'boardhydra_get_card',
          description: 'Read one card in full: description, due date, checklist items, links and its notes.',
          parameters: {
            type: 'object',
            properties: { card: { type: 'string', description: 'Card id.' } },
            required: ['card'],
          },
          async run(args) {
            const id = String(args.card || '').trim();
            if (!id) throw new Error('Name a card id.');
            const card = await boardhydraJson(ctx, `/cards/${encodeURIComponent(id)}`);
            const payload = card.card || card;
            let notes = [];
            try {
              const raw = await boardhydraJson(ctx, `/cards/${encodeURIComponent(id)}/notes`);
              notes = (Array.isArray(raw) ? raw : Array.isArray(raw.notes) ? raw.notes : []).map((note) => ({
                at: note.date || note.createdAt || '',
                text: trimText(String(note.body || note.text || ''), 1200),
              }));
            } catch {
              /* notes are optional */
            }
            return {
              card: boardhydraCard(payload, { lists: new Map(), labels: new Map(), members: new Map() }, { full: true }),
              labelIds: payload.idLabels || [],
              memberIds: payload.idMembers || [],
              notes,
            };
          },
        },
        {
          name: 'boardhydra_board_guide',
          description: 'Read the board\'s own Markdown guide: what it is for, its lists and how work moves through it.',
          parameters: {
            type: 'object',
            properties: { board: { type: 'string', description: 'Board id or board name.' } },
            required: ['board'],
          },
          async run(args) {
            const id = await boardhydraBoard(ctx, args.board);
            const text = await boardhydraText(ctx, `/boards/${encodeURIComponent(id)}/guide.md`);
            return { board: id, guide: trimText(text, 30000) };
          },
        },
        {
          name: 'boardhydra_board_changes',
          description: 'List the cards and notes that changed on a board since a time, for catching up without re-reading it.',
          parameters: {
            type: 'object',
            properties: {
              board: { type: 'string', description: 'Board id or board name.' },
              since: { type: 'string', description: 'ISO time, e.g. 2026-12-01T00:00:00Z. Omit for the API default.' },
            },
            required: ['board'],
          },
          async run(args) {
            const id = await boardhydraBoard(ctx, args.board);
            const data = await boardhydraJson(ctx, `/boards/${encodeURIComponent(id)}/changes`, { since: args.since });
            return {
              board: id,
              since: data.since || String(args.since || ''),
              cards: (Array.isArray(data.cards) ? data.cards : []).slice(0, 100).map((card) => ({
                id: card.id,
                name: card.name || '',
                closed: Boolean(card.closed),
                updated: card.dateLastActivity || '',
              })),
              notes: (Array.isArray(data.notes) ? data.notes : []).slice(0, 50).map((note) => ({ at: note.date || '', card: note.idCard || '', text: trimText(String(note.body || ''), 400) })),
            };
          },
        },
        {
          name: 'boardhydra_create_card',
          description: 'Create a card in a list, with an optional description, due date, labels and checklists. Writes to the board, so it needs approval.',
          requiresApproval: true,
          parameters: {
            type: 'object',
            properties: {
              board: { type: 'string', description: 'Board id or board name.' },
              list: { type: 'string', description: 'List name or id to put it in.' },
              name: { type: 'string', description: 'Card title.' },
              desc: { type: 'string' },
              due: { type: 'string', description: 'Due date as YYYY-MM-DD.' },
              labels: { type: 'array', items: { type: 'string' }, description: 'Label names or ids.' },
              checklists: { type: 'array', description: 'Short form: [{name, items: ["First", {name: "Second", done: true}]}]' },
            },
            required: ['board', 'list', 'name'],
          },
          async run(args) {
            const boardId = await boardhydraBoard(ctx, args.board);
            const { lists, labels } = await boardhydraSnapshot(ctx, boardId);
            const listId = boardhydraListId(lists, args.list);
            const body = { idList: listId, name: String(args.name || '').trim() };
            if (!body.name) throw new Error('A card needs a title.');
            if (args.desc) body.desc = String(args.desc);
            if (args.due) body.due = String(args.due);
            const labelIds = boardhydraIds(labels, args.labels, 'labels');
            if (labelIds.length) body.idLabels = labelIds;
            if (Array.isArray(args.checklists) && args.checklists.length) body.checklists = args.checklists;
            const card = await boardhydraJson(ctx, `/boards/${encodeURIComponent(boardId)}/cards`, {}, { method: 'POST', body: JSON.stringify(body) });
            return {
              created: true,
              card: {
                id: card.id, name: card.name || body.name, list: args.list, listId,
                due: card.due || body.due || '', done: Boolean(card.dueComplete),
                labels: card.idLabels || labelIds, url: '',
              },
            };
          },
        },
        {
          name: 'boardhydra_update_card',
          description: 'Change a card: rename it, rewrite its description, move it to another list, set or clear its due date, mark it done, set labels or members, pin it or archive it. Writes to the board, so it needs approval.',
          requiresApproval: true,
          parameters: {
            type: 'object',
            properties: {
              card: { type: 'string', description: 'Card id.' },
              board: { type: 'string', description: 'Board id or name. Only needed when the card payload does not name its board.' },
              name: { type: 'string' },
              desc: { type: 'string' },
              list: { type: 'string', description: 'List name or id to move the card to.' },
              due: { type: 'string', description: 'YYYY-MM-DD, or "none" to clear it.' },
              done: { type: 'boolean', description: 'true marks the card complete, false reopens it.' },
              labels: { type: 'array', items: { type: 'string' }, description: 'Label names or ids; replaces the card\'s labels.' },
              members: { type: 'array', items: { type: 'string' }, description: 'Member names or emails; replaces the card\'s members.' },
              pinned: { type: 'boolean' },
              closed: { type: 'boolean', description: 'true archives the card, false restores it.' },
              checklists: { type: 'array', description: 'Short form: [{name, items: [...]}]; replaces the card\'s checklists.' },
            },
            required: ['card'],
          },
          async run(args) {
            const id = String(args.card || '').trim();
            if (!id) throw new Error('Name the card id.');
            const before = await boardhydraJson(ctx, `/cards/${encodeURIComponent(id)}`);
            const boardId = args.board ? await boardhydraBoard(ctx, args.board) : before.idBoard;
            if (!boardId) throw new Error('That card did not name its board; pass board as a name or id.');
            const snapshot = await boardhydraSnapshot(ctx, boardId);
            const body = {};
            if (args.name !== undefined) body.name = String(args.name);
            if (args.desc !== undefined) body.desc = String(args.desc);
            if (args.due !== undefined) body.due = /^(none|)$/i.test(String(args.due)) ? null : String(args.due);
            if (args.done !== undefined) body.dueComplete = Boolean(args.done);
            if (args.pinned !== undefined) body.pinned = Boolean(args.pinned);
            if (args.closed !== undefined) body.closed = Boolean(args.closed);
            if (args.list !== undefined) body.idList = boardhydraListId(snapshot.lists, args.list);
            if (args.labels !== undefined) body.idLabels = boardhydraIds(snapshot.labels, args.labels, 'labels');
            if (args.members !== undefined) body.idMembers = boardhydraIds(snapshot.members, args.members, 'members');
            if (args.checklists !== undefined) body.checklists = args.checklists;
            if (!Object.keys(body).length) {
              throw new Error('Nothing to change: pass name, desc, list, due, done, labels, members, pinned, closed or checklists.');
            }
            const card = await boardhydraJson(ctx, `/cards/${encodeURIComponent(id)}`, {}, { method: 'PATCH', body: JSON.stringify(body) });
            return {
              updated: Object.keys(body),
              card: {
                id: card.id || id,
                name: card.name || before.name || '',
                list: snapshot.maps.lists.get(card.idList)?.name || '',
                listId: card.idList || before.idList || '',
                due: card.due || '',
                done: Boolean(card.dueComplete),
                pinned: Boolean(card.pinned),
                closed: Boolean(card.closed),
              },
            };
          },
        },
        {
          name: 'boardhydra_complete_card',
          description: 'Mark a card complete, or reopen it. Writes to the board, so it needs approval.',
          requiresApproval: true,
          parameters: {
            type: 'object',
            properties: {
              card: { type: 'string', description: 'Card id.' },
              done: { type: 'boolean', description: 'Default true; false reopens the card.' },
            },
            required: ['card'],
          },
          async run(args) {
            const id = String(args.card || '').trim();
            if (!id) throw new Error('Name the card id.');
            const done = args.done === undefined ? true : Boolean(args.done);
            const card = await boardhydraJson(ctx, `/cards/${encodeURIComponent(id)}`, {}, { method: 'PATCH', body: JSON.stringify({ dueComplete: done }) });
            return { card: id, done: Boolean(card.dueComplete ?? done), name: card.name || '' };
          },
        },
        {
          name: 'boardhydra_add_note',
          description: 'Add a note to a card. Writes to the board, so it needs approval.',
          requiresApproval: true,
          parameters: {
            type: 'object',
            properties: {
              card: { type: 'string', description: 'Card id.' },
              body: { type: 'string', description: 'Note text, up to 10,000 characters.' },
            },
            required: ['card', 'body'],
          },
          async run(args) {
            const id = String(args.card || '').trim();
            const text = String(args.body || '').trim();
            if (!id) throw new Error('Name the card id.');
            if (!text) throw new Error('A note needs text.');
            if (text.length > 10000) throw new Error('A BoardHydra note is capped at 10,000 characters; shorten it.');
            const note = await boardhydraJson(ctx, `/cards/${encodeURIComponent(id)}/notes`, {}, { method: 'POST', body: JSON.stringify({ body: text }) });
            return { card: id, note: note.note || note };
          },
        },
        {
          name: 'boardhydra_create_list',
          description: 'Add a list to a board. Writes to the board, so it needs approval.',
          requiresApproval: true,
          parameters: {
            type: 'object',
            properties: {
              board: { type: 'string', description: 'Board id or board name.' },
              name: { type: 'string' },
            },
            required: ['board', 'name'],
          },
          async run(args) {
            const boardId = await boardhydraBoard(ctx, args.board);
            const name = String(args.name || '').trim();
            if (!name) throw new Error('A list needs a name.');
            const list = await boardhydraJson(ctx, `/boards/${encodeURIComponent(boardId)}/lists`, {}, { method: 'POST', body: JSON.stringify({ name }) });
            return { board: boardId, list: { id: list.id || '', name: list.name || name, pos: Number(list.pos) || null } };
          },
        },
        {
          name: 'boardhydra_create_label',
          description: 'Add a label to a board. Writes to the board, so it needs approval.',
          requiresApproval: true,
          parameters: {
            type: 'object',
            properties: {
              board: { type: 'string', description: 'Board id or board name.' },
              name: { type: 'string' },
              color: { type: 'string', description: 'Hex colour such as #29f0ff, or one of the board\'s palette names.' },
            },
            required: ['board', 'name'],
          },
          async run(args) {
            const boardId = await boardhydraBoard(ctx, args.board);
            const name = String(args.name || '').trim();
            if (!name) throw new Error('A label needs a name.');
            const body = { name };
            if (args.color) body.color = String(args.color);
            const label = await boardhydraJson(ctx, `/boards/${encodeURIComponent(boardId)}/labels`, {}, { method: 'POST', body: JSON.stringify(body) });
            return { board: boardId, label: { id: label.id || '', name: label.name || name, color: label.color || '' } };
          },
        },
        {
          name: 'boardhydra_upload_attachment',
          description: 'Upload a file or screenshot from the run\'s machine onto a card. Writes to the board, so it needs approval.',
          requiresApproval: true,
          parameters: {
            type: 'object',
            properties: {
              card: { type: 'string', description: 'Card id.' },
              path: { type: 'string', description: 'Absolute path to a readable file, up to 20 MB.' },
            },
            required: ['card', 'path'],
          },
          async run(args) {
            const id = String(args.card || '').trim();
            const file = String(args.path || '').trim();
            if (!id) throw new Error('Name the card id.');
            if (!file) throw new Error('Name the file to upload.');
            const resolved = path.resolve(file);
            let stat;
            try {
              stat = fs.statSync(resolved);
            } catch {
              throw new Error(`No file at ${resolved}.`);
            }
            if (!stat.isFile()) throw new Error(`${resolved} is not a file.`);
            if (stat.size > 20 * 1024 * 1024) throw new Error('BoardHydra uploads are capped here at 20 MB; shrink the file first.');
            const buffer = fs.readFileSync(resolved);
            assertUploadable(resolved, buffer);
            const form = new FormData();
            form.append('file', new Blob([buffer]), path.basename(resolved));
            const res = await request(boardhydraUrl(ctx, `/cards/${encodeURIComponent(id)}/attachments`), {
              method: 'POST',
              redirect: 'error',
              headers: { accept: 'application/json', authorization: `Bearer ${ctx.secret.apiKey}` },
              body: form,
            });
            const text = await readCapped(res, 200000);
            if (!res.ok) throw new Error(`BoardHydra failed (${res.status}). ${text.slice(0, 300)}`);
            let payload = null;
            try {
              payload = JSON.parse(text);
            } catch {
              /* the upload can answer with the attachment alone */
            }
            const attachment = payload?.attachment || payload || {};
            return { card: id, uploaded: path.basename(resolved), bytes: stat.size, attachment: { id: attachment.id || '', name: attachment.name || path.basename(resolved) } };
          },
        },
        {
          name: 'boardhydra_list_attachments',
          description: 'List the photos and files on a card, oldest first.',
          parameters: {
            type: 'object',
            properties: { card: { type: 'string', description: 'Card id.' } },
            required: ['card'],
          },
          async run(args) {
            const id = String(args.card || '').trim();
            if (!id) throw new Error('Name the card id.');
            const data = await boardhydraJson(ctx, `/cards/${encodeURIComponent(id)}/attachments`);
            const items = Array.isArray(data) ? data : Array.isArray(data.attachments) ? data.attachments : [];
            return {
              card: id,
              count: items.length,
              attachments: items.map((item) => ({ id: item.id || '', name: item.name || '', bytes: Number(item.size) || 0, type: item.type || item.mime || '' })),
            };
          },
        },
      ];
    },
  },

  notion: {
    type: 'notion',
    name: 'Notion',
    group: 'Work',
    description: 'Search pages and databases the integration was shared with. Read-only.',
    fields: [
      { key: 'token', label: 'Integration token', secret: true, required: true, placeholder: 'ntn_… or secret_…', help: 'Create an internal integration at notion.so/profile/integrations, then share the pages with it.' },
    ],
    async test(ctx) {
      const data = await notionJson(ctx, '/users/me');
      return `Connected as ${data.name || data.bot?.owner?.workspace_name || 'a Notion integration'}.`;
    },
    tools(ctx) {
      return [
        {
          name: 'notion_search',
          description: 'Search Notion pages and databases by title.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 30 },
            },
            required: ['query'],
          },
          async run(args) {
            const limit = Math.max(1, Math.min(30, Number(args.limit) || 10));
            const data = await notionJson(ctx, '/search', { method: 'POST', body: JSON.stringify({ query: String(args.query || ''), page_size: limit }) });
            return {
              count: data.results?.length || 0,
              results: (data.results || []).map((item) => ({
                id: item.id,
                type: item.object,
                title: notionRichText((item.properties?.title?.title) || item.title || []),
                url: item.url || '',
                last_edited: item.last_edited_time || '',
              })),
            };
          },
        },
        {
          name: 'notion_get_page',
          description: 'Read a Notion page: properties plus its first blocks as text.',
          parameters: {
            type: 'object',
            properties: { id: { type: 'string', description: 'Page id (with or without dashes).' } },
            required: ['id'],
          },
          async run(args) {
            const page = await notionJson(ctx, `/pages/${encodeURIComponent(args.id)}`);
            let text = '';
            try {
              const children = await notionJson(ctx, `/blocks/${encodeURIComponent(args.id)}/children`, { method: 'GET' });
              text = notionBlocks(children.results);
            } catch {
              /* page might be a database */
            }
            return {
              id: page.id,
              url: page.url,
              properties: notionRowText(page).properties,
              text: trimText(text, 20000),
            };
          },
        },
        {
          name: 'notion_query_database',
          description: 'Query a Notion database and return its rows as plain property values.',
          parameters: {
            type: 'object',
            properties: {
              databaseId: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
            required: ['databaseId'],
          },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const data = await notionJson(ctx, `/databases/${encodeURIComponent(args.databaseId)}/query`, {
              method: 'POST',
              body: JSON.stringify({ page_size: limit }),
            });
            return { count: data.results?.length || 0, rows: (data.results || []).map(notionRowText) };
          },
        },
      ];
    },
  },

  gmail: {
    type: 'gmail',
    name: 'Gmail',
    group: 'Communication',
    description: 'Search and read your inbox through the Gmail API. Bring your own Google OAuth client; read-only scope.',
    oauth: 'google',
    fields: [
      { key: 'clientId', label: 'OAuth client ID', required: true, placeholder: '…apps.googleusercontent.com', help: 'Google Cloud → APIs & Services → Credentials → Create OAuth client → Desktop app. Enable the Gmail API.' },
      { key: 'clientSecret', label: 'OAuth client secret', secret: true, required: true, placeholder: 'GOCSPX-…' },
    ],
    async test(ctx) {
      const profile = await gmailJson(ctx, '/profile');
      const total = Number(profile.messagesTotal || 0);
      return `Connected as ${profile.emailAddress || 'a Google account'}${total ? ` · ${total} messages` : ''}.`;
    },
    async profile(ctx) {
      const profile = await gmailJson(ctx, '/profile');
      return profile.emailAddress || '';
    },
    tools(ctx) {
      return [
        {
          name: 'gmail_list_messages',
          description: 'List recent Gmail messages (newest first). `query` uses Gmail search syntax, e.g. "from:alice has:attachment".',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 25 },
            },
          },
          async run(args) {
            return gmailList(ctx, { query: args.query, limit: args.limit });
          },
        },
        {
          name: 'gmail_read_message',
          description: 'Read one Gmail message as plain text. Use the id from gmail_list_messages.',
          parameters: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
          async run(args) {
            return gmailRead(ctx, args);
          },
        },
      ];
    },
  },

  gcal: {
    type: 'gcal',
    name: 'Google Calendar (ICS)',
    group: 'Communication',
    description: 'Read events from a calendar’s secret iCal address. Works with Google Calendar and any other ICS feed.',
    fields: [
      { key: 'icsUrl', label: 'Secret iCal address', secret: true, required: true, placeholder: 'https://calendar.google.com/calendar/ical/…/basic.ics', help: 'Google Calendar → Settings → your calendar → Secret address in iCal format. Treat it like a password.' },
    ],
    async test(ctx) {
      const res = await request(ctx.secret.icsUrl);
      if (!res.ok) throw new Error(`The calendar feed returned ${res.status}.`);
      const text = await readCapped(res, 2 * 1024 * 1024);
      if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('That URL did not return an iCalendar feed.');
      const events = parseIcsEvents(text, { from: Date.now() - 30 * 86400000, to: Date.now() + 30 * 86400000 });
      return `Calendar reachable · ${events.length} events in the next 30 days.`;
    },
    tools(ctx) {
      return [
        {
          name: 'gcal_list_events',
          description: 'List upcoming events from the calendar feed.',
          parameters: {
            type: 'object',
            properties: {
              days: { type: 'integer', minimum: 1, maximum: 366 },
              limit: { type: 'integer', minimum: 1, maximum: 100 },
            },
          },
          async run(args) {
            const days = Math.max(1, Math.min(366, Number(args.days) || 7));
            const limit = Math.max(1, Math.min(100, Number(args.limit) || 25));
            const res = await request(ctx.secret.icsUrl);
            if (!res.ok) throw new Error(`The calendar feed returned ${res.status}.`);
            const events = parseIcsEvents(await readCapped(res, 3 * 1024 * 1024), { from: Date.now() - 86400000, to: Date.now() + days * 86400000 });
            return { days, count: Math.min(events.length, limit), events: events.slice(0, limit) };
          },
        },
        {
          name: 'gcal_search_events',
          description: 'Search upcoming calendar events by text in the title, description or location.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              days: { type: 'integer', minimum: 1, maximum: 366 },
            },
            required: ['query'],
          },
          async run(args) {
            const days = Math.max(1, Math.min(366, Number(args.days) || 30));
            const needle = String(args.query || '').toLowerCase();
            const res = await request(ctx.secret.icsUrl);
            if (!res.ok) throw new Error(`The calendar feed returned ${res.status}.`);
            const events = parseIcsEvents(await readCapped(res, 3 * 1024 * 1024), { from: Date.now() - 86400000, to: Date.now() + days * 86400000 });
            const matches = events.filter((event) => `${event.summary} ${event.description} ${event.location}`.toLowerCase().includes(needle));
            return { query: args.query, count: matches.length, events: matches.slice(0, 30) };
          },
        },
      ];
    },
  },

  rss: {
    type: 'rss',
    name: 'RSS / Atom feed',
    group: 'Feeds',
    description: 'Read any public RSS or Atom feed. No account needed.',
    fields: [
      { key: 'url', label: 'Feed URL', required: true, placeholder: 'https://example.com/feed.xml' },
    ],
    async test(ctx) {
      const res = await request(ctx.config.url);
      if (!res.ok) throw new Error(`The feed returned ${res.status}.`);
      const items = parseFeedXml(await readCapped(res, 2 * 1024 * 1024));
      if (!items.length) throw new Error('That URL did not look like an RSS or Atom feed.');
      return `Feed reachable · ${items.length} items.`;
    },
    tools(ctx) {
      return [
        {
          name: 'rss_list_items',
          description: 'List the newest items from the feed.',
          parameters: {
            type: 'object',
            properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
          },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 10));
            const res = await request(ctx.config.url);
            if (!res.ok) throw new Error(`The feed returned ${res.status}.`);
            const items = parseFeedXml(await readCapped(res, 2 * 1024 * 1024));
            return { count: Math.min(items.length, limit), items: items.slice(0, limit) };
          },
        },
        {
          name: 'rss_search_items',
          description: 'Search feed items by text in the title or summary.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
            required: ['query'],
          },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 10));
            const needle = String(args.query || '').toLowerCase();
            const res = await request(ctx.config.url);
            if (!res.ok) throw new Error(`The feed returned ${res.status}.`);
            const items = parseFeedXml(await readCapped(res, 2 * 1024 * 1024))
              .filter((item) => `${item.title} ${item.summary}`.toLowerCase().includes(needle));
            return { query: args.query, count: Math.min(items.length, limit), items: items.slice(0, limit) };
          },
        },
      ];
    },
  },

  postgres: {
    type: 'postgres',
    name: 'Postgres',
    group: 'Data',
    description: 'Run read-only SQL against a Postgres database. Writes are blocked by a read-only transaction.',
    fields: [
      { key: 'connectionString', label: 'Connection string', type: 'textarea', secret: true, required: true, placeholder: 'postgresql://user:password@host:5432/database', help: 'Stored encrypted. Use a read-only database role when you can.' },
      { key: 'ssl', label: 'SSL', type: 'select', options: [{ value: 'disable', label: 'Disable' }, { value: 'require', label: 'Require (accept any certificate)' }], default: 'disable' },
    ],
    async test(ctx) {
      const result = await pgQuery(ctx, { sql: 'select version() as version', limit: 1 });
      return String(result.rows?.[0]?.[0] || 'Postgres reachable.').slice(0, 120);
    },
    tools(ctx) {
      return [
        {
          name: 'postgres_query',
          description: 'Run a read-only SQL query (SELECT/WITH/SHOW/EXPLAIN). Returns columns and rows.',
          parameters: {
            type: 'object',
            properties: {
              sql: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 200 },
            },
            required: ['sql'],
          },
          async run(args) {
            return pgQuery(ctx, args);
          },
        },
        {
          name: 'postgres_list_tables',
          description: 'List tables and views in a schema (default public).',
          parameters: {
            type: 'object',
            properties: { schema: { type: 'string' } },
          },
          async run(args) {
            const schema = String(args.schema || 'public').replace(/'/g, "''");
            const result = await pgQuery(ctx, {
              sql: `select table_schema, table_name, table_type from information_schema.tables where table_schema = '${schema}' order by table_name`,
              limit: 200,
            });
            return { schema, count: result.rowCount, tables: result.rows };
          },
        },
      ];
    },
  },

  drive: {
    type: 'drive',
    name: 'Google Drive',
    group: 'Cloud files (OAuth)',
    description: 'Search, list and read Drive files. Bring your own Google OAuth client; read-only scope.',
    oauth: 'google',
    fields: [
      { key: 'clientId', label: 'OAuth client ID', required: true, placeholder: '…apps.googleusercontent.com', help: 'Google Cloud → APIs & Services → Credentials → Create OAuth client → Desktop app. Enable the Google Drive API.' },
      { key: 'clientSecret', label: 'OAuth client secret', secret: true, required: true, placeholder: 'GOCSPX-…' },
    ],
    async test(ctx) {
      const data = await driveJson(ctx, '/about', { fields: 'user(emailAddress,displayName)' });
      return `Connected as ${data.user?.emailAddress || data.user?.displayName || 'a Google account'}.`;
    },
    async profile(ctx) {
      const data = await driveJson(ctx, '/about', { fields: 'user(emailAddress,displayName)' });
      return data.user?.emailAddress || data.user?.displayName || '';
    },
    tools(ctx) {
      return [
        {
          name: 'drive_search',
          description: 'Search Google Drive files by name. Returns ids, names and types.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
            required: ['query'],
          },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const escaped = String(args.query || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            const data = await driveJson(ctx, '/files', {
              q: `name contains '${escaped}' and trashed = false`,
              pageSize: limit,
              fields: 'files(id,name,mimeType,modifiedTime,size,webViewLink)',
              orderBy: 'modifiedTime desc',
            });
            return { count: data.files?.length || 0, files: data.files || [] };
          },
        },
        {
          name: 'drive_list_folder',
          description: 'List the direct children of a Drive folder (default: My Drive root).',
          parameters: {
            type: 'object',
            properties: {
              folderId: { type: 'string', description: 'Folder id; omit or use "root" for My Drive.' },
              limit: { type: 'integer', minimum: 1, maximum: 100 },
            },
          },
          async run(args) {
            const limit = Math.max(1, Math.min(100, Number(args.limit) || 50));
            const folder = String(args.folderId || 'root').replace(/'/g, "\\'");
            const data = await driveJson(ctx, '/files', {
              q: `'${folder}' in parents and trashed = false`,
              pageSize: limit,
              fields: 'files(id,name,mimeType,modifiedTime,size,webViewLink)',
              orderBy: 'folder,name',
            });
            return { folderId: args.folderId || 'root', count: data.files?.length || 0, files: data.files || [] };
          },
        },
        {
          name: 'drive_read_file',
          description: 'Read a Drive text file or export a Google Doc/Sheet/Slide as text.',
          parameters: {
            type: 'object',
            properties: { fileId: { type: 'string' } },
            required: ['fileId'],
          },
          async run(args) {
            const id = encodeURIComponent(args.fileId);
            const meta = await driveJson(ctx, `/files/${id}`, { fields: 'id,name,mimeType,size' });
            const token = await ctx.accessToken();
            const isGoogle = /^application\/vnd\.google-apps\./.test(meta.mimeType || '');
            const url = isGoogle
              ? `https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=${meta.mimeType.includes('spreadsheet') ? 'text/csv' : 'text/plain'}`
              : `https://www.googleapis.com/drive/v3/files/${id}?alt=media`;
            const res = await request(url, { redirect: 'error', headers: { authorization: `Bearer ${token}` } });
            if (!res.ok) throw new Error(`Drive could not download that file (${res.status}).`);
            const type = res.headers.get('content-type') || '';
            if (!isGoogle && !/^text\/|json|xml|csv|javascript/i.test(type)) {
              throw new Error(`That file is ${meta.mimeType || type}, not text.`);
            }
            const text = await readCapped(res, 300000);
            return { id: meta.id, name: meta.name, mimeType: meta.mimeType, text: trimText(text, 100000) };
          },
        },
      ];
    },
  },

  onedrive: {
    type: 'onedrive',
    name: 'OneDrive',
    group: 'Cloud files (OAuth)',
    description: 'Search, list and read OneDrive files. Bring your own Microsoft Entra app; Files.Read scope.',
    oauth: 'microsoft',
    fields: [
      { key: 'clientId', label: 'Application (client) ID', required: true, placeholder: '00000000-0000-0000-0000-000000000000', help: 'Entra admin center → App registrations → your app. Add a Mobile and desktop redirect URI: http://localhost:53682/callback. API permission Files.Read (delegated).' },
      { key: 'clientSecret', label: 'Client secret (optional)', secret: true, placeholder: 'Only if your app requires one' },
    ],
    async test(ctx) {
      const data = await graphJson(ctx, '/me/drive', { '$select': 'driveType,owner' });
      return `Connected to a ${data.driveType || 'OneDrive'} drive.`;
    },
    async profile(ctx) {
      const data = await graphJson(ctx, '/me', { '$select': 'displayName,userPrincipalName,mail' });
      return data.mail || data.userPrincipalName || data.displayName || '';
    },
    tools(ctx) {
      return [
        {
          name: 'onedrive_search',
          description: 'Search OneDrive files and folders by name.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              limit: { type: 'integer', minimum: 1, maximum: 50 },
            },
            required: ['query'],
          },
          async run(args) {
            const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
            const encoded = encodeURIComponent(String(args.query || '')).replace(/[()']/g, (char) => encodeURIComponent(char));
            const data = await graphJson(ctx, `/me/drive/root/search(q='${encoded}')`, { '$top': limit, '$select': 'id,name,size,lastModifiedDateTime,webUrl,folder,file' });
            return { count: data.value?.length || 0, items: data.value || [] };
          },
        },
        {
          name: 'onedrive_list_folder',
          description: 'List the direct children of a OneDrive folder (default: drive root).',
          parameters: {
            type: 'object',
            properties: {
              folderId: { type: 'string', description: 'Item id; omit or use "root" for the drive root.' },
              limit: { type: 'integer', minimum: 1, maximum: 100 },
            },
          },
          async run(args) {
            const limit = Math.max(1, Math.min(100, Number(args.limit) || 50));
            const folder = !args.folderId || args.folderId === 'root' ? '/me/drive/root' : `/me/drive/items/${encodeURIComponent(args.folderId)}`;
            const data = await graphJson(ctx, `${folder}/children`, { '$top': limit, '$select': 'id,name,size,lastModifiedDateTime,webUrl,folder,file' });
            return { folderId: args.folderId || 'root', count: data.value?.length || 0, items: data.value || [] };
          },
        },
        {
          name: 'onedrive_read_file',
          description: 'Download a OneDrive text file and return its contents.',
          parameters: {
            type: 'object',
            properties: { itemId: { type: 'string' } },
            required: ['itemId'],
          },
          async run(args) {
            const meta = await graphJson(ctx, `/me/drive/items/${encodeURIComponent(args.itemId)}`, { '$select': 'id,name,file,size,@microsoft.graph.downloadUrl' });
            if (!meta.file) throw new Error('That item is a folder or not a file.');
            if (Number(meta.size) > 300000) throw new Error('That file is larger than 300 KB.');
            const download = meta['@microsoft.graph.downloadUrl'];
            if (!download) throw new Error('OneDrive did not provide a download URL for that file.');
            const res = await request(download);
            if (!res.ok) throw new Error(`OneDrive download failed (${res.status}).`);
            const text = await readCapped(res, 300000);
            return { id: meta.id, name: meta.name, text: trimText(text, 100000) };
          },
        },
      ];
    },
  },

  custom: {
    type: 'custom',
    name: 'Custom API',
    group: 'Custom',
    description: 'Any HTTP API you can reach. Give its link and key; agents get a read tool and a write tool that asks for approval.',
    fields: [
      { key: 'apiBase', label: 'API link', required: true, placeholder: 'https://api.example.com/v1', help: 'The base address of the API, or one full endpoint. A path the agent adds stays on this address. Remote APIs need https://; http:// is for a service on this machine.' },
      { key: 'token', label: 'API token / key', secret: true, required: true, placeholder: 'your token or key', help: 'Encrypted on this computer. Sent only to this API, never shown to the model.' },
      {
        key: 'auth',
        label: 'Send the key as',
        type: 'select',
        required: true,
        default: 'bearer',
        options: [
          { value: 'bearer', label: 'Authorization: Bearer' },
          { value: 'header', label: 'A custom header' },
          { value: 'query', label: 'A query parameter' },
        ],
        help: 'Use what the API documents. Most APIs use a Bearer header.',
      },
      { key: 'authName', label: 'Header or parameter name (optional)', placeholder: 'X-API-Key or api_key', help: 'Only for a custom header or query parameter. Defaults: X-API-Key, api_key.' },
      { key: 'notes', label: 'What the API offers (optional)', type: 'textarea', placeholder: 'GET /v1/forecast?latitude=…&longitude=… returns the forecast.', help: 'Shown to the agent in the tool description, so it knows which paths to call. Never put the key here.' },
    ],
    normalizeConfig(config) {
      return normalizeCustomConfig(config);
    },
    async test(ctx) {
      const result = await customFetch(ctx, { method: 'GET' });
      if ([401, 403].includes(result.status)) throw new Error(customError(result, 'The API rejected the key', ctx.secret?.token));
      if (result.status === 429) throw new Error(customError(result, 'The API is rate limiting the test', ctx.secret?.token));
      if (result.status >= 500) throw new Error(customError(result, 'The API is not ready', ctx.secret?.token));
      if (result.status === 404) {
        return { status: 'unverified', message: 'API reached (404 at the link). Set the API link to a path this API serves.' };
      }
      if (result.status === 400) {
        return { status: 'unverified', message: 'API reached; it answered 400. Check the link and the parameters this API needs.' };
      }
      return result.ok ? `API answered ${result.status}.` : { status: 'unverified', message: `API reached; it answered ${result.status}.` };
    },
    tools(ctx) {
      const slug = customToolSlug(ctx.connection);
      const notes = String(ctx.config.notes || '').trim();
      const extra = notes ? ` Owner notes: ${trimText(notes, 500)}` : '';
      const keyHint = ' The connection adds the key; never put it in an argument.';
      const path = { type: 'string', description: 'Endpoint path. /v1/... calls that path from the API root; leave empty to call the API link itself.' };
      const query = { type: 'object', description: 'Query parameters as key/value pairs.' };
      return [
        {
          name: `custom_${slug}_read`,
          description: `GET data from the ${ctx.connection.name} API.${keyHint}${extra}`,
          parameters: { type: 'object', properties: { path, query } },
          async run(args) {
            const result = await customFetch(ctx, { method: 'GET', path: args.path, query: args.query });
            if (!result.ok) throw new Error(customError(result, ctx.connection.name, ctx.secret?.token));
            return customResult(result);
          },
        },
        {
          name: `custom_${slug}_write`,
          description: `Change data through the ${ctx.connection.name} API with POST, PUT, PATCH or DELETE. The owner approves each call.${keyHint}${extra}`,
          parameters: {
            type: 'object',
            properties: {
              method: { type: 'string', enum: ['POST', 'PUT', 'PATCH', 'DELETE'] },
              path,
              query,
              body: { type: 'object', description: 'JSON body for the request.' },
            },
            required: ['method'],
          },
          requiresApproval: true,
          async run(args) {
            const method = String(args.method || '').toUpperCase();
            if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
              throw new Error('`method` must be POST, PUT, PATCH or DELETE.');
            }
            const result = await customFetch(ctx, { method, path: args.path, query: args.query, body: args.body });
            if (!result.ok) throw new Error(customError(result, ctx.connection.name, ctx.secret?.token));
            return customResult(result);
          },
        },
      ];
    },
  },

  mcp: {
    type: 'mcp',
    name: 'MCP server',
    group: 'MCP',
    description: 'Attach any MCP server over stdio (official vendor servers, community servers). Tools are discovered automatically; calls ask for approval.',
    fields: [
      { key: 'command', label: 'Command', required: true, placeholder: 'npx' },
      { key: 'args', label: 'Arguments', placeholder: '-y @modelcontextprotocol/server-github', help: 'Space separated. Wrap values containing spaces in quotes.' },
      { key: 'env', label: 'Environment variables', type: 'textarea', secret: true, placeholder: 'GITHUB_PERSONAL_ACCESS_TOKEN=github_pat_…', help: 'One KEY=value per line. Tokens go here and are stored encrypted.' },
    ],
    async test(ctx) {
      const client = await ctx.mcpClient(true);
      const tools = await client.listTools();
      ctx.setToolSchemas(tools.map((tool) => ({ name: tool.name, description: tool.description || '', inputSchema: tool.inputSchema || { type: 'object', properties: {} } })));
      return `${tools.length} tool${tools.length === 1 ? '' : 's'} from ${client.serverInfo?.name || 'the MCP server'}.`;
    },
    tools() {
      return [];
    },
  },
};

/* -------------------------------- manager -------------------------------- */

export const CATALOG = Object.values(DRIVERS).map((driver) => ({
  type: driver.type,
  name: driver.name,
  group: driver.group,
  description: driver.description,
  oauth: driver.oauth || '',
  fields: driver.fields.map((field) => ({
    key: field.key,
    label: field.label,
    placeholder: field.placeholder || '',
    help: field.help || '',
    secret: Boolean(field.secret),
    required: Boolean(field.required),
    type: field.type || 'text',
    options: field.options || [],
    default: field.default || '',
  })),
}));

export function createConnectorManager({ store, vault, log = () => {} }) {
  const connections = () => {
    if (!Array.isArray(store.data.connections)) store.data.connections = [];
    return store.data.connections;
  };
  const save = () => store.save();
  const connectionById = (id) => connections().find((item) => item.id === id);
  const mcpClients = new Map();
  const pendingStates = new Map();
  const oauthServers = [];
  let oauthStarting = null;

  function ctxFor(connection) {
    return {
      connection,
      config: connection.config || {},
      secret: vault.get(connection.id),
      saveSecret(patch) {
        vault.set(connection.id, { ...vault.get(connection.id), ...patch });
      },
      accessToken: () => ensureAccessToken(connection),
      mcpClient: (force = false) => ensureMcpClient(connection, force),
      setToolSchemas(schemas) {
        connection.toolSchemas = schemas.map((tool) => ({
          name: tool.name,
          description: tool.description || '',
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        }));
        connection.toolNames = connection.toolSchemas.map((tool) => tool.name);
        save();
      },
    };
  }

  function publicConnection(connection) {
    const driver = DRIVERS[connection.type];
    const config = {};
    for (const field of driver?.fields || []) {
      if (field.secret) continue;
      if (connection.config?.[field.key] !== undefined && connection.config[field.key] !== '') config[field.key] = connection.config[field.key];
    }
    let tools = connection.toolNames || [];
    if (!tools.length && driver && connection.type !== 'mcp') {
      try {
        tools = driver.tools(ctxFor(connection)).map((tool) => tool.name);
      } catch {
        tools = [];
      }
    }
    return {
      id: connection.id,
      type: connection.type,
      name: connection.name,
      label: driver?.name || connection.type,
      status: connection.status || 'unverified',
      account: connection.account || '',
      oauth: driver?.oauth || '',
      config,
      tools,
      lastTest: connection.lastTest || null,
      lastError: connection.lastError || '',
      createdAt: connection.createdAt,
    };
  }

  function list() {
    return connections().map(publicConnection);
  }

  function add({ type, name, fields = {} }) {
    const driver = DRIVERS[type];
    if (!driver) throw Object.assign(new Error(`Unknown connector type: ${type}`), { status: 400 });
    const cleanName = String(name || '').trim() || driver.name;
    if (cleanName.length > 60) throw Object.assign(new Error('Connection name is limited to 60 characters.'), { status: 400 });

    const config = {};
    const secret = {};
    for (const field of driver.fields) {
      let value = fields[field.key];
      if (Array.isArray(value)) value = value.join('\n');
      value = String(value ?? '').trim();
      if (!value && field.default) value = field.default;
      if (field.required && !value) {
        throw Object.assign(new Error(`"${field.label}" is required.`), { status: 400 });
      }
      if (field.type === 'select' && value && !(field.options || []).some((option) => option.value === value)) {
        throw Object.assign(new Error(`"${field.label}" has an unexpected value.`), { status: 400 });
      }
      if (value) {
        if (field.secret) secret[field.key] = value;
        else config[field.key] = value;
      }
    }

    if (typeof driver.normalizeConfig === 'function') driver.normalizeConfig(config);

    const connection = {
      id: `conn_${crypto.randomBytes(6).toString('hex')}`,
      type,
      name: cleanName,
      config,
      status: driver.oauth ? 'needs_auth' : 'unverified',
      account: '',
      toolNames: [],
      createdAt: now(),
      lastTest: null,
      lastError: '',
    };
    connections().push(connection);
    vault.set(connection.id, secret);
    save();
    log(`connector added: ${type} "${cleanName}"`);
    return { connection: publicConnection(connection), needsOAuth: Boolean(driver.oauth) };
  }

  async function test(id) {
    const connection = connectionById(id);
    if (!connection) throw Object.assign(new Error('Connection not found.'), { status: 404 });
    const driver = DRIVERS[connection.type];
    if (!driver) throw Object.assign(new Error('This connection type is unknown.'), { status: 400 });
    const ctx = ctxFor(connection);
    connection.status = connection.status === 'needs_auth' ? 'needs_auth' : 'checking';
    save();
    try {
      const answer = await driver.test(ctx);
      const result = answer && typeof answer === 'object' ? answer : { message: answer };
      connection.status = result.status || 'connected';
      connection.lastError = '';
      connection.lastTest = { ok: true, at: now(), message: String(result.message || 'Connected.') };
      try {
        const profile = driver.profile ? await driver.profile(ctx) : '';
        if (profile) connection.account = profile;
      } catch {
        /* profile is cosmetic */
      }
      save();
      return { ok: true, message: connection.lastTest.message, tools: publicConnection(connection).tools };
    } catch (error) {
      connection.status = 'error';
      connection.lastError = String(error.message || error);
      connection.lastTest = { ok: false, at: now(), message: connection.lastError };
      save();
      throw Object.assign(new Error(connection.lastError), { status: 502 });
    }
  }

  function remove(id) {
    const connection = connectionById(id);
    if (!connection) throw Object.assign(new Error('Connection not found.'), { status: 404 });
    const client = mcpClients.get(id);
    if (client) {
      client.close();
      mcpClients.delete(id);
    }
    store.data.connections = connections().filter((item) => item.id !== id);
    vault.remove(id);
    save();
    log(`connector removed: ${connection.type} "${connection.name}"`);
  }

  /* ------------------------------- OAuth -------------------------------- */

  function finishOAuthPage(res, status, message) {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>AutoHydra</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0c11;color:#e8ebf2;font:14px/1.6 ui-sans-serif,system-ui,"Segoe UI",sans-serif}
.card{max-width:520px;padding:28px 32px;border:1px solid #232936;border-radius:14px;background:#11141c}
h1{margin:0 0 10px;font-size:18px}p{margin:0;color:#b9c1d1}</style></head>
<body><div class="card"><h1>AutoHydra connectors</h1><p>${String(message).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]))}</p></div></body></html>`);
  }

  function oauthHandler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== '/callback') {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not found');
        return;
      }
      const state = url.searchParams.get('state') || '';
      const pending = pendingStates.get(state);
      if (!pending) {
        finishOAuthPage(res, 400, 'This sign-in link is no longer valid. Start again from AutoHydra → Connectors.');
        return;
      }
      pendingStates.delete(state);
      if (url.searchParams.get('error')) {
        finishOAuthPage(res, 400, `Authorization was cancelled: ${url.searchParams.get('error_description') || url.searchParams.get('error')}.`);
        return;
      }
      const code = url.searchParams.get('code');
      if (!code) {
        finishOAuthPage(res, 400, 'The provider did not return an authorization code.');
        return;
      }
      const connection = connectionById(pending.connectionId);
      if (!connection) {
        finishOAuthPage(res, 404, 'That connection was deleted before sign-in finished.');
        return;
      }
      const driver = DRIVERS[connection.type];
      (async () => {
        try {
          const secret = vault.get(connection.id);
          const token = await exchangeCode(pending.provider, connection.config || {}, secret, code, pending.verifier);
          vault.set(connection.id, { ...secret, ...token });
          connection.status = 'connected';
          connection.lastError = '';
          connection.lastTest = { ok: true, at: now(), message: 'Authorized.' };
          try {
            const profile = driver.profile ? await driver.profile(ctxFor(connection)) : '';
            if (profile) connection.account = profile;
          } catch {
            /* cosmetic */
          }
          save();
          finishOAuthPage(res, 200, `Connected${connection.account ? ` as ${connection.account}` : ''}. You can close this tab and return to AutoHydra.`);
        } catch (error) {
          connection.status = 'error';
          connection.lastError = String(error.message || error);
          connection.lastTest = { ok: false, at: now(), message: connection.lastError };
          save();
          finishOAuthPage(res, 500, connection.lastError);
        }
      })();
    } catch (error) {
      finishOAuthPage(res, 500, String(error.message || error));
    }
  }

  function ensureOauthServers() {
    if (oauthServers.length) return Promise.resolve();
    if (oauthStarting) return oauthStarting;
    oauthStarting = new Promise((resolve, reject) => {
      const servers = [];
      let pending = 2;
      let failed = 0;
      const attempt = (host) => {
        const server = http.createServer(oauthHandler);
        server.once('error', (error) => {
          failed++;
          pending--;
          if (pending === 0) {
            oauthStarting = null;
            if (!servers.length) reject(new Error(`Could not open the OAuth callback port ${OAUTH_PORT}: ${error.message}`));
            else resolve();
          }
        });
        server.listen(OAUTH_PORT, host, () => {
          servers.push(server);
          oauthServers.push(server);
          pending--;
          if (pending === 0) {
            oauthStarting = null;
            resolve();
          }
        });
      };
      attempt('127.0.0.1');
      attempt('::1');
    });
    return oauthStarting;
  }

  async function oauthStart(id) {
    const connection = connectionById(id);
    if (!connection) throw Object.assign(new Error('Connection not found.'), { status: 404 });
    const driver = DRIVERS[connection.type];
    if (!driver?.oauth) throw Object.assign(new Error('This connection does not use OAuth.'), { status: 400 });
    const config = connection.config || {};
    if (!config.clientId) throw Object.assign(new Error('Add the OAuth client ID first.'), { status: 400 });
    if (driver.oauth === 'google' && !vault.get(id).clientSecret) {
      throw Object.assign(new Error(`${driver.name} needs the OAuth client secret as well.`), { status: 400 });
    }
    const verifier = base64url(crypto.randomBytes(32));
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64url(crypto.randomBytes(18));
    for (const [key, value] of pendingStates) {
      if (Date.now() - value.at > OAUTH_STATE_TTL) pendingStates.delete(key);
    }
    pendingStates.set(state, { connectionId: connection.id, verifier, provider: driver.oauth, at: Date.now() });
    await ensureOauthServers();
    const url = authorizeUrl(connection.type, config, { state, challenge });
    log(`oauth started for ${connection.type} "${connection.name}"`);
    return { url, redirectUri: OAUTH_REDIRECT, port: OAUTH_PORT };
  }

  async function ensureAccessToken(connection) {
    const secret = vault.get(connection.id);
    if (secret.accessToken && Number(secret.expiresAt || 0) > Date.now() + 90000) return secret.accessToken;
    if (!secret.refreshToken) {
      throw new Error('This connection is not authorized yet. Open Connectors and press Connect.');
    }
    const driver = DRIVERS[connection.type];
    const provider = driver.oauth;
    const form = {
      client_id: connection.config?.clientId || '',
      refresh_token: secret.refreshToken,
      grant_type: 'refresh_token',
    };
    if (secret.clientSecret) form.client_secret = secret.clientSecret;
    if (provider === 'microsoft') form.scope = 'offline_access Files.Read User.Read';
    const endpoint = provider === 'google'
      ? 'https://oauth2.googleapis.com/token'
      : 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
    try {
      const json = await requestJson(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
      }, `${driver.name} token refresh`);
      const next = {
        ...secret,
        accessToken: json.access_token,
        expiresAt: Date.now() + Number(json.expires_in || 3600) * 1000,
      };
      if (json.refresh_token) next.refreshToken = json.refresh_token;
      vault.set(connection.id, next);
      connection.status = 'connected';
      connection.lastError = '';
      save();
      return next.accessToken;
    } catch (error) {
      connection.status = 'error';
      connection.lastError = String(error.message || error);
      connection.lastTest = { ok: false, at: now(), message: connection.lastError };
      save();
      throw new Error(`${driver.name} needs to be reconnected: ${connection.lastError}`);
    }
  }

  /* -------------------------------- MCP --------------------------------- */

  function mcpConfigKey(connection) {
    const secret = vault.get(connection.id);
    return crypto.createHash('sha256').update(JSON.stringify({
      command: connection.config?.command || '',
      args: splitArgs(connection.config?.args || ''),
      env: parseEnv(secret.env || ''),
    })).digest('hex');
  }

  async function ensureMcpClient(connection, force = false) {
    const key = mcpConfigKey(connection);
    const existing = mcpClients.get(connection.id);
    if (existing && existing.key === key && !existing.client.closed) {
      if (force) existing.client.close();
      else return existing.client;
    } else if (existing) {
      existing.client.close();
      mcpClients.delete(connection.id);
    }
    const secret = vault.get(connection.id);
    const client = new McpClient({
      command: connection.config?.command || '',
      args: splitArgs(connection.config?.args || ''),
      env: parseEnv(secret.env || ''),
      label: connection.name,
    });
    mcpClients.set(connection.id, { key, client });
    await client.connect();
    return client;
  }

  async function runtimeTools() {
    const defs = [];
    const handlers = new Map();
    const used = new Set();
    const uniqueName = (base) => {
      let name = validToolName(base) || 'connector_tool';
      if (!used.has(name)) {
        used.add(name);
        return name;
      }
      for (let index = 2; index < 100; index++) {
        const candidate = validToolName(`${name.slice(0, 60)}_${index}`);
        if (!used.has(candidate)) {
          used.add(candidate);
          return candidate;
        }
      }
      return validToolName(`${name.slice(0, 55)}_${crypto.randomBytes(2).toString('hex')}`);
    };

    for (const connection of connections()) {
      const driver = DRIVERS[connection.type];
      if (!driver || connection.status === 'needs_auth') continue;
      if (connection.type === 'mcp') {
        const schemas = Array.isArray(connection.toolSchemas) ? connection.toolSchemas : [];
        for (const schema of schemas) {
          const name = uniqueName(`mcp_${safeName(connection.name)}_${schema.name}`);
          defs.push({
            type: 'function',
            function: {
              name,
              description: `${schema.description || schema.name} (MCP server: ${connection.name})`,
              parameters: schema.inputSchema && typeof schema.inputSchema === 'object' ? schema.inputSchema : { type: 'object', properties: {} },
            },
          });
          handlers.set(name, {
            requiresApproval: true,
            connection,
            run: async (args) => {
              let client;
              try {
                client = await ensureMcpClient(connection);
              } catch (error) {
                throw new Error(`MCP server "${connection.name}" is not reachable: ${error.message}`);
              }
              try {
                return await client.callTool(schema.name, args || {});
              } catch (error) {
                const entry = mcpClients.get(connection.id);
                if (entry) {
                  entry.client.close();
                  mcpClients.delete(connection.id);
                }
                client = await ensureMcpClient(connection, true);
                return client.callTool(schema.name, args || {});
              }
            },
          });
        }
        continue;
      }
      let tools = [];
      try {
        tools = driver.tools(ctxFor(connection));
      } catch (error) {
        log(`connector ${connection.type} could not offer tools: ${error.message}`);
        continue;
      }
      for (const tool of tools) {
        const name = uniqueName(tool.name);
        defs.push({
          type: 'function',
          function: {
            name,
            description: `${tool.description} (connection: ${connection.name})`,
            parameters: tool.parameters || { type: 'object', properties: {} },
          },
        });
        handlers.set(name, {
          requiresApproval: Boolean(tool.requiresApproval),
          connection,
          run: async (args) => tool.run(args || {}),
        });
      }
    }
    return { defs, handlers };
  }

  async function refreshMcp(id) {
    const connection = connectionById(id);
    if (!connection || connection.type !== 'mcp') return;
    const client = await ensureMcpClient(connection, true);
    const tools = await client.listTools();
    connection.toolSchemas = tools.map((tool) => ({
      name: tool.name,
      description: tool.description || '',
      inputSchema: tool.inputSchema || { type: 'object', properties: {} },
    }));
    connection.toolNames = connection.toolSchemas.map((tool) => tool.name);
    save();
  }

  function close() {
    for (const [, entry] of mcpClients) entry.client.close();
    mcpClients.clear();
    for (const server of oauthServers.splice(0)) {
      try {
        server.close();
      } catch {
        /* ignore */
      }
    }
  }

  return {
    catalog: CATALOG,
    list,
    add,
    test,
    remove,
    oauthStart,
    refreshMcp,
    runtimeTools,
    secretValues: () => vault.secretValues(),
    close,
  };
}
