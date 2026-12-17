/**
 * Screenshots in the tool loops: a model that can see gets the picture, only the
 * newest one stays in the transcript, and the bytes never reach the run log.
 * Every model endpoint here is a fake HTTP server on 127.0.0.1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runAgent } from './operator.mjs';
import { SHOT_IMAGE } from './screen.mjs';

const shotData = (n) => Buffer.from(`fake-png-pixels-${n}-`.repeat(40)).toString('base64');
const SHOTS = [shotData(1), shotData(2), shotData(3)];

/** `reply(body, turn, path)` returns the JSON to answer with, or { status } to fail. */
async function serve(reply) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      requests.push({ path: req.url, body });
      const out = reply(body, req.url);
      res.writeHead(out.status || 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.status ? { error: { message: 'nope' } } : out));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => server.close(),
  };
}

/** A scripted model: each entry is the tool names it calls that turn; after them it answers. */
function script(format, turns) {
  let turn = 0;
  return () => {
    const names = turns[turn++];
    if (format === 'anthropic') {
      return names
        ? { content: names.map((name, i) => ({ type: 'tool_use', id: `t${turn}_${i}`, name, input: {} })) }
        : { content: [{ type: 'text', text: 'done' }] };
    }
    const message = names
      ? {
        role: 'assistant',
        content: '',
        tool_calls: names.map((name, i) => ({ id: `t${turn}_${i}`, type: 'function', function: { name, arguments: '{}' } })),
      }
      : { role: 'assistant', content: 'done' };
    return format === 'ollama' ? { message } : { choices: [{ message }] };
  };
}

async function drive(t, { provider, model, format, turns, fail = () => 0, show = null, effort = 'auto', contextTokens }) {
  const next = script(format, turns);
  const server = await serve((body, path) => {
    if (path === '/api/show') return show || { status: 500 };
    const status = fail(body);
    return status ? { status } : next();
  });
  t.after(server.close);
  if (format === 'ollama') {
    process.env.PLATFORM_OLLAMA_NATIVE = '1';
    t.after(() => { delete process.env.PLATFORM_OLLAMA_NATIVE; });
  }
  const steps = [];
  let shots = 0;
  const result = await runAgent({
    provider,
    model,
    baseUrl: server.url,
    key: 'test',
    goal: 'look at the screen',
    effort,
    contextTokens,
    run: {},
    record: (step) => steps.push(step),
    execute: async (name) => {
      if (name !== 'screenshot') return { ok: true, note: 'x'.repeat(6000) };
      const data = SHOTS[shots++];
      return { ok: true, screenshot: `shot-${shots}.png`, [SHOT_IMAGE]: { mediaType: 'image/png', data } };
    },
  });
  assert.equal(result.output, 'done');
  // Nothing recorded may hold pixels, as text or under the symbol key.
  for (const step of steps) {
    assert.equal(step.result?.[SHOT_IMAGE], undefined);
    for (const data of SHOTS) assert.ok(!JSON.stringify(step).includes(data));
  }
  return { steps, chats: server.requests.filter((r) => r.path !== '/api/show').map((r) => r.body) };
}

const pixelsIn = (body) => SHOTS.filter((data) => JSON.stringify(body).includes(data));
const two = [['screenshot'], ['screenshot']];

test('anthropic: the image rides in the tool_result and only the newest is kept', async (t) => {
  const { chats, steps } = await drive(t, { provider: 'anthropic', model: 'claude-test', format: 'anthropic', turns: two });
  assert.equal(chats.length, 3);
  assert.match(chats[0].system, /returns the screen to you as a 1280x800 image/);
  assert.doesNotMatch(chats[0].system, /You cannot see images/);
  const first = chats[1].messages.at(-1).content[0];
  assert.equal(first.type, 'tool_result');
  assert.equal(first.content[0].type, 'text');
  assert.equal(JSON.parse(first.content[0].text).screenshot, 'shot-1.png');
  assert.deepEqual(first.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: SHOTS[0] } });
  assert.deepEqual(pixelsIn(chats[2]), [SHOTS[1]]);
  assert.deepEqual(chats[2].messages[2].content[0].content[1], { type: 'text', text: '(earlier screenshot removed)' });
  assert.equal(steps.filter((s) => s.type === 'tool').length, 2);
});

