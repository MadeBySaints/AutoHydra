import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  DAILY_TOKEN_CEILING,
  DAILY_TOKEN_DEFAULT,
  MAX_LINE_CHARS,
  MAX_TRANSCRIPT_LINES,
  MAX_TURNS,
  buildTalkPrompt,
  parseTalkReply,
  runConversation,
  scriptedConversation,
} from './office-life-talk.mjs';

const speakers = [
  { id: 'a1', name: 'Ada', category: 'Builder', mood: 'curious' },
  { id: 'b2', name: 'Bo', category: 'Researcher', mood: 'content' },
];

test('constants match the plan bounds', () => {
  assert.equal(MAX_TURNS, 6);
  assert.equal(MAX_TRANSCRIPT_LINES, 8);
  assert.equal(MAX_LINE_CHARS, 280);
  assert.equal(DAILY_TOKEN_DEFAULT, 20000);
  assert.equal(DAILY_TOKEN_CEILING, 50000);
});

test('scripted conversations are deterministic, alternate, short, plain and link-free', () => {
  const first = scriptedConversation({ agents: speakers, seed: 3 });
  const second = scriptedConversation({ agents: speakers, seed: 3 });
  assert.deepEqual(first, second, 'the same seed gives the same exchange');
  assert.ok(first.length >= 4 && first.length <= MAX_TRANSCRIPT_LINES, `line count ${first.length}`);
  assert.equal(first[0].agentId, 'a1');
  assert.equal(first[1].agentId, 'b2');
  for (let i = 2; i < first.length; i += 2) assert.notEqual(first[i].agentId, first[i - 1].agentId);
  for (const line of first) {
    assert.ok(line.text.length > 0 && line.text.length <= MAX_LINE_CHARS);
    assert.doesNotMatch(line.text, /https?:\/\/|www\.|<|>/i);
    assert.doesNotMatch(line.text, /\b(task|run|payment|paid|file)\b/i);
  }
  assert.notDeepEqual(
    scriptedConversation({ agents: speakers, seed: 4 }),
    scriptedConversation({ agents: speakers, seed: 3 }),
    'different seeds vary the small talk',
  );
});

test('scripted conversations refuse invalid speaker lists', () => {
  assert.throws(() => scriptedConversation({ agents: [speakers[0]] }), /two agents/);
  assert.throws(() => scriptedConversation({ agents: [speakers[0], { ...speakers[1], id: 'a1' }] }), /different/);
});

test('the prompt sees only public character details and never private agent fields', () => {
  const rich = [
    {
      ...speakers[0],
      instructions: 'SECRET_INSTRUCTIONS top secret client material',
      memory: 'SECRET_MEMORY',
      session: 'SECRET_SESSION',
      task: 'SECRET_TASK',
      goal: 'SECRET_GOAL',
      output: 'SECRET_RUN_OUTPUT',
      apiKey: 'sk-ant-SECRET',
      provider: 'openai',
      model: 'secret-model',
      databaseUrl: 'postgres://me:pw@db/x',
    },
    {
      ...speakers[1],
      instructions: 'OTHER_SECRET_INSTRUCTIONS',
      memory: 'OTHER_SECRET_MEMORY',
    },
  ];
  const { system, prompt } = buildTalkPrompt({
    speakers: rich,
    history: [{ agentId: 'a1', name: 'Ada', text: 'A quiet afternoon.' }],
    moments: ['Ada and Bo shared a break. https://secret.example/token'],
  });
  const all = `${system}\n${prompt}`;
  for (const forbidden of [
    'SECRET', 'OTHER_SECRET', 'top secret', 'client material', 'sk-ant', 'postgres://', 'openai', 'secret-model',
  ]) {
    assert.ok(!all.includes(forbidden), `prompt must not contain ${forbidden}`);
  }
  assert.match(prompt, /Ada/);
  assert.match(prompt, /Bo/);
  assert.match(prompt, /curious/);
  assert.match(prompt, /quiet afternoon/i);
  assert.match(system, /one or two short sentences/i);
  assert.match(system, /do not request work/i);
  assert.ok(!all.includes('https://secret.example'));
});

