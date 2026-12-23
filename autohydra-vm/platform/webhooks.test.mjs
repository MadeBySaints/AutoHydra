import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  WEBHOOK_EVENTS,
  WEBHOOK_DEFAULT_EVENTS,
  WEBHOOK_FORMATS,
  WEBHOOK_DELIVERY_LOG_LIMIT,
  validWebhookRecord,
  validWebhookUrl,
  maskWebhookUrl,
  webhookHost,
  generateWebhookSecret,
  signWebhookBody,
  formatWebhookBody,
  deliverWebhook,
  deliveryLogRow,
} from './webhooks.mjs';

const envelope = {
  event: 'run.completed',
  at: '2026-12-21T12:00:00.000Z',
  office: { id: 'office_a', name: 'Office A' },
  studio: { id: 'ws_a', name: 'Studio A' },
  department: { id: 'dept_a', name: 'Dept A' },
  crew: { id: 'crew_a', name: 'Crew A' },
  agent: { id: 'agent_a', name: 'Ada' },
  task: { id: 'task_a', name: 'Nightly report' },
  run: { id: 'run_a', status: 'completed', url: 'http://127.0.0.1:8791/' },
  summary: 'Nightly report finished.',
};

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

const readBody = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

test('webhook record validation: defaults, unique events and clear 400s', () => {
  const base = validWebhookRecord({});
  assert.deepEqual(base, {
    name: 'Webhook', format: 'autohydra', events: WEBHOOK_DEFAULT_EVENTS, enabled: true,
  });
  assert.equal(Object.hasOwn(base, 'url'), false);
  assert.equal(Object.hasOwn(base, 'secret'), false);

  const picked = validWebhookRecord({ name: '  Nightly  ', format: 'slack', events: ['run.completed', 'run.completed'], enabled: false });
  assert.deepEqual(picked, { name: 'Nightly', format: 'slack', events: ['run.completed'], enabled: false });

  assert.throws(() => validWebhookRecord({ events: ['run.completed', 'nope'] }), (e) => e.status === 400 && /unknown event/.test(e.message));
  assert.throws(() => validWebhookRecord({ name: 'x'.repeat(81) }), (e) => e.status === 400 && /80/.test(e.message));
  assert.throws(() => validWebhookRecord({ name: '   ' }), (e) => e.status === 400);
  assert.throws(() => validWebhookRecord({ format: 'xml' }), (e) => e.status === 400);
  assert.throws(() => validWebhookRecord({ events: [] }), (e) => e.status === 400);
  assert.throws(() => validWebhookRecord({ enabled: 'yes' }), (e) => e.status === 400);
  assert.equal(WEBHOOK_EVENTS.length, 9);
  assert.deepEqual(WEBHOOK_FORMATS, ['autohydra', 'slack', 'discord', 'generic']);
});

test('webhook URL validation, masking and host', () => {
  assert.equal(validWebhookUrl('https://example.com/hook/abcdef'), 'https://example.com/hook/abcdef');
  assert.throws(() => validWebhookUrl('http://example.com/hook'), (e) => e.status === 400 && /https/.test(e.message));
  assert.throws(() => validWebhookUrl('http://127.0.0.1:9000/hook'), (e) => e.status === 400 && /allow local/.test(e.message));
  assert.equal(validWebhookUrl('http://127.0.0.1:9000/hook', { allowLocal: true }), 'http://127.0.0.1:9000/hook');
  assert.equal(validWebhookUrl('http://localhost:9000/hook', { allowLocal: true }), 'http://localhost:9000/hook');
  assert.throws(() => validWebhookUrl('https://user:pass@example.com/hook'), (e) => e.status === 400 && /username or password/.test(e.message));
  assert.throws(() => validWebhookUrl('ftp://example.com/hook'), (e) => e.status === 400);
  assert.throws(() => validWebhookUrl('https://example.com/hook#frag'), (e) => e.status === 400 && /fragment/.test(e.message));
  assert.throws(() => validWebhookUrl('not a url'), (e) => e.status === 400);

  const full = 'https://discord.com/api/webhooks/123456789/super-secret-token-abcd?wait=true';
  const masked = maskWebhookUrl(full);
  assert.equal(masked, 'discord.com/…/abcd');
  assert.equal(masked.includes('secret'), false);
  assert.equal(webhookHost(full), 'discord.com');
  assert.equal(maskWebhookUrl('nope'), '');
  assert.equal(webhookHost('nope'), '');
});

