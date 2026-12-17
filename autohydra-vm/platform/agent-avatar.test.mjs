import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agentBackup, parseAgentBackup } from './agent-backup.mjs';
import { createAssetCatalogue, isCharacterPiece } from './office-assets.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const knight = 'mini-characters/character-knight';

test('avatar: a character is any catalogue model named or marked as one, from any pack', () => {
  const pieces = createAssetCatalogue().catalogue().pieces;
  const characters = pieces.filter((piece) => piece.character);
  assert.ok(new Set(characters.map((piece) => piece.pack)).size > 2);
  assert.ok(characters.some((piece) => piece.id === 'mini-shop/character-employee'));
  assert.ok(characters.every((piece) => piece.model));
  assert.equal(isCharacterPiece({ name: 'barista', model: 'x.glb', character: true }), true);
  assert.equal(isCharacterPiece({ name: 'character-flat' }), false);
  assert.equal(isCharacterPiece({ name: 'table', model: 'x.glb' }), false);
});

test('avatar: travels in an agent backup, and an unknown id is dropped with a warning', () => {
  const agent = { name: 'Ada', provider: 'local', model: 'm', scope: 'machine', instructions: '', memory: '', avatar: knight };
  const backup = agentBackup([agent]);
  assert.equal(backup.agents[0].avatar, knight);
  const knownAvatar = (id) => id === knight;
  assert.equal(parseAgentBackup(backup, { knownAvatar }).agents[0].avatar, knight);
  const missing = parseAgentBackup({ agents: [{ ...backup.agents[0], avatar: 'gone/character-x' }] }, { knownAvatar });
  assert.equal(missing.agents[0].avatar, '');
  assert.match(missing.warnings.join(' '), /without its 3D character/);
  assert.throws(() => parseAgentBackup({ agents: [{ ...backup.agents[0], avatar: { id: 1 } }] }), /avatar/);
  assert.throws(() => parseAgentBackup({ agents: [{ ...backup.agents[0], avatar: 'not an id' }] }), /avatar/);
  const { avatar, ...older } = backup.agents[0];
  assert.equal(parseAgentBackup({ agents: [older] }).agents[0].avatar, '');
});

test('avatar: the agent route validates, keeps and persists the choice', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-avatar-'));
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const auth = path.join(dir, 'auth.json');
  const token = 'a'.repeat(48);
  fs.writeFileSync(auth, JSON.stringify({ ui: token, vm: 'b'.repeat(48) }));
  let child = null;
  const stop = async () => {
    if (!child || child.exitCode !== null) return;
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await gone;
  };
  t.after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `autohydra_ui=${token}`, origin: `http://127.0.0.1:${port}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  const start = async () => {
    child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
      env: { ...process.env, PLATFORM_PORT: String(port), PLATFORM_DATA: path.join(dir, 'data'), PLATFORM_NO_VM: '1', PLATFORM_DISABLE_SCHEDULER: '1', PLATFORM_AUTOSTART_DOCKER: '0', VM_API_URL: 'http://127.0.0.1:1', AUTOHYDRA_AUTH_FILE: auth },
      stdio: 'ignore',
    });
    for (let i = 0; i < 100; i += 1) {
      try { if ((await call('GET', '/api/agents')).status === 200) return; } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error('server did not start');
  };
  await start();
  const made = await call('POST', '/api/agents', { name: 'Knight', provider: 'local', model: 'm', scope: 'machine', avatar: knight });
  assert.equal(made.status, 201);
  assert.equal(made.json.agent.avatar, knight);
  const route = `/api/agents/${made.json.agent.id}`;
  for (const bad of ['nope/character-nope', 'mini-shop/not-a-piece', '../../etc']) {
    assert.equal((await call('PATCH', route, { avatar: bad })).status, 400, bad);
  }
  assert.equal((await call('PATCH', route, { name: 'Sir' })).json.agent.avatar, knight, 'an unrelated edit keeps it');
  assert.equal((await call('PATCH', route, { avatar: 'auto' })).json.agent.avatar, 'auto');
  assert.equal((await call('PATCH', route, { avatar: 'graveyard-kit/character-ghost' })).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 800));
  await stop();
  await start();
  const kept = (await call('GET', '/api/agents')).json.agents.find((row) => row.name === 'Sir');
  assert.equal(kept.avatar, 'graveyard-kit/character-ghost');
  const exported = await call('GET', '/api/export/agents');
  assert.equal(exported.json.agents[0].avatar, 'graveyard-kit/character-ghost');
});
