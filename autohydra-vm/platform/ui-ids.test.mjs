import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// A top-level listener on a missing id throws while the page loads and stops
// every script below it, which leaves the app with no offices.
test('ui: every top-level event listener has an element to attach to', () => {
  const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8');
  const ids = new Set([
    ...[...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]),
    ...[...html.matchAll(/\.id\s*=\s*'([^']+)'/g)].map((m) => m[1]),
  ]);
  const missing = [...html.matchAll(/^\$\('([^']+)'\)\.addEventListener/gm)]
    .map((m) => m[1])
    .filter((id) => !ids.has(id));
  assert.deepEqual(missing, []);
});