test('secret generation and signature', () => {
  const secret = generateWebhookSecret();
  assert.ok(secret.length >= 32);
  assert.notEqual(secret, generateWebhookSecret());
  const body = '{"event":"webhook.test"}';
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
  assert.equal(signWebhookBody(secret, body), expected);
  assert.notEqual(signWebhookBody('other', body), expected);
});

test('format adapters produce the right bodies and tolerate missing fields', () => {
  const auto = JSON.parse(formatWebhookBody('autohydra', envelope));
  assert.equal(auto.event, 'run.completed');
  assert.equal(auto.agent.name, 'Ada');
  assert.equal(auto.run.url, 'http://127.0.0.1:8791/');

  const slack = JSON.parse(formatWebhookBody('slack', envelope));
  assert.match(slack.text, /run\.completed: Nightly report finished\./);

  const discord = JSON.parse(formatWebhookBody('discord', envelope));
  assert.match(discord.content, /run\.completed/);
  assert.equal(discord.embeds[0].title, 'run.completed');
  assert.equal(discord.embeds[0].description, 'Nightly report finished.');
  assert.equal(discord.embeds[0].timestamp, envelope.at);

  const generic = JSON.parse(formatWebhookBody('generic', envelope));
  assert.deepEqual(generic, { event: 'run.completed', summary: 'Nightly report finished.' });

  const sparse = JSON.parse(formatWebhookBody('autohydra', { event: 'webhook.test', summary: 'hello' }));
  assert.deepEqual(sparse.agent, { id: '', name: '' });
  assert.deepEqual(sparse.run, { id: '', status: '', url: '' });

  const sparseDiscord = JSON.parse(formatWebhookBody('discord', { event: 'webhook.test' }));
  assert.equal(sparseDiscord.embeds[0].description, undefined);
  assert.equal(sparseDiscord.embeds[0].timestamp, undefined);
  assert.throws(() => formatWebhookBody('xml', envelope), (e) => e.status === 400);
});