test('reply parsing strips HTML and control characters and caps the line', () => {
  const html = parseTalkReply('<img onerror=alert(1)> The tea is warm.');
  assert.ok(!html.includes('<') && !html.includes('>'), html);
  assert.match(html, /The tea is warm\./);
  assert.ok(!parseTalkReply('hello\u0007 world\u0000!').includes('\u0007'));
  assert.ok(parseTalkReply('First sentence. Second sentence. Third sentence.').split('.').filter((part) => part.trim()).length <= 2);
  assert.ok(parseTalkReply('word '.repeat(200)).length <= MAX_LINE_CHARS);
  assert.ok(!parseTalkReply('see https://example.com/private now').includes('example.com'));
  assert.equal(parseTalkReply(''), '');
  assert.equal(parseTalkReply(null), '');
  assert.equal(parseTalkReply({ nope: true }), '');
  assert.equal(parseTalkReply('<b></b>'), '');
});

test('model conversations alternate speakers, count real tokens only and cap turns', async () => {
  const calls = [];
  const replies = [
    { text: 'The rain sounds soft.', tokens: 11 },
    { text: 'It makes the room feel calm.' },
    { text: 'I might check the plant by the door.', usage: { total_tokens: 9 } },
    { text: 'It looks happy there.' },
  ];
  const result = await runConversation({
    agents: speakers,
    turns: 4,
    model: 'qwen2.5:3b',
    callModel: async (input) => {
      calls.push(input);
      return replies[calls.length - 1];
    },
  });
  assert.equal(calls.length, 4);
  assert.equal(result.turns, 4);
  assert.equal(result.ended, 'completed');
  assert.equal(result.lines.length, 4);
  assert.equal(result.lines[0].agentId, 'a1');
  assert.equal(result.lines[1].agentId, 'b2');
  assert.equal(result.tokens, 20, '11 + 0 unreported + 9');
  assert.ok(calls.every((call) => call.model === 'qwen2.5:3b' && call.system && call.prompt));
  assert.equal(calls[0].speaker.id, 'a1');
  assert.equal(calls[1].speaker.id, 'b2');
});

test('a failed or empty model reply ends the conversation with no fake line and no retry', async () => {
  let calls = 0;
  const failed = await runConversation({
    agents: speakers,
    callModel: async () => {
      calls += 1;
      if (calls === 1) return { text: 'Hello there.', tokens: 4 };
      throw new Error('model down');
    },
  });
  assert.equal(calls, 2, 'one failed call is not retried');
  assert.equal(failed.lines.length, 1);
  assert.equal(failed.ended, 'error');
  assert.equal(failed.tokens, 4);

  let emptyCalls = 0;
  const empty = await runConversation({
    agents: speakers,
    callModel: async () => { emptyCalls += 1; return { text: '   ', tokens: 99 }; },
  });
  assert.equal(emptyCalls, 1);
  assert.equal(empty.lines.length, 0);
  assert.equal(empty.ended, 'empty');
  assert.equal(empty.tokens, 0, 'unusable reply adds no line and no usage');
});

test('stop before a turn and a stop during a late reply both prevent more lines', async () => {
  let flag = false;
  let calls = 0;
  const before = await runConversation({
    agents: speakers,
    callModel: async () => { calls += 1; return { text: 'Line.' }; },
    shouldStop: () => flag,
  });
  assert.equal(before.ended, 'completed');
  flag = true;
  const stoppedBefore = await runConversation({
    agents: speakers,
    callModel: async () => { calls += 1; return { text: 'Should not happen.' }; },
    shouldStop: () => flag,
  });
  assert.equal(calls, 6, 'the stopped run made no call');
  assert.equal(stoppedBefore.lines.length, 0);
  assert.equal(stoppedBefore.stopped, true);

  let started = false;
  const late = await runConversation({
    agents: speakers,
    callModel: async () => {
      started = true;
      return { text: 'A late reply.' };
    },
    shouldStop: () => started,
  });
  assert.equal(late.lines.length, 0, 'a reply that arrives after the stop is dropped');
  assert.equal(late.stopped, true);
});

test('a malformed reply never leaks HTML and never throws', async () => {
  const result = await runConversation({
    agents: speakers,
    turns: 2,
    callModel: async () => ({ text: '<img onerror=alert(1)> Quiet corner.' }),
  });
  assert.equal(result.lines.length, 2);
  assert.ok(!result.lines[0].text.includes('<'));
  assert.match(result.lines[0].text, /Quiet corner\./);
});

test('the module stays free of imports, tools, runs and storage access', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('./office-life-talk.mjs', import.meta.url)), 'utf8');
  assert.ok(!/\bimport\s/.test(source), 'no imports');
  assert.ok(!/\brequire\s*\(/.test(source), 'no require');
  for (const forbidden of ['startRun', 'finishRun', 'child_process', 'writeFile', 'readFile', 'fetch(', 'connector', 'worker_threads']) {
    assert.ok(!source.includes(forbidden), `source must not mention ${forbidden}`);
  }
});
