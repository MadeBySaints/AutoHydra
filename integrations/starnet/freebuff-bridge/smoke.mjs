#!/usr/bin/env node
/**
 * Live smoke test. This makes ONE real Freebuff call and spends a small
 * amount of Developer API credit.
 *
 *   npm run smoke
 *   npm run smoke -- --model deepseek-v4.1-flash
 */
import { loadDotEnv } from './env.mjs';

loadDotEnv();

const base = (process.env.BRIDGE_URL || `http://127.0.0.1:${process.env.PORT || 8799}`).replace(/\/+$/, '');
const token = (process.env.BRIDGE_TOKEN || '').trim();
const modelFlag = process.argv.indexOf('--model');
const requestedModel = modelFlag >= 0 ? process.argv[modelFlag + 1] : process.env.FREEBUFF_MODEL;

function headers() {
  return {
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

function fail(message) {
  console.error(`FAIL ${message}`);
  process.exit(1);
}

const health = await fetch(`${base}/healthz`).then((res) => res.json()).catch((err) => fail(`bridge not reachable at ${base}: ${err.message}`));
if (!health.ok) fail('bridge health is not ok');
if (!health.apiKeyConfigured) {
  fail('bridge has no FREEBUFF_API_KEY. Create a key at https://freebuff.com/account/api and put it in freebuff-bridge/.env');
}
console.log(`bridge ${health.bridge} -> ${health.upstream}`);

const catalog = await fetch(`${base}/v1/models`).then((res) => res.json()).catch((err) => fail(`catalog failed: ${err.message}`));
const rows = Array.isArray(catalog.data) ? catalog.data : [];
if (!rows.length) fail('Freebuff catalog returned no models');

const model =
  requestedModel ||
  rows.find((row) => row.supportsTools && row.capabilities?.streaming)?.id ||
  rows.find((row) => row.supportsTools)?.id ||
  rows[0].id;
const row = rows.find((entry) => entry.id === model);
if (!row) fail(`model "${model}" is not in the Freebuff catalog`);
console.log(`model ${model} (tools=${row.supportsTools}, streams=${row.capabilities?.streaming})`);

const res = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: headers(),
  body: JSON.stringify({
    model,
    stream: true,
    max_tokens: 32,
    messages: [{ role: 'user', content: 'Reply with exactly one word: pong' }],
  }),
});

if (!res.ok) {
  const text = await res.text();
  fail(`chat returned HTTP ${res.status}: ${text.slice(0, 500)}`);
}

const text = await res.text();
let content = '';
let usage = null;
let sawDone = false;
for (const line of text.split(/\r?\n/)) {
  if (!line.startsWith('data:')) continue;
  const data = line.slice(5).trim();
  if (data === '[DONE]') {
    sawDone = true;
    continue;
  }
  try {
    const chunk = JSON.parse(data);
    content += chunk.choices?.[0]?.delta?.content || '';
    if (chunk.usage) usage = chunk.usage;
  } catch {
    // ignore non-JSON keepalives
  }
}

if (!sawDone) fail('stream did not end with [DONE]');
if (!content.trim()) fail('model returned no text content');
console.log(`reply ${JSON.stringify(content.trim())}`);
if (usage) console.log(`usage prompt=${usage.prompt_tokens} completion=${usage.completion_tokens} total=${usage.total_tokens}`);
console.log('PASS');
