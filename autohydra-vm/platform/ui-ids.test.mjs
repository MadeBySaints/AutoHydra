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

// Eleven tabs became six, and World joined as the home. Every page that used to
// have a tab (and the three office modes) must still be a sub-view of one of them,
// with its content in place.
test('ui: every view is reachable from the seven-tab nav, World first', () => {
  const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8');
  const source = html.match(/^const NAV = (\{[\s\S]*?^\});/m);
  assert.ok(source, 'NAV lives in ui.html');
  const nav = new Function(`return ${source[1]}`)();
  const bar = html.match(/<nav class="tabbar" aria-label="Main views">([\s\S]*?)<\/nav>/)[1];
  assert.deepEqual([...bar.matchAll(/data-view="([^"]+)">([^<]+)</g)].map((m) => m[2]),
    ['World', 'Office', 'Agents', 'Tasks', 'Activity', 'Models', 'Settings']);
  assert.deepEqual([...bar.matchAll(/data-view="([^"]+)"/g)].map((m) => m[1]), Object.keys(nav));

  const section = (id) => {
    const start = html.indexOf(`<main id="view-${id}"`);
    assert.ok(start > 0, `<main id="view-${id}"> exists`);
    return html.slice(start, html.indexOf('</main>', start));
  };
  // old view -> [tab, sub-view, an element that must be on that page]
  const old = {
    world: ['world', 'world', 'world-root'],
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

// Settings -> General -> Other projects: every Hydra project is listed, the
// in-development projects sit in their own group, and the broken GameHydra
// GitHub link stays gone.
test('ui: Other projects card lists Hydra projects and an In development group', () => {
  const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8');
  const start = html.indexOf('<section class="card" id="projects-card">');
  assert.ok(start > 0, '#projects-card exists');
  const card = html.slice(start, html.indexOf('</section>', start));
  const links = [...card.matchAll(/<a class="proj" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
    .map((m) => ({ href: m[1], name: m[2].match(/class="name">([^<]+)</)?.[1] }));
  const expected = {
    BoardHydra: 'https://boardhydra.com',
    GitHydra: 'https://hydrasoftware.dev/githydra',
    GameHydra: 'https://hydrasoftware.dev/gamehydra',
    OfficeHydra: 'https://hydrasoftware.dev/officehydra',
    ScribeHydra: 'https://hydrasoftware.dev/scribehydra',
    BrainHydra: 'https://hydrasoftware.dev/brainhydra',
    WeatherHydra: 'https://weather.hydrasoftware.dev',
    'BoardHydra for Obsidian': 'https://hydrasoftware.dev/boardhydra-obsidian',
    'Omarchy BoardHydra': 'https://hydrasoftware.dev/omarchy-boardhydra',
    FlowHydra: 'https://hydrasoftware.dev/flowhydra',
    MCPHydra: 'https://hydrasoftware.dev/mcphydra',
    ResumeHydra: 'https://hydrasoftware.dev/resumehydra',
  };
  assert.equal(links.length, Object.keys(expected).length);
  assert.deepEqual(Object.fromEntries(links.map((l) => [l.name, l.href])), expected);
  assert.match(card, /class="proj-group-head">In development /);
  assert.equal(card.slice(card.indexOf('id="projects-in-dev"')).match(/<a class="proj"/g).length, 3);
  assert.doesNotMatch(card, /github\.com\/MadeBySaints\/GameHydra/i);
  assert.doesNotMatch(card, /no-code 2D game engine · GitHub/i);
  for (const m of card.matchAll(/<a class="proj"[^>]*>/g)) {
    assert.match(m[0], /target="_blank"/);
    assert.match(m[0], /rel="noopener noreferrer"/);
  }
});
