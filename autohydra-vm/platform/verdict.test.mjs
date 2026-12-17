/**
 * The run verdict and task titles. Every model endpoint is a fake HTTP server on
 * 127.0.0.1, and the platform runs on a temp data folder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { completeText, parseVerdict, shownTaskName, titleFromGoal, titleFromReply } from './verdict.mjs';
import { buildSystemPrompt } from './operator.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

async function serve(reply) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      requests.push({ path: req.url, body });
      const out = reply(body, req.url);
      if (out === null) return; // a model that never answers
      res.writeHead(out.status || 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() };
}

test('verdict: the last line is read and taken out of the reply', () => {
  assert.deepEqual(parseVerdict('Sent the form.\nVERDICT: done - the confirmation page showed'), {
    verdict: { result: 'done', reason: 'the confirmation page showed' },
    text: 'Sent the form.',
  });
  assert.equal(parseVerdict('Half.\n\n**Verdict:** partly — two of five pages\n').verdict.result, 'partly');
  assert.equal(parseVerdict('No.\nVERDICT: couldn’t - the site wants a login').verdict.result, 'couldnt');
  assert.equal(parseVerdict('<think>VERDICT: done</think>\nVERDICT: could not: blocked').verdict.result, 'couldnt');
  assert.equal(parseVerdict('VERDICT: done').verdict.reason, '');
});

test('verdict: no line, an echoed template or a quote mid-report is no verdict', () => {
  assert.equal(parseVerdict('All good.').verdict, null);
  assert.equal(parseVerdict('VERDICT: done | partly | couldn\'t').verdict, null);
  assert.equal(parseVerdict('VERDICT: done\none\ntwo\nthree\nfour\nfive').verdict, null);
  assert.equal(parseVerdict(null).verdict, null);
});

test('verdict: every run prompt asks for the line', () => {
  assert.match(buildSystemPrompt({}), /VERDICT: done - </);
});

test('completeText speaks each tool-loop protocol and reports its tokens', async (t) => {
  const server = await serve((body, url) => {
    if (url === '/v1/messages') return { content: [{ type: 'text', text: 'claude says' }], usage: { input_tokens: 3, output_tokens: 2 } };
    if (url === '/api/chat') return body.think === false ? { status: 400 } : { message: { content: 'ollama says' }, prompt_eval_count: 5, eval_count: 4 };
    return { choices: [{ message: { content: 'leaked thinking without an opening tag</think>openai says' } }], usage: { prompt_tokens: 7, completion_tokens: 6 } };
  });
  t.after(server.close);
  const ask = (provider, baseUrl) => completeText({ provider, baseUrl, model: 'm', key: 'k', system: 's', user: 'u' });
  assert.deepEqual(await ask('anthropic', server.url), { text: 'claude says', usage: { prompt_tokens: 3, completion_tokens: 2 } });
  assert.deepEqual(await ask('compatible', `${server.url}/v1`), { text: 'openai says', usage: { prompt_tokens: 7, completion_tokens: 6 } });
  process.env.PLATFORM_OLLAMA_NATIVE = '1';
  t.after(() => { delete process.env.PLATFORM_OLLAMA_NATIVE; });
  assert.deepEqual(await ask('local', `${server.url}/v1`), { text: 'ollama says', usage: { prompt_tokens: 5, completion_tokens: 4 } });
  assert.ok(server.requests.every((r) => !r.body.tools), 'no tools are offered');
});

test('titles: a short title without a model', () => {
  assert.equal(titleFromGoal('You are a browser agent completing a survey strictly as me.'), 'Completing a survey');
  assert.equal(titleFromGoal('You are a careful assistant.\nPlease check the BoardHydra board for overdue cards and list them.'), 'Check the BoardHydra board for overdue');
  assert.equal(titleFromGoal('Can you summarise https://www.example.com/a/b?c=1'), 'Summarise example.com');
  assert.equal(titleFromGoal('Fix the login bug'), 'Fix the login bug');
  assert.equal(titleFromGoal('...') .length > 0, true);
  assert.ok(titleFromGoal('one two three four five six seven eight nine').split(' ').length <= 6);
});

test('titles: only a name that is the goal\'s first 60 characters is replaced for display', () => {
  const goal = 'You are a browser agent completing a survey strictly as me. Answer every question.';
  assert.equal(shownTaskName(goal.slice(0, 60), goal), 'Completing a survey');
  assert.equal(shownTaskName('My survey', goal), 'My survey');
  assert.equal(shownTaskName('', ''), '');
});

test('titles: a model reply is used only when it looks like a title', () => {
  assert.equal(titleFromReply('"Complete the customer survey."'), 'Complete the customer survey');
  assert.equal(titleFromReply('Title: Check overdue cards'), 'Check overdue cards');
  assert.equal(titleFromReply('Sure! I would be happy to help you come up with a good name for this task.'), '');
  assert.equal(titleFromReply(''), '');
});

test('platform: verdicts on runs, the chain rule and background titles', async (t) => {
  const calls = [];
  const phone = [];
  const model = await serve((body, url) => {
    if (url.startsWith('/bot')) {
      if (url.endsWith('/sendMessage')) phone.push(String(body.text || ''));
      return { ok: true, result: {} };
    }
    const system = String(body.messages?.[0]?.content || '');
    const user = String(body.messages?.find((m) => m.role === 'user')?.content || '');
    let kind = 'run';
    if (/^You check whether an agent finished/.test(system)) kind = 'verdict';
    else if (/^Name the task below/.test(system)) kind = 'title';
    calls.push({ kind, user, tools: body.tools });
    let content = 'Plain answer.';
    if (kind === 'title') content = 'Water the office plants';
    else if (kind === 'verdict') {
      if (user.includes('JUDGE HANGS')) return null;
      content = user.includes('ASK LATER') ? 'VERDICT: partly - only the first page was read'
        : user.includes('JUDGE SAYS NO') ? 'VERDICT: couldn\'t - nothing shows it was' : 'I would rather not say.';
    }
    else if (user.includes('SAYS DONE')) content = 'Sent it.\nVERDICT: done - the page confirmed it';
    else if (user.includes('SAYS COULDNT')) content = 'Blocked.\nVERDICT: couldn\'t - the site wants a login';
    return { choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 10, completion_tokens: 2 } };
  });
  t.after(model.close);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-verdict-'));
  const data = path.join(dir, 'data');
  fs.mkdirSync(data);
  const legacyGoal = 'You are a browser agent completing a survey strictly as me. Answer every question.';
  fs.writeFileSync(path.join(data, 'platform.json'), JSON.stringify({
    version: 2,
    settings: { telegram: { enabled: true, chatIds: [4242] } },
    tasks: [{ id: 'task_legacy', name: legacyGoal.slice(0, 60), goal: legacyGoal, provider: 'local', model: 'fake' }],
  }));
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ ui: 'verdict-test', vm: 'verdict-vm' }));
  const port = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: data,
      PLATFORM_WORKSPACES_ROOT: path.join(dir, 'workspaces'),
      VM_API_URL: `${model.url}`,
      PLATFORM_MODEL_URL: `${model.url}/v1`,
      PLATFORM_NO_VM: '1',
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      TELEGRAM_BOT_TOKEN: '123456:test-token',
      TELEGRAM_API_BASE: model.url,
      PLATFORM_OLLAMA_NATIVE: '0',
      PLATFORM_AUTOSTART_DOCKER: '0',
      AUTOHYDRA_AUTH_FILE: path.join(dir, 'auth.json'),
      FREELLMAPI_DB: path.join(dir, 'no-freellmapi.db'),
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    const exited = child.exitCode === null ? new Promise((resolve) => child.once('exit', resolve)) : null;
    child.kill();
    await exited;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const api = async (route, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-autohydra-token': 'verdict-test' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return res.json();
  };
  const waitFor = async (fn, label) => {
    const start = Date.now();
    for (;;) {
      const value = await fn().catch(() => null);
      if (value) return value;
      if (Date.now() - start > 20000) throw new Error(`Timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const route = { provider: 'compatible', model: 'fake', baseUrl: `${model.url}/v1` };
  const make = async (goal, extra = {}) => (await api('/api/tasks', { name: goal, goal, ...route, ...extra })).task;
  const run = async (task) => {
    const started = await api(`/api/tasks/${task.id}/run`, {});
    return waitFor(async () => {
      const got = await api(`/api/runs/${started.run_id}`);
      return got.run && got.run.endedAt ? got.run : null;
    }, 'run');
  };
  await waitFor(async () => (await api('/api/state')).ok !== false, 'platform boot');

  await t.test('a verdict in the final answer costs no extra call', async () => {
    calls.length = 0;
    const done = await run(await make('SAYS DONE'));
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.verdict, { result: 'done', reason: 'the page confirmed it' });
    assert.equal(done.output, 'Sent it.');
    assert.deepEqual(calls.map((c) => c.kind), ['run']);
    const listed = (await api('/api/state')).runs.find((r) => r.id === done.id);
    assert.deepEqual(listed.verdict, done.verdict);
  });

  await t.test('a missing line gets one tool-free follow-up, counted in usage', async () => {
    calls.length = 0;
    const done = await run(await make('ASK LATER'));
    assert.deepEqual(done.verdict, { result: 'partly', reason: 'only the first page was read' });
    assert.deepEqual(calls.map((c) => c.kind), ['run', 'verdict']);
    assert.equal(calls[1].tools, undefined);
    assert.deepEqual(done.usage, { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 });
  });

  await t.test('a model that ignores the question leaves the run completed and unknown', async () => {
    const done = await run(await make('IGNORES US'));
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.verdict, { result: 'unknown', reason: '' });
    assert.equal(done.output, 'Plain answer.');
  });

  await t.test('a chain hands over on done and not on couldn\'t', async () => {
    const next = await make('SAYS DONE next');
    const runsOf = async (id) => (await api('/api/state')).runs.filter((r) => r.taskId === id);
    const stuck = await run(await make('SAYS COULDNT', { nextTaskId: next.id }));
    assert.equal(stuck.status, 'completed');
    assert.equal(stuck.verdict.result, 'couldnt');
    const after = await api(`/api/runs/${stuck.id}`);
    assert.ok(after.run.steps.some((s) => s.type === 'notice' && /Chain stopped/.test(s.text)));
    assert.equal((await runsOf(next.id)).length, 0);
    await waitFor(async () => phone.some((text) => /Chain stopped after "SAYS COULDNT".*the site wants a login/.test(text)), 'telegram notice');
    await run(await make('SAYS DONE first', { nextTaskId: next.id }));
    const chained = await waitFor(async () => (await runsOf(next.id))[0], 'chained run');
    assert.equal(chained.trigger, 'chain');
  });

  await t.test('a couldn\'t from the follow-up judge does not stop a chain', async () => {
    const next = await make('SAYS DONE after judge');
    const judged = await run(await make('JUDGE SAYS NO', { nextTaskId: next.id }));
    assert.equal(judged.verdict.result, 'couldnt');
    await waitFor(async () => (await api('/api/state')).runs.find((r) => r.taskId === next.id && r.trigger === 'chain' && r.endedAt), 'chained run');
  });

  await t.test('a follow-up judge that never answers is dropped after about 15 seconds', async () => {
    const started = Date.now();
    const task = await make('JUDGE HANGS');
    const begun = await api(`/api/tasks/${task.id}/run`, {});
    let done = null;
    while (!done && Date.now() - started < 40000) {
      const got = await api(`/api/runs/${begun.run_id}`);
      if (got.run?.endedAt) done = got.run;
      else await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.ok(done, 'the run ended');
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.verdict, { result: 'unknown', reason: '' });
    assert.ok(Date.now() - started < 25000, `took ${Date.now() - started} ms`);
  });

  const local = { provider: 'local', model: 'fake' };
  const nameOf = async (id) => (await api('/api/tasks')).tasks.find((x) => x.id === id).name;

  await t.test('an unnamed task on a local route is titled by the model in the background', async () => {
    const created = await api('/api/tasks', { goal: 'You are a gardener. Water every plant in the office and report back.', ...local });
    assert.equal(created.task.autoName, true);
    assert.equal(created.task.name, 'Water every plant in the office');
    await waitFor(async () => (await nameOf(created.task.id)) === 'Water the office plants', 'title');
  });

  await t.test('an unnamed task on a cloud route is not sent anywhere until it first runs', async () => {
    calls.length = 0;
    const created = await api('/api/tasks', { goal: 'Draft a letter to my doctor about my diagnosis', ...route });
    await api(`/api/tasks/${created.task.id}`, { goal: 'Draft a letter to my dentist about my teeth' }, 'PATCH');
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.deepEqual(calls, []);
    await run(created.task);
    await waitFor(async () => (await nameOf(created.task.id)) === 'Water the office plants', 'title at first run');
    assert.equal(calls.filter((c) => c.kind === 'title').length, 1);
  });

  await t.test('editing the goal of an auto-named task retitles it, a typed name stays', async () => {
    const created = await api('/api/tasks', { goal: 'Sweep the front porch today', ...local });
    await waitFor(async () => (await nameOf(created.task.id)) === 'Water the office plants', 'first title');
    calls.length = 0;
    await api(`/api/tasks/${created.task.id}`, { goal: 'Repaint the garden fence' }, 'PATCH');
    await waitFor(async () => calls.some((c) => c.kind === 'title' && c.user.includes('garden fence')), 'title refresh');
    await api(`/api/tasks/${created.task.id}`, { name: 'Fence day' }, 'PATCH');
    calls.length = 0;
    const kept = await api(`/api/tasks/${created.task.id}`, { goal: 'Mow the lawn instead' }, 'PATCH');
    assert.equal(kept.task.name, 'Fence day');
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.ok(!calls.some((c) => c.kind === 'title'));
  });

  await t.test('a typed name is never sent for a title or replaced', async () => {
    calls.length = 0;
    const task = await make('leave me alone', { name: 'My own name' });
    assert.equal(task.autoName, undefined);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.ok(!calls.some((c) => c.kind === 'title'));
    assert.equal((await api('/api/tasks')).tasks.find((x) => x.id === task.id).name, 'My own name');
  });

  await t.test('an older auto-named task is titled for display only', async () => {
    const shown = (await api('/api/state')).tasks.find((x) => x.id === 'task_legacy');
    assert.equal(shown.title, 'Completing a survey');
    assert.equal(shown.name, legacyGoal.slice(0, 60));
    assert.equal((await api('/api/tasks')).tasks.find((x) => x.id === 'task_legacy').name, legacyGoal.slice(0, 60));
  });
});