test('anthropic: two screenshots in one turn send one image, the last', async (t) => {
  const { chats } = await drive(t, { provider: 'anthropic', model: 'claude-test', format: 'anthropic', turns: [['screenshot', 'screenshot']] });
  const results = chats[1].messages.at(-1).content;
  assert.equal(typeof results[0].content, 'string');
  assert.equal(results[1].content[1].source.data, SHOTS[1]);
  assert.deepEqual(pixelsIn(chats[1]), [SHOTS[1]]);
});

test('openai: one user message with the image follows all the tool messages', async (t) => {
  const { chats } = await drive(t, {
    provider: 'openrouter', model: 'openai/gpt-4o', format: 'openai', turns: [['screenshot', 'vm_status'], ['screenshot']],
  });
  const tail = chats[1].messages.slice(2);
  assert.deepEqual(tail.map((m) => m.role), ['assistant', 'tool', 'tool', 'user']);
  assert.equal(tail[3].content[0].type, 'text');
  assert.deepEqual(tail[3].content[1], { type: 'image_url', image_url: { url: `data:image/png;base64,${SHOTS[0]}` } });
  assert.deepEqual(pixelsIn(chats[2]), [SHOTS[1]]);
  assert.equal(chats[2].messages[5].content, '(earlier screenshot removed)');
});

test('openai: a text-only model gets no image and keeps the blind prompt', async (t) => {
  const { chats } = await drive(t, { provider: 'compatible', model: 'qwen3-coder', format: 'openai', turns: two });
  assert.match(chats[0].messages[0].content, /You cannot see images yourself/);
  for (const body of chats) {
    assert.deepEqual(pixelsIn(body), []);
    assert.ok(!JSON.stringify(body).includes('image_url'));
  }
  assert.deepEqual(chats[1].messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool']);
});

for (const [format, provider, model] of [
  ['anthropic', 'anthropic', 'claude-test'],
  ['openai', 'compatible', 'gpt-4o'],
  ['ollama', 'local', 'llava'],
]) {
  for (const status of [400, 415, 422]) {
    test(`${format}: a ${status} on the image retries once as text and stays text-only`, async (t) => {
      let refused = 0;
      const { chats, steps } = await drive(t, {
        provider, model, format, turns: two,
        fail: (body) => (pixelsIn(body).length ? (refused++, status) : 0),
      });
      assert.equal(refused, 1);
      assert.equal(chats.length, 4);
      const notices = steps.filter((s) => s.type === 'notice');
      assert.equal(notices.length, 1);
      assert.match(notices[0].text, /refused screenshots/);
      assert.match(JSON.stringify(chats[2]), /this model does not accept images/);
      assert.match(JSON.stringify(chats[2]), /You cannot see images yourself/);
      assert.deepEqual(pixelsIn(chats[3]), []);
    });
  }
}

test('a refused image does not use up the effort retry, and the other way round', async (t) => {
  const { chats, steps } = await drive(t, {
    provider: 'compatible', model: 'gpt-4o', format: 'openai', turns: two, effort: 'high',
    fail: (body) => (pixelsIn(body).length || (body.reasoning_effort && body.messages.length > 2) ? 400 : 0),
  });
  const notices = steps.filter((s) => s.type === 'notice').map((s) => s.text);
  assert.equal(notices.length, 2);
  assert.match(notices[0], /refused screenshots/);
  assert.match(notices[1], /rejected effort "high"/);
  assert.equal(chats.at(-1).reasoning_effort, undefined);
});

test('effort rejected with no image in the transcript is still an effort retry', async (t) => {
  const { chats, steps } = await drive(t, {
    provider: 'anthropic', model: 'claude-test', format: 'anthropic', turns: [['screenshot']], effort: 'high',
    fail: (body) => (body.output_config ? 400 : 0),
  });
  const notices = steps.filter((s) => s.type === 'notice').map((s) => s.text);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /rejected effort/);
  assert.deepEqual(pixelsIn(chats.at(-1)), [SHOTS[0]]);
});

