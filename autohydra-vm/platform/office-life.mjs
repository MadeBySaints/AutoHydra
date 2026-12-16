/** Small per-office Watch state: summoned agent ids and their map cells. */
import fs from 'node:fs';
import path from 'node:path';

const OFFICE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const empty = (officeId) => ({ version: 1, officeId, summoned: [], positions: {}, sprites: {}, updatedAt: '' });

export function createOfficeLifeStore({ dir, officeExists, knownSprite = () => false }) {
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true });
  const fileFor = (officeId) => {
    if (!OFFICE_ID.test(String(officeId || ''))) fail('Office not found.', 404);
    return path.join(root, `${officeId}.json`);
  };
  const assertOffice = (id) => { if (!officeExists(id)) fail('Office not found.', 404); };

  function normalize(officeId, body, allowedAgents, { strict = true } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Watch state must be an object.');
    if (!Array.isArray(body.summoned) || body.summoned.length > 12) fail('Watch can show up to 12 agents.');
    if (!body.positions || typeof body.positions !== 'object' || Array.isArray(body.positions)) fail('Watch positions must be an object.');
    const allowed = allowedAgents instanceof Set ? allowedAgents : new Set(allowedAgents || []);
    const unique = [...new Set(body.summoned)];
    if (unique.some((id) => typeof id !== 'string' || !AGENT_ID.test(id))) fail('Watch has an invalid agent id.');
    if (strict && unique.some((id) => !allowed.has(id))) fail('Every summoned agent must belong to this office.');
    const summoned = unique.filter((id) => allowed.has(id));
    const positions = {};
    for (const [id, point] of Object.entries(body.positions)) {
      if (!summoned.includes(id)) continue;
      if (!point || !Number.isInteger(point.u) || !Number.isInteger(point.v) || point.u < 0 || point.u > 95 || point.v < 0 || point.v > 95) {
        fail(`Position for ${id} must be a map cell from 0 to 95.`);
      }
      positions[id] = { u: point.u, v: point.v };
    }
    const sprites = {};
    if (body.sprites !== undefined && (!body.sprites || typeof body.sprites !== 'object' || Array.isArray(body.sprites))) fail('Watch sprites must be an object.');
    for (const [id, asset] of Object.entries(body.sprites || {})) {
      if (!summoned.includes(id)) continue;
      if (typeof asset !== 'string' || !knownSprite(asset)) {
        if (strict) fail(`Sprite assigned to ${id} is not a top-down Office asset.`);
        continue;
      }
      sprites[id] = asset;
    }
    return { version: 1, officeId, summoned, positions, sprites, updatedAt: new Date().toISOString() };
  }

  function read(officeId, allowedAgents) {
    assertOffice(officeId);
    const file = fileFor(officeId);
    if (!fs.existsSync(file)) return { life: empty(officeId), exists: false };
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
      const kept = `${file}.corrupt-${Date.now()}`;
      try { fs.copyFileSync(file, kept); } catch { /* preserve the original on disk */ }
      fail(`Watch state is unreadable${fs.existsSync(kept) ? `; a copy was kept as ${path.basename(kept)}` : ''}.`, 500);
    }
    const life = normalize(officeId, parsed, allowedAgents, { strict: false });
    life.updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '';
    return { life, exists: true };
  }

  function save(officeId, body, allowedAgents) {
    assertOffice(officeId);
    const life = normalize(officeId, body, allowedAgents);
    const file = fileFor(officeId);
    const temp = `${file}.tmp`;
    try {
      fs.writeFileSync(temp, `${JSON.stringify(life, null, 2)}\n`);
      if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, `${file}.prev`); } catch { /* previous data is optional */ }
      }
      fs.renameSync(temp, file);
    } catch (error) {
      try { fs.unlinkSync(temp); } catch { /* no temporary file to remove */ }
      throw error;
    }
    return { life };
  }

  function remove(officeId) {
    const file = fileFor(officeId);
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { ok: true };
  }

  function prune() {
    let removed = 0;
    for (const name of fs.readdirSync(root)) {
      const match = name.match(/^([A-Za-z0-9_-]{1,80})\.json$/);
      if (match && !officeExists(match[1])) {
        try { fs.unlinkSync(path.join(root, name)); removed += 1; } catch { /* retry on next boot */ }
      }
    }
    return removed;
  }

  return { read, save, remove, prune };
}