test('deliverWebhook posts a signed body and reports success', async () => {
  const secret = generateWebhookSecret();
  const received = [];
  const { server, url } = await listen(async (req, res) => {
    const body = await readBody(req);
    received.push({ method: req.method, headers: req.headers, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  try {
    const result = await deliverWebhook({
      url: `${url}/hook/abcd`, secret, format: 'generic', envelope, allowLocal: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.equal(result.attempts, 1);
    assert.equal(result.error, '');
    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'POST');
    assert.equal(received[0].headers['content-type'], 'application/json');
    assert.equal(received[0].headers['user-agent'], 'AutoHydra-Webhook/1');
    assert.equal(received[0].headers['x-autohydra-event'], 'run.completed');
    assert.equal(received[0].headers['x-autohydra-signature'], signWebhookBody(secret, received[0].body));
    assert.deepEqual(JSON.parse(received[0].body), { event: 'run.completed', summary: 'Nightly report finished.' });
  } finally {
    await close(server);
  }
});

test('deliverWebhook retries a 500 three times with the 5 s and 30 s waits', async () => {
  let hits = 0;
  const { server, url } = await listen(async (_req, res) => {
    hits += 1;
    res.writeHead(500);
    res.end('boom');
  });
  const waits = [];
  try {
    const result = await deliverWebhook({
      url: `${url}/hook/abcd`, secret: 'secret-value-1234', format: 'slack', envelope, allowLocal: true,
      sleep: async (ms) => { waits.push(ms); },
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 500);
    assert.equal(result.attempts, 3);
    assert.equal(hits, 3);
    assert.deepEqual(waits, [5000, 30000]);
    assert.equal(result.error, 'HTTP 500');
    assert.equal(JSON.stringify(result).includes('secret-value-1234'), false);
    assert.equal(JSON.stringify(result).includes('/hook/abcd'), false);
  } finally {
    await close(server);
  }
});

test('deliverWebhook does not retry a 400', async () => {
  let hits = 0;
  const { server, url } = await listen(async (_req, res) => {
    hits += 1;
    res.writeHead(400);
    res.end('bad request');
  });
  const waits = [];
  try {
    const result = await deliverWebhook({
      url: `${url}/hook/abcd`, secret: 's', envelope, allowLocal: true,
      sleep: async (ms) => { waits.push(ms); },
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
    assert.equal(result.attempts, 1);
    assert.equal(hits, 1);
    assert.deepEqual(waits, []);
    assert.equal(result.error, 'HTTP 400');
  } finally {
    await close(server);
  }
});

test('deliverWebhook honours Retry-After on 429', async () => {
  let hits = 0;
  const { server, url } = await listen(async (_req, res) => {
    hits += 1;
    if (hits === 1) {
      res.writeHead(429, { 'retry-after': '2' });
      res.end('slow down');
      return;
    }
    res.writeHead(200);
    res.end('ok');
  });
  const waits = [];
  try {
    const result = await deliverWebhook({
      url: `${url}/hook/abcd`, secret: 's', envelope, allowLocal: true,
      sleep: async (ms) => { waits.push(ms); },
    });
    assert.equal(result.ok, true);
    assert.equal(result.attempts, 2);
    assert.deepEqual(waits, [2000]);
  } finally {
    await close(server);
  }
});

test('deliverWebhook refuses a redirect and never contacts the other host', async () => {
  let otherHits = 0;
  const other = await listen((_req, res) => { otherHits += 1; res.writeHead(200); res.end('got it'); });
  const first = await listen((_req, res) => {
    res.writeHead(302, { location: `${other.url}/stolen` });
    res.end();
  });
  try {
    const result = await deliverWebhook({
      url: `${first.url}/hook/abcd`, secret: 'secret-value-1234', envelope, allowLocal: true,
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 302);
    assert.equal(result.attempts, 1);
    assert.equal(result.error, 'redirect refused');
    assert.equal(otherHits, 0);
  } finally {
    await close(first.server);
    await close(other.server);
  }
});

test('deliverWebhook times out and keeps secrets out of the error', async () => {
  const secret = 'top-secret-webhook-secret';
  const fetchImpl = (_url, options) => new Promise((_resolve, reject) => {
    options.signal?.addEventListener?.('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const waits = [];
  const result = await deliverWebhook({
    url: 'https://example.com/hooks/private-path', secret, envelope, timeoutMs: 5,
    sleep: async (ms) => { waits.push(ms); }, fetchImpl,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.equal(result.attempts, 3);
  assert.equal(result.error, 'timed out');
  assert.deepEqual(waits, [5000, 30000]);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(JSON.stringify(result).includes('private-path'), false);
});

test('deliverWebhook rejects an invalid URL before fetching', async () => {
  let called = false;
  const result = await deliverWebhook({
    url: 'http://remote.example.com/hook', envelope, fetchImpl: async () => { called = true; return { status: 200 }; },
  });
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 0);
  assert.equal(result.error, 'invalid URL');
  assert.equal(called, false);
});

test('deliveryLogRow is bounded and stores no payload', () => {
  const row = deliveryLogRow(
    { ok: false, status: 500, attempts: 3, durationMs: 35123, error: `HTTP 500 ${'x'.repeat(300)}` },
    { event: 'run.failed', webhookId: 'wh_1', now: Date.parse('2026-12-21T12:00:00.000Z') },
  );
  assert.deepEqual(Object.keys(row).sort(), ['at', 'attempts', 'durationMs', 'error', 'event', 'ok', 'status', 'webhookId']);
  assert.equal(row.at, '2026-12-21T12:00:00.000Z');
  assert.equal(row.event, 'run.failed');
  assert.equal(row.webhookId, 'wh_1');
  assert.equal(row.status, 500);
  assert.equal(row.ok, false);
  assert.equal(row.attempts, 3);
  assert.equal(row.durationMs, 35123);
  assert.ok(row.error.length <= 160);
  assert.equal(WEBHOOK_DELIVERY_LOG_LIMIT, 50);
});