test('ollama: capabilities decide, the image is a user message after the tool messages', async (t) => {
  const { chats } = await drive(t, {
    provider: 'local', model: 'some-plain-name', format: 'ollama',
    show: { capabilities: ['completion', 'tools', 'vision'] },
    turns: [['screenshot', 'vm_status'], ['screenshot']],
  });
  const tail = chats[1].messages.slice(2);
  assert.deepEqual(tail.map((m) => m.role), ['assistant', 'tool', 'tool', 'user']);
  assert.deepEqual(tail[3].images, [SHOTS[0]]);
  assert.deepEqual(pixelsIn(chats[2]), [SHOTS[1]]);
  assert.equal(chats[2].messages[5].content, '(earlier screenshot removed)');
  assert.equal(chats[2].messages[5].images, undefined);
});

test('ollama: no vision capability means no image, whatever the name says', async (t) => {
  const { chats } = await drive(t, {
    provider: 'local', model: 'llava', format: 'ollama', show: { capabilities: ['completion', 'tools'] }, turns: two,
  });
  assert.match(chats[0].messages[0].content, /You cannot see images yourself/);
  for (const body of chats) assert.ok(body.messages.every((m) => !m.images));
});

test('ollama: when /api/show fails the model name decides', async (t) => {
  const seeing = await drive(t, { provider: 'local', model: 'llava', format: 'ollama', turns: [['screenshot']] });
  assert.deepEqual(pixelsIn(seeing.chats[1]), [SHOTS[0]]);
  const blind = await drive(t, { provider: 'local', model: 'qwen3', format: 'ollama', turns: [['screenshot']] });
  assert.deepEqual(pixelsIn(blind.chats[1]), []);
});

test('ollama: base64 is not counted as text for num_ctx or eviction', async (t) => {
  const huge = Buffer.alloc(600000, 7).toString('base64');
  const saved = SHOTS[0];
  SHOTS[0] = huge;
  t.after(() => { SHOTS[0] = saved; });
  const { chats, steps } = await drive(t, {
    provider: 'local', model: 'llava', format: 'ollama', contextTokens: 32768, turns: [['screenshot'], ['vm_status']],
  });
  assert.deepEqual(chats[1].messages.at(-1).images, [huge]);
  assert.ok(chats[1].options.num_ctx <= 16384, `num_ctx was ${chats[1].options.num_ctx}`);
  assert.ok(!steps.some((s) => /Trimmed older tool output/.test(s.text || '')));
});

test('ollama: eviction still pairs tool messages and takes the old screenshot with them', async (t) => {
  const { chats, steps } = await drive(t, {
    provider: 'local', model: 'llava', format: 'ollama', contextTokens: 8192,
    turns: [['screenshot', 'vm_status', 'vm_status'], ['vm_status', 'vm_status'], ['vm_status', 'vm_status'], ['vm_status', 'vm_status']],
  });
  assert.ok(steps.some((s) => /Trimmed older tool output/.test(s.text || '')));
  assert.deepEqual(pixelsIn(chats[1]), [SHOTS[0]]);
  const last = chats.at(-1).messages;
  assert.deepEqual(pixelsIn(chats.at(-1)), []);
  assert.deepEqual(last.slice(2, 7).map((m) => m.role), ['assistant', 'tool', 'tool', 'tool', 'user']);
  for (const message of last.slice(3, 6)) assert.match(message.content, /output omitted/);
  assert.equal(last[6].content, '(earlier screenshot removed)');
  // The most recent exchanges are untouched.
  assert.doesNotMatch(last.at(-1).content, /output omitted/);
});
