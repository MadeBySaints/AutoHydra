#!/usr/bin/env node
/**
 * Agent-facing bridge check.
 *
 *   node agent-scripts/bridge-status.mjs
 *
 * Exit code 0 means the bridge is up and the Freebuff catalog was readable.
 * Set BRIDGE_URL / BRIDGE_TOKEN if the bridge is not on the defaults.
 */
const base = (process.env.BRIDGE_URL || `http://127.0.0.1:${process.env.PORT || 8799}`).replace(/\/+$/, '');
const token = (process.env.BRIDGE_TOKEN || '').trim();

const health = await fetch(`${base}/healthz`)
  .then((res) => res.json())
  .catch((err) => {
    console.error(`bridge unreachable at ${base}: ${err.message}`);
    process.exit(1);
  });

console.log(`bridge      ${health.bridge}`);
console.log(`upstream    ${health.upstream}`);
console.log(`key         ${health.apiKeyConfigured ? 'configured' : 'MISSING'}`);
console.log(`token       ${health.bridgeTokenRequired ? 'required' : 'not set'}`);
console.log(`models      ${health.modelCount ?? 'not loaded yet'}${health.catalogError ? ` (catalog error: ${health.catalogError})` : ''}`);

if (!health.apiKeyConfigured) {
  console.error('Freebuff key missing: put FREEBUFF_API_KEY in freebuff-bridge/.env and restart the bridge.');
  process.exit(1);
}

const catalog = await fetch(`${base}/v1/models`).then((res) => res.json());
const rows = Array.isArray(catalog.data) ? catalog.data : [];
const toolModels = rows.filter((row) => row.supportsTools);
const streaming = rows.filter((row) => row.capabilities?.streaming);

console.log(`tool-capable ${toolModels.length}/${rows.length} models`);
console.log(`streaming    ${streaming.length}/${rows.length} models (the rest are replayed as SSE)`);
console.log('agents need a tool-capable model:');
for (const row of toolModels) {
  console.log(`  ${row.id}${row.capabilities.streaming ? '' : '  (non-streaming, bridge replays)'}`);
}

if (!rows.length) {
  console.error('No models returned by the Freebuff catalog.');
  process.exit(1);
}
