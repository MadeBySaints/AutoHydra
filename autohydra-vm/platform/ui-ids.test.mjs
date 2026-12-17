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

// Eleven tabs became six. Every page that used to have a tab (and the three office
// modes) must still be a sub-view of one of them, with its content in place.
test('ui: every old view is reachable from the six-tab nav', () => {
  const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8');
  const source = html.match(/^const NAV = (\{[\s\S]*?^\});/m);
  assert.ok(source, 'NAV lives in ui.html');
  const nav = new Function(`return ${source[1]}`)();
  const bar = html.match(/<nav class="tabbar" aria-label="Main views">([\s\S]*?)<\/nav>/)[1];
  assert.deepEqual([...bar.matchAll(/data-view="([^"]+)">([^<]+)</g)].map((m) => m[2]),
    ['Office', 'Agents', 'Tasks', 'Activity', 'Models', 'Settings']);
  assert.deepEqual([...bar.matchAll(/data-view="([^"]+)"/g)].map((m) => m[1]), Object.keys(nav));

  const section = (id) => {
    const start = html.indexOf(`<main id="view-${id}"`);
    assert.ok(start > 0, `<main id="view-${id}"> exists`);
    return html.slice(start, html.indexOf('</main>', start));
  };
  // old view -> [tab, sub-view, an element that must be on that page]
  const old = {
    office: ['office', 'hud', 'office-hud'],
    build: ['office', 'build', 'office-build'],
    setup: ['office', 'setup', 'office-setup'],
    watch: ['office', 'watch', 'watch-canvas'],
    agents: ['agents', 'agents', 'unemployed'],
    acquire: ['agents', 'acquire', 'view-prefabs'],
    tasks: ['tasks', 'tasks', 'new-task'],
    runs: ['activity', 'runs', 'done-runs'],
    summary: ['activity', 'summary', 'summary-content'],
    machine: ['activity', 'machine', 'screen'],
    models: ['models', 'models', 'providers'],
    runtime: ['models', 'runtime', 'runtime'],
    options: ['settings', 'options', 'profiler-card'],
    connectors: ['settings', 'connectors', 'connections'],
  };
  for (const [name, [tab, sub, id]] of Object.entries(old)) {
    assert.ok(nav[tab].some(([key]) => key === sub), `${name} is a sub-view of ${tab}`);
    const page = section(['hud', 'build', 'setup'].includes(sub) ? 'office' : sub);
    assert.ok(page.includes(`id="${id}"`), `#${id} is on ${tab} → ${sub}`);
  }
  for (const id of ['auto-card', 'projects-card', 'shell-card', 'tg-token', 'plat-export']) {
    assert.ok(section('options').includes(`id="${id}"`), `#${id} is on Settings`);
  }
  for (const id of ['profiles', 'skills', 'scripts', 'prefabs']) {
    assert.ok(section('acquire').includes(`data-view="${id}"`) && section('acquire').includes(`id="view-${id}"`), `Browse has ${id}`);
  }
  // No page is orphaned: every <main> is some tab's sub-view.
  const reachable = new Set(Object.values(nav).flat().map(([key]) => (['hud', 'build', 'setup'].includes(key) ? 'office' : key)));
  for (const [, id] of html.matchAll(/<main id="view-([a-z-]+)"/g)) assert.ok(reachable.has(id), `view-${id} is reachable`);
});
