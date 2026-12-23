import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { closeAction, normalizeSettings, notificationsFor, pickFreePort, safeText } from '../desktop/shell-logic.mjs';

const loaded = { quitting: false, closeToTray: true, trayReady: true, dashboardLoaded: true };
const hidden = { windowVisible: false };

test('closing hides to the tray only when that is safe and wanted', () => {
  assert.equal(closeAction(loaded), 'hide');
  assert.equal(closeAction({ ...loaded, quitting: true }), 'close');
  assert.equal(closeAction({ ...loaded, closeToTray: false }), 'close');
  assert.equal(closeAction({ ...loaded, trayReady: false }), 'close');
  assert.equal(closeAction({ ...loaded, dashboardLoaded: false }), 'close');
});

test('shell settings default on and ignore anything that is not a known boolean', () => {
  assert.deepEqual(normalizeSettings(null), { closeToTray: true, notifications: true, trayHintShown: false });
  assert.deepEqual(normalizeSettings({ closeToTray: false, notifications: 'no', extra: 1 }),
    { closeToTray: false, notifications: true, trayHintShown: false });
});

test('a pending approval is announced once, and a later one on the same run again', () => {
  const run = { id: 'r1', taskName: 'Invoices', agentName: 'Ada', status: 'waiting_approval', pendingApproval: { id: 'a1', kind: 'connector', tool: 'custom_shop_write' } };
  const first = notificationsFor(null, [run], hidden);
  assert.equal(first.notices.length, 1);
  assert.equal(first.notices[0].runId, 'r1');
  assert.equal(first.notices[0].title, 'Ada needs your approval');
  assert.match(first.notices[0].body, /Invoices: use custom shop write/);
  const again = notificationsFor(first.seen, [run], hidden);
  assert.equal(again.notices.length, 0);
  const next = notificationsFor(again.seen, [{ ...run, pendingApproval: { id: 'a2', kind: 'command' } }], hidden);
  assert.equal(next.notices.length, 1);
});

test('an approval never carries the command or the path', () => {
  const run = { id: 'r', taskName: 't', status: 'waiting_approval', pendingApproval: { id: 'a', kind: 'command', command: 'curl -u admin:hunter2 x', path: 'C:\\private' } };
  const text = JSON.stringify(notificationsFor(null, [run], hidden).notices);
  assert.doesNotMatch(text, /hunter2|curl|private/);
});

test('a question is announced with its text', () => {
  const run = { id: 'r2', taskName: 'Report', agentName: '', status: 'awaiting_input', pendingQuestion: { id: 'q1', question: 'Which month should I use?' } };
  const { notices } = notificationsFor(new Set(), [run], hidden);
  assert.equal(notices[0].title, 'Report has a question');
  assert.equal(notices[0].body, 'Which month should I use?');
});

test('runs that need nothing are silent', () => {
  const runs = ['running', 'queued', 'completed', 'cancelled', 'capped'].map((status, i) => ({ id: `x${i}`, status, trigger: 'schedule' }));
  assert.deepEqual(notificationsFor(new Set(), runs, hidden).notices, []);
});

test('failures are announced for background runs, not for history or a watched manual run', () => {
  const failed = (trigger) => [{ id: 'f', taskName: 'Nightly', status: 'failed', trigger }];
  assert.equal(notificationsFor(null, failed('schedule'), hidden).notices.length, 0);
  for (const trigger of ['schedule', 'chain', 'telegram', 'cli']) {
    assert.equal(notificationsFor(new Set(), failed(trigger), { windowVisible: true }).notices.length, 1, trigger);
  }
  assert.equal(notificationsFor(new Set(), failed('manual'), { windowVisible: true }).notices.length, 0);
  assert.equal(notificationsFor(new Set(), failed('manual'), hidden).notices.length, 1);
  // Seen while the window was open, so hiding it later does not bring it back.
  const watched = notificationsFor(new Set(), failed('manual'), { windowVisible: true });
  assert.equal(notificationsFor(watched.seen, failed('manual'), hidden).notices.length, 0);
});

test('a task that keeps failing is announced once, then after an hour or after a success', () => {
  const throttle = new Map();
  const hour = 3600000;
  const fail = (id) => ({ id, taskId: 't1', taskName: 'Nightly', status: 'failed', trigger: 'schedule' });
  let seen = new Set();
  const poll = (runs, now) => {
    const result = notificationsFor(seen, runs, { ...hidden, throttle, now });
    seen = result.seen;
    return result.notices.length;
  };
  assert.equal(poll([fail('f1')], 1000), 1);
  assert.equal(poll([fail('f2'), fail('f1')], 2000), 0);
  assert.equal(poll([fail('f3'), fail('f2'), fail('f1')], 1000 + hour), 1);
  const ok = { id: 'ok', taskId: 't1', status: 'completed', endedAt: new Date(2000 + hour).toISOString() };
  assert.equal(poll([ok, fail('f3')], 3000 + hour), 0);
  assert.equal(poll([fail('f4'), ok, fail('f3')], 4000 + hour), 1);
  assert.equal(poll([{ ...fail('other'), taskId: 't2' }], 5000 + hour), 1);
});

test('the error text of a failed run is not shown', () => {
  const run = { id: 'f', taskName: 'Nightly', status: 'failed', trigger: 'schedule', error: '401 from api with hunter2' };
  assert.doesNotMatch(JSON.stringify(notificationsFor(new Set(), [run], hidden).notices), /hunter2/);
});

test('pickFreePort keeps a free preference and moves to a free port when it is busy', async () => {
  const blocker = await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolve(probe));
  });
  const busy = blocker.address().port;
  try {
    const picked = await pickFreePort(busy);
    assert.notEqual(picked, busy, 'a busy preferred port is never chosen');
    const avoided = await pickFreePort(picked, { avoid: [picked] });
    assert.notEqual(avoided, picked, 'the platform never takes the VM port');
    await new Promise((resolve) => blocker.close(resolve));
    assert.equal(await pickFreePort(busy), busy, 'the preferred port is kept when it is free');
  } finally {
    if (blocker.listening) await new Promise((resolve) => blocker.close(resolve));
  }
});

test('safeText masks credential shapes and shortens', () => {
  assert.doesNotMatch(safeText('use sk-ant-REDACTED now'), /abcdefgh/);
  assert.doesNotMatch(safeText('Authorization: Bearer abc123'), /abc123/);
  assert.doesNotMatch(safeText('the password is hunter2'), /hunter2/);
  assert.doesNotMatch(safeText('open postgres://me:pw@db/x'), /me:pw/);
  assert.doesNotMatch(safeText('value 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'), /9f8a7b/);
  assert.equal(safeText('a'.repeat(10), 5), 'aaaa…');
  assert.equal(safeText('Which month\nshould I use?'), 'Which month should I use?');
});
