/** The task form's schedule control, the master switch, office-concept visibility and crew members. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, 'ui.html'), 'utf8');
function uiFunction(name, bindings = {}) {
  const match = new RegExp(`^function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(html);
  assert.ok(match, `ui.html defines ${name}`);
  return Function(...Object.keys(bindings), `${match[0]}\nreturn ${name};`)(...Object.values(bindings));
}

const taskScheduled = uiFunction('taskScheduled');
const fieldsFor = uiFunction('taskScheduleFields', { taskScheduled });
const stored = [
  { enabled: true, everyMinutes: 30 },
  { enabled: false, everyMinutes: 30 },
  { enabled: true, everyMinutes: 0 },
  { enabled: false, everyMinutes: 0 },
];

test('simplify: saving an edit that leaves the schedule control alone sends no schedule fields', () => {
  for (const was of stored) {
    assert.deepEqual(fieldsFor(was, taskScheduled(was), Number(was.everyMinutes)), {}, JSON.stringify(was));
  }
});

test('simplify: only an explicit choice starts or stops a schedule', () => {
  assert.deepEqual(fieldsFor(stored[0], false, 30), { enabled: false }, 'off keeps the cadence');
  assert.deepEqual(fieldsFor(stored[0], true, 15), { enabled: true, everyMinutes: 15 });
  assert.deepEqual(fieldsFor(stored[1], true, 30), { enabled: true, everyMinutes: 30 });
  assert.deepEqual(fieldsFor(stored[2], true, 60), { enabled: true, everyMinutes: 60 });
  assert.deepEqual(fieldsFor(null, false, 60), { enabled: false, everyMinutes: 0 });
  assert.deepEqual(fieldsFor(null, true, 60), { enabled: true, everyMinutes: 60 });
});

test('simplify: more options opens for a task that uses them', () => {
  const uses = uiFunction('taskUsesMoreOptions');
  const plain = { name: 'sweep the repo', goal: 'Sweep the repo for bugs' };
  assert.equal(uses(plain, null), false);
  assert.equal(uses({ ...plain, maxSteps: 30 }, { maxSteps: 30 }), false, 'a task step budget is an agent setting and never opens more options');
  for (const extra of [{ name: 'Nightly' }, { departmentId: 'd' }, { nextTaskId: 't' }, { enabled: true }, { everyMinutes: 5 }]) {
    assert.equal(uses({ ...plain, ...extra }, null), true, JSON.stringify(extra));
  }
});

test('simplify: the old duplicate controls are gone and there is one master switch', () => {
  assert.ok(!html.includes('data-act="toggle"'), 'no auto checkbox on task cards');
  assert.ok(!html.includes('id="auto-enabled"'), 'no second on/off dropdown');
  assert.equal(html.match(/<button[^>]* data-auto-switch/g).length, 2, 'header and Options show the same switch');
});

test('simplify: office concepts stay hidden only for an untouched store', () => {
  const inUse = uiFunction('officeConceptsInUse');
  const office = { id: 'office_default', name: 'Office' };
  assert.equal(inUse({}), false);
  assert.equal(inUse({ offices: [office], workspaces: [], departments: [], crews: [] }), false);
  assert.equal(inUse({ offices: [office, { id: 'o2', name: 'Two' }] }), true);
  assert.equal(inUse({ offices: [{ ...office, name: 'HQ' }] }), true);
  assert.equal(inUse({ offices: [{ id: 'o2', name: 'Office' }] }), true);
  for (const key of ['workspaces', 'departments', 'crews']) {
    assert.equal(inUse({ offices: [office], [key]: [{ id: 'x' }] }), true, key);
  }
});

test('simplify: a crew keeps members who are on the bench or machine-wide', () => {
  const members = uiFunction('hudCrewMembers');
  const desk = { id: 'a' }, everywhere = { id: 'b' }, vision = { id: 'c' }, other = { id: 'd' };
  const view = { agents: [desk, other], machine: [everywhere], bench: [{ agent: vision }] };
  assert.deepEqual(members({ agentIds: ['a', 'b', 'c'] }, view), [desk, everywhere, vision]);
});

test('simplify: pause, resume and unrelated edits leave every stored schedule as it was', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-simplify-'));
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'platform.json'), JSON.stringify({
    tasks: stored.map((row, i) => ({ id: `task_${i}`, name: `t${i}`, goal: 'check', provider: 'local', model: 'm', ...row, lastRunAt: new Date().toISOString() })),
  }));
  fs.writeFileSync(path.join(root, 'auth.json'), JSON.stringify({ ui: 'simplify-token', vm: 'simplify-vm' }));
  const port = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port: p } = probe.address(); probe.close(() => resolve(p)); });
  });
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env, PLATFORM_PORT: String(port), PLATFORM_DATA: data, PLATFORM_WORKSPACES_ROOT: path.join(root, 'workspaces'),
      PLATFORM_NO_VM: '1', PLATFORM_DISABLE_SCHEDULER: '1', PLATFORM_AUTOSTART_DOCKER: '0',
      AUTOHYDRA_AUTH_FILE: path.join(root, 'auth.json'), FREELLMAPI_DB: path.join(root, 'no.db'),
    },
    stdio: 'ignore',
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const call = async (route, method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { 'x-autohydra-token': 'simplify-token', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.ok(res.ok, `${method} ${route} -> ${res.status}`);
    return res.json();
  };
  const schedules = async () => {
    const { tasks } = await call('/api/tasks');
    return stored.map((_, i) => {
      const task = tasks.find((row) => row.id === `task_${i}`);
      return { enabled: Boolean(task.enabled), everyMinutes: task.everyMinutes };
    });
  };
  try {
    for (let i = 0; ; i += 1) {
      try { await call('/api/automation'); break; } catch (error) {
        if (i > 100) throw error;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    assert.deepEqual(await schedules(), stored, 'boot changes nothing');
    assert.equal((await call('/api/automation', 'POST', { enabled: false })).automation.enabled, false);
    assert.deepEqual(await schedules(), stored, 'pause changes no task');
    const resumed = await call('/api/automation', 'POST', { enabled: true });
    assert.equal(resumed.automation.scheduled, 1, 'resume schedules exactly what was scheduled');
    assert.deepEqual(await schedules(), stored, 'resume changes no task');
    for (const [i, was] of stored.entries()) {
      await call(`/api/tasks/task_${i}`, 'PATCH', { goal: 'check again', ...fieldsFor(was, taskScheduled(was), Number(was.everyMinutes)) });
    }
    assert.deepEqual(await schedules(), stored, 'an unrelated edit neither starts nor stops anything');
    await call('/api/tasks/task_0', 'PATCH', fieldsFor(stored[0], false, 30));
    assert.deepEqual((await schedules())[0], { enabled: false, everyMinutes: 30 });
    assert.equal((await call('/api/automation')).automation.scheduled, 0);
  } finally {
    child.kill();
    await exited;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
