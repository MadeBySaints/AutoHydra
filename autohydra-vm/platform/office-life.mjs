/** Small per-office Watch state: summoned agent ids and their map cells. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const OFFICE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const MAX_SUMMONED = 64;
const MAX_IDEAS = 50;
const ideaText = (value, max, field) => {
  if (typeof value !== 'string') fail(`Idea ${field} must be text.`);
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || text.length > max) fail(`Idea ${field} must be 1 to ${max} characters.`);
  return text;
};
const empty = (officeId) => ({
  version: 2, officeId, summoned: [], positions: {}, sprites: {},
  settings: { ideasEnabled: false }, ideas: [], updatedAt: '',
});

export function createOfficeLifeStore({ dir, officeExists, knownSprite = () => false }) {
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true });
  const fileFor = (officeId) => {
    if (!OFFICE_ID.test(String(officeId || ''))) fail('Office not found.', 404);
    return path.join(root, `${officeId}.json`);
  };
  const assertOffice = (id) => { if (!officeExists(id)) fail('Office not found.', 404); };

  function normalize(officeId, body, allowedAgents, { strict = true, preservedIdeas } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Watch state must be an object.');
    if (!Array.isArray(body.summoned) || body.summoned.length > MAX_SUMMONED) fail(`Watch can show up to ${MAX_SUMMONED} agents.`);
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
        if (strict) fail(`Character assigned to ${id} is not a Mini Characters model.`);
        continue;
      }
      sprites[id] = asset;
    }
    const settingsInput = body.settings === undefined ? {} : body.settings;
    if (!settingsInput || typeof settingsInput !== 'object' || Array.isArray(settingsInput)) fail('Watch settings must be an object.');
    for (const field of ['ideasEnabled']) {
      if (settingsInput[field] !== undefined && typeof settingsInput[field] !== 'boolean') fail(`Watch setting ${field} must be true or false.`);
    }
    const settings = { ideasEnabled: settingsInput.ideasEnabled === true };
    const sourceIdeas = preservedIdeas ?? body.ideas ?? [];
    if (!Array.isArray(sourceIdeas) || sourceIdeas.length > MAX_IDEAS) fail(`Watch can keep up to ${MAX_IDEAS} ideas per office.`);
    const seenIdeas = new Set();
    const ideas = sourceIdeas.map((idea, index) => {
      if (!idea || typeof idea !== 'object' || Array.isArray(idea)) fail(`Idea ${index + 1} must be an object.`);
      if (typeof idea.id !== 'string' || !AGENT_ID.test(idea.id) || seenIdeas.has(idea.id)) fail(`Idea ${index + 1} has an invalid id.`);
      seenIdeas.add(idea.id);
      if (!['pending', 'accepted', 'dismissed'].includes(idea.status)) fail(`Idea ${index + 1} has an invalid status.`);
      if (idea.source !== 'local-model') fail(`Idea ${index + 1} has an invalid source.`);
      if (!Array.isArray(idea.participantIds) || idea.participantIds.length < 1 || idea.participantIds.length > 12) fail(`Idea ${index + 1} must name 1 to 12 participants.`);
      const participantIds = [...new Set(idea.participantIds)];
      if (participantIds.some((id) => typeof id !== 'string' || !summoned.includes(id) || !allowed.has(id))) {
        if (strict) fail(`Idea ${index + 1} participants must be summoned agents in this office.`);
      }
      const safeParticipants = participantIds.filter((id) => summoned.includes(id) && allowed.has(id));
      if (!safeParticipants.length) return null;
      if (typeof idea.createdAt !== 'string' || !Number.isFinite(Date.parse(idea.createdAt))) fail(`Idea ${index + 1} has an invalid createdAt.`);
      return {
        id: idea.id,
        createdAt: idea.createdAt,
        project: ideaText(idea.project, 120, 'project'),
        title: ideaText(idea.title, 120, 'title'),
        summary: ideaText(idea.summary, 1200, 'summary'),
        participantIds: safeParticipants,
        source: 'local-model',
        status: idea.status,
      };
    }).filter(Boolean);
    return { version: 2, officeId, summoned, positions, sprites, settings, ideas, updatedAt: new Date().toISOString() };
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

  function write(officeId, body, allowedAgents, ideas) {
    const life = normalize(officeId, body, allowedAgents, { preservedIdeas: ideas });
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

  function save(officeId, body, allowedAgents) {
    assertOffice(officeId);
    const existing = fs.existsSync(fileFor(officeId)) ? read(officeId, allowedAgents).life : empty(officeId);
    const merged = { ...body, settings: body.settings === undefined ? existing.settings : body.settings };
    // Ideas are server-owned proposals. A client may change preferences or
    // placements, but it cannot inject or overwrite the review queue.
    return write(officeId, merged, allowedAgents, existing.ideas);
  }

  function addIdea(officeId, proposal, allowedAgents) {
    assertOffice(officeId);
    const life = read(officeId, allowedAgents).life;
    if (!life.settings.ideasEnabled) fail('Enable Agent Life ideas before adding proposals.', 409);
    if (life.ideas.length >= MAX_IDEAS) fail(`The office idea queue is full (${MAX_IDEAS}).`, 409);
    if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) fail('Idea proposal must be an object.');
    if (!Array.isArray(proposal.participantIds) || proposal.participantIds.length < 1 || proposal.participantIds.length > 12) fail('Idea participants must be an array of 1 to 12 summoned agents.');
    const allowed = allowedAgents instanceof Set ? allowedAgents : new Set(allowedAgents || []);
    const participantIds = [...new Set(proposal.participantIds)];
    if (participantIds.some((id) => typeof id !== 'string' || !allowed.has(id) || !life.summoned.includes(id))) {
      fail('Idea participants must be summoned agents in this office.');
    }
    const createdAt = new Date().toISOString();
    const idea = {
      id: randomUUID().replace(/-/g, '').slice(0, 32),
      createdAt,
      project: ideaText(proposal.project, 120, 'project'),
      title: ideaText(proposal.title, 120, 'title'),
      summary: ideaText(proposal.summary, 1200, 'summary'),
      participantIds,
      source: 'local-model',
      status: 'pending',
    };
    life.ideas.push(idea);
    const saved = write(officeId, life, allowedAgents, life.ideas).life;
    return { life: saved, idea: saved.ideas.find((row) => row.id === idea.id) };
  }

  function resolveIdea(officeId, ideaId, action, allowedAgents) {
    assertOffice(officeId);
    if (!['accept', 'dismiss'].includes(action)) fail('Idea action must be accept or dismiss.');
    const life = read(officeId, allowedAgents).life;
    const idea = life.ideas.find((row) => row.id === ideaId);
    if (!idea) fail('Idea not found.', 404);
    idea.status = action === 'accept' ? 'accepted' : 'dismissed';
    const saved = write(officeId, life, allowedAgents, life.ideas).life;
    return { life: saved, idea: saved.ideas.find((row) => row.id === ideaId) };
  }

  function clearIdeas(officeId, allowedAgents) {
    assertOffice(officeId);
    const life = read(officeId, allowedAgents).life;
    life.ideas = [];
    return { life: write(officeId, life, allowedAgents, []).life };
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

  return { read, save, addIdea, resolveIdea, clearIdeas, remove, prune };
}
