import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8');

function sourceOf(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists in ui.html`);
  const openParen = html.indexOf('(', start);
  let parens = 0;
  let closing = -1;
  for (let index = openParen; index < html.length; index++) {
    if (html[index] === '(') parens++;
    if (html[index] === ')' && --parens === 0) { closing = index; break; }
  }
  assert.ok(closing > openParen, `${name} has a parameter list`);
  const bodyStart = html.indexOf('{', closing);
  let depth = 0;
  let quote = '';
  for (let index = bodyStart; index < html.length; index++) {
    const ch = html[index];
    if (quote) {
      if (ch === '\\') { index++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') { depth++; continue; }
    if (ch === '}') {
      depth--;
      if (depth === 0) return html.slice(start, index + 1);
    }
  }
  throw new Error(`${name} is not closed`);
}

const sliceBetween = (startMarker, endMarker) => {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `${startMarker} slice exists`);
  return html.slice(start, end);
};

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const rtField = (text, tone = '') => {
  const value = String(text || '').trim();
  return value ? `<span class="rt-field${tone ? ' ' + tone : ''}">${value}</span>` : '';
};
const helpersStart = html.indexOf('function rtMethodLabel(');
const helpersEnd = html.indexOf('function runtimeCard(');
assert.ok(helpersStart > 0 && helpersEnd > helpersStart, 'runtime helper block exists');
const helperCode = html.slice(helpersStart, helpersEnd);
const helpers = new Function('esc', 'rtField', `
  let runtimeData = null;
  ${helperCode}
  return {
    setRuntimeData: (value) => { runtimeData = value; },
    rtMethodLabel,
    rtUpdateField,
    rtLastLine,
    rtInstallLabel,
    rtMethodButton,
    rtInstallMenu,
    rtInstallActions,
    rtOllamaUpdateButton,
  };
`)(esc, rtField);

const method = (over = {}) => ({
  id: 'winget',
  label: 'winget',
  installed: false,
  version: '',
  latest: '',
  updateAvailable: false,
  updateKnown: false,
  path: '',
  canInstall: true,
  canUpdate: false,
  note: '',
  ...over,
});

test('runtime UI: every Runtime card uses the same structure and CSS', () => {
  assert.match(html, /#runtime\{[^}]*align-items:stretch/);
  assert.match(html, /\.rt-actions\{[^}]*margin-top:auto/);
  assert.match(html, /\.rt-menu-panel\{[^}]*position:absolute/);
  assert.match(html, /\.rt-menu-panel\{[^}]*left:0/, 'the menu opens to the right of its button so first-column cards keep it on screen');
  assert.match(html, /#runtime>\.provider\{[^}]*overflow:visible/);
  const card = sourceOf('runtimeCard');
  assert.match(card, /class="prow rt-head"/);
  assert.match(card, /class="rt-actions"/);
  assert.match(card, /class="rt-extra"/);
  assert.ok(!html.includes('runtimeRow('), 'Docker uses runtimeCard, not a separate row helper');
  const render = sliceBetween('function renderRuntime()', 'async function runtimeAction(');
  assert.ok((render.match(/runtimeCard\(\{/g) || []).length >= 7, 'Docker, Ollama and all tools share runtimeCard');
  assert.match(render, /runtimeProgressRow\(p, \{ bare: true \}\)/);
  assert.ok(!render.includes('rows.push(runtimeProgressRow('), 'the progress bar stays inside its own card');
  assert.match(render, /data-rt="docker-install"/);
  assert.match(render, /data-rt="docker-update"/);
  assert.match(render, /data-rt="docker-restart"/);
  assert.match(render, /data-rt="ollama-install"/);
  assert.match(render, /rtOllamaUpdateButton\(ollamaTool, ollamaMethod, ollamaBusy\)/);
  assert.match(helpers.rtOllamaUpdateButton({ updateAvailable: true, latest: '0.40.24' }, method({ updateRoute: 'winget', canUpdate: true }), false), /data-rt="ollama-update"/);
  assert.match(render, /data-rt="ollama-stop"/);
  assert.match(render, /dockerUnknown/, 'Docker shows update unknown when the update state is unknown');
  assert.match(render, /running · update unknown/);
});

test('runtime UI: all three install modes have their own labels', () => {
  assert.equal(helpers.rtMethodLabel(method({ id: 'winget', label: '' })), 'winget');
  assert.equal(helpers.rtMethodLabel(method({ id: 'cli', label: 'CLI' })), 'CLI');
  assert.equal(helpers.rtMethodLabel(method({ id: 'desktop', label: 'desktop app' })), 'desktop app');
  assert.equal(helpers.rtInstallLabel(method({ id: 'winget', latest: '2.5.1' }), 'update'), 'Update via winget to 2.5.1');
  assert.equal(helpers.rtInstallLabel(method({ id: 'cli', label: 'CLI', latest: '2.6.3' }), 'update'), 'Update via CLI to 2.6.3');
  assert.equal(helpers.rtInstallLabel(method({ id: 'desktop', label: 'desktop app', latest: '2.6.3' }), 'update'), 'Update desktop app to 2.6.3');
  assert.equal(helpers.rtInstallLabel(method({ id: 'winget', latest: '2.5.1' }), 'install'), 'Set up with winget (2.5.1)');
  assert.equal(helpers.rtInstallLabel(method({ id: 'cli', label: 'CLI', latest: '2.6.3' }), 'install'), 'Set up CLI (2.6.3)');
  assert.equal(helpers.rtInstallLabel(method({ id: 'desktop', label: 'desktop app', latest: '2.6.3' }), 'install'), 'Install desktop app (2.6.3)');
});

test('runtime UI: an installed copy offers only its own update', () => {
  const opencode = {
    key: 'opencode',
    name: 'OpenCode',
    installed: true,
    version: '2.4.6',
    latest: '2.6.3',
    updateAvailable: true,
    updateKnown: true,
    methods: [
      method({ id: 'winget', installed: false, latest: '2.5.1', canInstall: true }),
      method({ id: 'cli', label: 'CLI', installed: false, latest: '2.6.3', canInstall: true }),
      method({ id: 'desktop', label: 'desktop app', installed: true, version: '2.4.6', latest: '2.6.3', updateAvailable: true, updateKnown: true, canUpdate: true }),
    ],
  };
  const out = helpers.rtInstallActions(opencode, false);
  assert.match(out, /data-key="opencode"/);
  assert.match(out, /data-method="desktop"/);
  assert.match(out, /Update desktop app to 2\.6\.3/);
  assert.ok(!out.includes('data-method="winget"'), 'uninstalled winget copy is not offered for update');
  assert.ok(!out.includes('data-method="cli"'), 'uninstalled CLI copy is not offered for update');
  assert.ok(!out.includes('rt-menu'), 'one update action is a direct button');
  assert.ok(!out.includes('Set up'), 'setup is not offered while a copy is installed');
  assert.match(helpers.rtUpdateField(opencode), /update 2\.6\.3 available/);
});

test('runtime UI: two installed copies show both updates in one menu', () => {
  const both = {
    key: 'opencode',
    name: 'OpenCode',
    installed: true,
    version: '2.4.6',
    methods: [
      method({ id: 'winget', installed: true, version: '2.5.1', latest: '2.6.3', updateAvailable: true, updateKnown: true, canUpdate: true }),
      method({ id: 'cli', label: 'CLI', installed: false, latest: '2.6.3', canInstall: true }),
      method({ id: 'desktop', label: 'desktop app', installed: true, version: '2.4.6', latest: '2.6.3', updateAvailable: true, updateKnown: true, canUpdate: true }),
    ],
  };
  const out = helpers.rtInstallActions(both, false);
  assert.match(out, /<details class="rt-menu">/);
  assert.match(out, />Update<\/summary>/);
  assert.match(out, /data-method="winget"[^>]*>Update via winget to 2\.6\.3</);
  assert.match(out, /data-method="desktop"[^>]*>Update desktop app to 2\.6\.3</);
  assert.ok(!out.includes('data-method="cli"'), 'uninstalled copy stays out of the update menu');
  assert.match(out, /role="menu"/);
  assert.match(out, /role="menuitem"/);
  const chips = helpers.rtUpdateField(both);
  assert.match(chips, /winget v2\.5\.1 → 2\.6\.3/);
  assert.match(chips, /desktop app v2\.4\.6 → 2\.6\.3/);
});

test('runtime UI: a missing OpenCode offers all three setup modes and disables CLI when npm is missing', () => {
  const missing = {
    key: 'opencode',
    name: 'OpenCode',
    installed: false,
    methods: [
      method({ id: 'winget', installed: false, latest: '2.5.1', updateKnown: true, canInstall: true }),
      method({ id: 'cli', label: 'CLI', installed: false, latest: '2.6.3', updateKnown: true, canInstall: false, note: 'needs Node.js (npm)' }),
      method({ id: 'desktop', label: 'desktop app', installed: false, latest: '2.6.3', updateKnown: true, canInstall: true }),
    ],
  };
  const out = helpers.rtInstallActions(missing, false);
  assert.match(out, /<details class="rt-menu">/);
  assert.match(out, />Set up<\/summary>/);
  assert.match(out, /data-method="winget"[^>]*>Set up with winget \(2\.5\.1\)</);
  assert.match(out, /data-method="cli"[^>]*disabled>Set up CLI \(2\.6\.3\) · needs Node\.js \(npm\)</);
  assert.match(out, /data-method="desktop"[^>]*>Install desktop app \(2\.6\.3\)</);
  assert.equal(helpers.rtUpdateField(missing), '', 'a missing tool has no update chip');
});

test('runtime UI: busy state and up-to-date/unknown states stay honest', () => {
  const installed = {
    key: 'opencode',
    name: 'OpenCode',
    installed: true,
    methods: [method({ id: 'desktop', label: 'desktop app', installed: true, version: '2.4.6', latest: '2.6.3', updateAvailable: true, updateKnown: true, canUpdate: true })],
  };
  const busy = helpers.rtInstallActions(installed, true);
  assert.match(busy, /disabled>updating…</);
  const missing = {
    key: 'opencode',
    name: 'OpenCode',
    installed: false,
    methods: [
      method({ id: 'winget', canInstall: true, latest: '2.5.1' }),
      method({ id: 'cli', label: 'CLI', canInstall: true, latest: '2.6.3' }),
      method({ id: 'desktop', label: 'desktop app', canInstall: true, latest: '2.6.3' }),
    ],
  };
  assert.match(helpers.rtInstallActions(missing, true), /rt-busy[^>]*>installing…</);
  const current = {
    key: 'claude',
    name: 'Claude',
    installed: true,
    methods: [method({ installed: true, version: '1.2.3', updateKnown: true })],
  };
  assert.equal(helpers.rtInstallActions(current, false), '', 'up-to-date copy has no update action');
  assert.match(helpers.rtUpdateField(current), /up to date/);
  const unknown = {
    key: 'freellmapi',
    name: 'FreeLLMAPI',
    installed: true,
    methods: [method({ installed: true, updateKnown: false, note: 'Update method unknown.' })],
  };
  assert.equal(helpers.rtInstallActions(unknown, false), '', 'unknown install method offers no guessed update');
  assert.match(helpers.rtUpdateField(unknown), /Update method unknown\./);
  // A method note that is only a package/updater name must not read as the state.
  const desktopUnknown = {
    key: 'opencode',
    name: 'OpenCode',
    installed: true,
    methods: [method({ id: 'desktop', label: 'desktop app', installed: true, version: '2.4.6', updateKnown: false, note: 'OpenCode desktop app' })],
  };
  assert.match(helpers.rtUpdateField(desktopUnknown), /update unknown/);
  assert.doesNotMatch(helpers.rtUpdateField(desktopUnknown), /OpenCode desktop app/);
  const codexUnknown = {
    key: 'codex',
    name: 'Codex',
    installed: true,
    methods: [method({ id: 'cli', label: 'CLI', installed: true, version: '0.174.0', updateKnown: false, note: 'codex update' })],
  };
  assert.match(helpers.rtUpdateField(codexUnknown), /update unknown/);
  assert.doesNotMatch(helpers.rtUpdateField(codexUnknown), /codex update/);
});

test('runtime UI: legacy server responses without methods keep a single button', () => {
  helpers.setRuntimeData({ tools: { winget: true } });
  const missing = helpers.rtInstallActions({ key: 'claude', name: 'Claude', installed: false, updateKnown: false }, false);
  assert.match(missing, /data-key="claude"/);
  assert.match(missing, />Set up Claude</);
  const old = helpers.rtInstallActions({ key: 'codex', name: 'Codex', installed: true, updateAvailable: true, latest: '0.9.0' }, false);
  assert.match(old, /data-key="codex"/);
  assert.match(old, />Update to 0\.9\.0</);
  assert.ok(!old.includes('data-method='), 'legacy fallback sends no method');
});

test('runtime UI: last result names the method, including failures', () => {
  helpers.setRuntimeData({ tools: { last: { key: 'opencode', name: 'OpenCode', methodLabel: 'desktop app', ok: true, changed: true, from: '2.4.6', to: '2.6.3' } } });
  assert.match(helpers.rtLastLine('opencode'), /OpenCode desktop app updated 2\.4\.6 → 2\.6\.3/);
  helpers.setRuntimeData({ tools: { last: { key: 'opencode', name: 'OpenCode', methodLabel: 'desktop app', ok: false, detail: 'the installer exited with 1' } } });
  const failed = helpers.rtLastLine('opencode');
  assert.match(failed, /OpenCode did not update \(desktop app\): the installer exited with 1/);
  helpers.setRuntimeData({ tools: { last: { key: 'opencode', name: 'OpenCode', methodLabel: 'desktop app', ok: false, detail: 'OpenCode did not update: the installer exited with 1.' } } });
  const repeated = helpers.rtLastLine('opencode');
  assert.equal((repeated.match(/did not update/g) || []).length, 1, 'the failure line says did not update once');
  assert.match(repeated, /OpenCode did not update \(desktop app\): the installer exited with 1\./);
  helpers.setRuntimeData({ tools: { last: { key: 'opencode', name: 'OpenCode', methodLabel: 'winget', ok: true, changed: false, to: '2.5.1' } } });
  assert.match(helpers.rtLastLine('opencode'), /OpenCode is already current \(2\.5\.1\) via winget/);
  helpers.setRuntimeData({ tools: { last: { key: 'opencode', name: 'OpenCode', methodLabel: 'winget', ok: true, changed: true, from: '2.4.6', to: '2.5.1' } } });
  assert.match(helpers.rtLastLine('opencode'), /OpenCode updated 2\.4\.6 → 2\.5\.1 via winget/);
  helpers.setRuntimeData({ tools: { last: { key: 'opencode', name: 'OpenCode', methodLabel: 'desktop app', ok: true, changed: true, from: '', to: '2.6.4' } } });
  assert.match(helpers.rtLastLine('opencode'), /OpenCode desktop app installed 2\.6\.4/);
  helpers.setRuntimeData({ tools: { last: { key: 'opencode', name: 'OpenCode', methodLabel: 'desktop app', ok: true, changed: true, from: '2.4.6', to: '2.6.4', warning: 'OpenCode background server did not restart; run "opencode service start".' } } });
  assert.match(helpers.rtLastLine('opencode'), /OpenCode desktop app updated 2\.4\.6 → 2\.6\.4 · OpenCode background server did not restart/);
});

test('runtime UI: install request carries the chosen method and keeps existing guards', () => {
  const action = sliceBetween('async function runtimeAction(', "$('runtime').addEventListener('click'");
  assert.match(action, /const methodId = kind === 'ollama-update' \? '' : String\(button\.dataset\.method \|\| ''\)/);
  assert.match(action, /const payload = methodId \? \{ key, method: methodId \} : \{ key \}/);
  assert.match(action, /api\('\/api\/runtime\/tools\/install', \{ method: 'POST', body: JSON\.stringify\(payload\) \}\)/);
  assert.match(action, /if \(kind === 'claude-disconnect' \|\| kind === 'codex-disconnect'\)/);
  assert.match(action, /if \(kind === 'providers-refresh'\)/);
  assert.match(action, /OpenCode's background server restarts/);
  assert.match(action, /verifies its checksum before running it/);
  assert.match(action, /key === 'codex' \? 'codex update' : 'opencode upgrade'/);
  assert.match(action, /npm install -g @opencode\/cli@latest/);
  assert.match(action, /result\.methodLabel/);
  assert.match(action, /result\.warning/);
  assert.match(html, /const button = event\.target\.closest\('\[data-rt\]'\);/);
  assert.match(html, /if \(!button \|\| button\.disabled\) return;/);
  assert.match(html, /const view = event\.target\.closest\('button\[data-view\]'\);/);
});

test('runtime UI: Ollama update names the official installer when winget lags', () => {
  const action = sliceBetween('async function runtimeAction(', "$('runtime').addEventListener('click'");
  const render = sliceBetween('function renderRuntime()', 'async function runtimeAction(');
  assert.match(render, /rtOllamaUpdateButton\(ollamaTool, ollamaMethod, ollamaBusy\)/);
  const tool = { key: 'ollama', name: 'Ollama', installed: true, updateAvailable: true, latest: '0.40.24' };
  const official = method({ id: 'winget', label: 'winget', installed: true, version: '0.40.23', latest: '0.40.24', updateAvailable: true, updateKnown: true, canUpdate: true, updateRoute: 'official' });
  const winget = method({ id: 'winget', label: 'winget', installed: true, version: '0.40.23', latest: '0.40.24', updateAvailable: true, updateKnown: true, canUpdate: true, updateRoute: 'winget' });
  assert.match(helpers.rtOllamaUpdateButton(tool, official, false), /data-rt="ollama-update">Update via official installer to 0\.40\.24<\/button>/);
  assert.match(helpers.rtOllamaUpdateButton(tool, winget, false), /data-rt="ollama-update">Update via winget to 0\.40\.24<\/button>/);
  assert.equal(helpers.rtOllamaUpdateButton(tool, official, true), '', 'a busy card has no update button');
  assert.equal(helpers.rtOllamaUpdateButton({ ...tool, updateAvailable: false }, official, false), '');
  assert.equal(helpers.rtOllamaUpdateButton(tool, { ...official, canUpdate: false }, false), '', 'a copy that cannot update has no button');
  assert.match(helpers.rtOllamaUpdateButton({ ...tool, latest: '<b>0.40.24</b>' }, official, false), /&lt;b&gt;0\.40\.24&lt;\/b&gt;/);
  assert.match(action, /kind === 'ollama-update' && ollamaMethod\?\.updateRoute === 'official'/);
  assert.match(action, /Ollama's official installer/);
  assert.match(action, /verifies its signature, and restarts Ollama/);
  helpers.setRuntimeData({
    tools: {
      last: {
        key: 'ollama', name: 'Ollama', method: 'winget', methodLabel: 'winget',
        route: 'official', routeLabel: 'official installer', ok: true, changed: true, from: '0.40.23', to: '0.40.24',
      },
    },
  });
  assert.match(helpers.rtLastLine('ollama'), /Ollama updated 0\.40\.23 → 0\.40\.24 via official installer/);
  assert.match(action, /result\.routeLabel \|\| result\.methodLabel/);
  assert.match(action, /const routed = Boolean\(result\.routeLabel\)/);
});

test('runtime UI: inline script parses and method UI is escaped', () => {
  const script = html.match(/<script>\r?\n([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script), 'the inline dashboard script parses');
  const button = sourceOf('rtMethodButton');
  assert.match(button, /esc\(tool\.key\)/);
  assert.match(button, /esc\(method\.id\)/);
  assert.match(button, /esc\(method\.note\)/);
  assert.match(button, /esc\(text\)/);
  const menu = sourceOf('rtInstallMenu');
  assert.match(menu, /esc\(tool\.name \|\| tool\.key\)/);
  assert.match(menu, /aria-haspopup="menu"/);
});
