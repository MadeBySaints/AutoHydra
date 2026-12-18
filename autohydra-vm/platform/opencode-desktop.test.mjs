import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  OPENCODE_DESKTOP_FEED_URL,
  downloadOpencodeInstaller,
  fetchOpencodeDesktopFeed,
  opencodeCliLatest,
  opencodeDesktopFeedUrl,
  parseOpencodeAppUpdate,
  parseOpencodeDesktopFeed,
  pickOpencodeInstaller,
} from './opencode-desktop.mjs';

const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const sha512 = (buffer) => createHash('sha512').update(buffer).digest('base64');

const FEED = `files:
  - url: https://opencode.ai/files/bin/2.6.3/opencode-desktop-win-arm64.exe
    sha512: Fv/Mte0kJ4T31wBPDZWAnbOVv6utVW5pMOZpBR0nF7bhyeIQAShHEb6dAWl/IpwbLBjFqPoZd5kfzZIPZfXXXA==
    size: 158677896
  - url: https://opencode.ai/files/bin/2.6.3/opencode-desktop-win-x64.exe
    sha512: wtCGLAV0ShY6kT/gmbccZdb4JrbnO5W9vWYTFyV9QlKfp/vZMLBvgGbeVgYzMPoJO6EXuJV6yetYj6qHIlk/Yg==
    size: 169865608
releaseDate: 2026-12-17T20:41:21.000Z
version: 2.6.3
`;

test('app-update.yml parses and drives the feed URL', () => {
  const dir = temp('oc-app-');
  test.after(() => rm(dir));
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'resources', 'app-update.yml'), [
    'provider: "generic"',
    'url: "https://updates.example.com/feed/"',
    'channel: "stable"',
    '',
  ].join('\n'));
  const app = path.join(dir, 'OpenCode.exe');
  assert.deepEqual(parseOpencodeAppUpdate(fs.readFileSync(path.join(dir, 'resources', 'app-update.yml'), 'utf8')), {
    provider: 'generic',
    url: 'https://updates.example.com/feed/',
    channel: 'stable',
  });
  assert.equal(opencodeDesktopFeedUrl(app), 'https://updates.example.com/feed/stable.yml');
  assert.equal(opencodeDesktopFeedUrl(''), `${OPENCODE_DESKTOP_FEED_URL}latest.yml`);
  assert.equal(opencodeDesktopFeedUrl(path.join(dir, 'missing', 'OpenCode.exe')), `${OPENCODE_DESKTOP_FEED_URL}latest.yml`);

  fs.writeFileSync(path.join(dir, 'resources', 'app-update.yml'), 'provider: github\nurl: http://insecure.example/\nchannel: beta\n');
  assert.equal(opencodeDesktopFeedUrl(app), `${OPENCODE_DESKTOP_FEED_URL}latest.yml`, 'non-generic or insecure configs use the official feed');

  // OpenCode 2.6 keeps no resources folder; a root app-update.yml is read too.
  const rootDir = temp('oc-app-root-');
  test.after(() => rm(rootDir));
  fs.writeFileSync(path.join(rootDir, 'app-update.yml'), [
    'provider: generic',
    'url: https://updates.example.com/root/',
    'channel: stable',
    '',
  ].join('\n'));
  assert.equal(opencodeDesktopFeedUrl(path.join(rootDir, 'opencode-desktop.exe')), 'https://updates.example.com/root/stable.yml');
  fs.rmSync(path.join(rootDir, 'app-update.yml'));
  assert.equal(opencodeDesktopFeedUrl(path.join(rootDir, 'opencode-desktop.exe')), `${OPENCODE_DESKTOP_FEED_URL}latest.yml`, 'the 2.6 layout without app-update.yml uses the official feed');
});

test('desktop feed parser reads both installers and rejects incomplete feeds', () => {
  const feed = parseOpencodeDesktopFeed(FEED);
  assert.equal(feed.version, '2.6.3');
  assert.equal(feed.files.length, 2);
  assert.deepEqual(feed.files[0], {
    url: 'https://opencode.ai/files/bin/2.6.3/opencode-desktop-win-arm64.exe',
    sha512: 'Fv/Mte0kJ4T31wBPDZWAnbOVv6utVW5pMOZpBR0nF7bhyeIQAShHEb6dAWl/IpwbLBjFqPoZd5kfzZIPZfXXXA==',
    size: 158677896,
  });
  assert.match(feed.files[1].url, /win-x64\.exe$/);
  assert.equal(feed.files[1].size, 169865608);
  assert.throws(() => parseOpencodeDesktopFeed('files:\n  - url: https://opencode.ai/a.exe\n'), /did not list a version/);
  assert.throws(() => parseOpencodeDesktopFeed('version: 2.6.3\n'), /did not list a version/);
});

test('installer picker chooses the matching Windows architecture and validates the URL', () => {
  const feed = parseOpencodeDesktopFeed(FEED);
  const x64 = pickOpencodeInstaller(feed, { platform: 'win32', arch: 'x64', feedUrl: 'https://opencode.ai/update/api/latest/desktop/opencode/latest.yml' });
  assert.match(x64.url, /win-x64\.exe$/);
  assert.equal(x64.size, 169865608);
  const arm = pickOpencodeInstaller(feed, { platform: 'win32', arch: 'arm64', feedUrl: 'https://opencode.ai/update/api/latest/desktop/opencode/latest.yml' });
  assert.match(arm.url, /win-arm64\.exe$/);
  assert.throws(() => pickOpencodeInstaller(feed, { platform: 'linux', arch: 'x64' }), /Windows only/);
  assert.throws(() => pickOpencodeInstaller({ version: '1.0.0', files: [feed.files[1]] }, { platform: 'win32', arch: 'arm64' }), /no Windows ARM64/);
  assert.throws(() => pickOpencodeInstaller({
    version: '1.0.0',
    files: [{ url: 'http://opencode.ai/win-x64.exe', sha512: 'abc', size: 10 }],
  }, { platform: 'win32', arch: 'x64' }), /must use HTTPS/);
  assert.throws(() => pickOpencodeInstaller({
    version: '1.0.0',
    files: [{ url: 'https://evil.example/win-x64.exe', sha512: 'abc', size: 10 }],
  }, { platform: 'win32', arch: 'x64', feedUrl: 'https://opencode.ai/update/latest.yml' }), /same host/);
  assert.throws(() => pickOpencodeInstaller({
    version: '1.0.0',
    files: [{ url: 'https://opencode.ai/win-x64.exe', sha512: '', size: 10 }],
  }, { platform: 'win32', arch: 'x64' }), /SHA-512/);
  assert.throws(() => pickOpencodeInstaller({
    version: '1.0.0',
    files: [{ url: 'https://opencode.ai/win-x64.exe', sha512: 'abc', size: 0 }],
  }, { platform: 'win32', arch: 'x64' }), /no size/);
});

test('fetchOpencodeDesktopFeed uses the app config and sends a parsed feed', async () => {
  const dir = temp('oc-feed-');
  test.after(() => rm(dir));
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'resources', 'app-update.yml'), 'provider: generic\nurl: https://updates.example.com/feed/\nchannel: latest\n');
  let seen = null;
  const feed = await fetchOpencodeDesktopFeed({
    appPath: path.join(dir, 'OpenCode.exe'),
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return { ok: true, status: 200, text: async () => FEED };
    },
  });
  assert.equal(seen.url, 'https://updates.example.com/feed/latest.yml');
  assert.equal(seen.options.headers['user-agent'], 'AutoHydra');
  assert.equal(feed.version, '2.6.3');
  assert.equal(feed.url, seen.url);
  assert.equal(feed.files.length, 2);
  await assert.rejects(
    () => fetchOpencodeDesktopFeed({ fetchImpl: async () => ({ ok: false, status: 503 }) }),
    /HTTP 503/,
  );
});

function serve(payload, status = 200) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(status, { 'content-length': payload.length });
      res.end(payload);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/opencode-desktop-win-x64.exe` });
    });
  });
}

test('downloader streams, verifies SHA-512 and size, and reports progress', async () => {
  const payload = Buffer.from('tiny-open-code-installer-payload'.repeat(200));
  const { server, url } = await serve(payload);
  const dir = temp('oc-dl-');
  test.after(async () => {
    server.close();
    rm(dir);
  });
  const progress = [];
  const got = await downloadOpencodeInstaller(
    { url, sha512: sha512(payload), size: payload.length },
    { dir, onProgress: (p) => { progress.push(p); if (p.done < 0) throw new Error('bad callback'); } },
  );
  assert.equal(got.dir, dir);
  assert.equal(got.size, payload.length);
  assert.equal(got.sha512, sha512(payload));
  assert.deepEqual(fs.readFileSync(got.file), payload);
  assert.equal(path.extname(got.file), '.exe');
  assert.ok(progress.length >= 2, 'reports start and end');
  assert.equal(progress[0].done, 0);
  assert.equal(progress.at(-1).done, payload.length);

  // A callback that throws must not break the download.
  const again = await downloadOpencodeInstaller(
    { url, sha512: sha512(payload), size: payload.length },
    { dir, onProgress: () => { throw new Error('listener broke'); } },
  );
  assert.equal(again.size, payload.length);
});

test('downloader rejects bad checksum, bad size and HTTP errors without leftovers', async () => {
  const payload = Buffer.from('installer bytes');
  const { server, url } = await serve(payload);
  const notFound = await serve(Buffer.from('missing'), 404);
  const dir = temp('oc-dl-');
  test.after(async () => {
    server.close();
    notFound.server.close();
    rm(dir);
  });

  await assert.rejects(
    () => downloadOpencodeInstaller({ url, sha512: sha512(Buffer.from('other')), size: payload.length }, { dir }),
    /checksum did not match/,
  );
  assert.deepEqual(fs.readdirSync(dir), [], 'failed checksum removes the partial file');

  await assert.rejects(
    () => downloadOpencodeInstaller({ url, sha512: sha512(payload), size: payload.length + 1 }, { dir }),
    /size did not match/,
  );
  assert.deepEqual(fs.readdirSync(dir), [], 'failed size removes the partial file');

  const before = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('autohydra-opencode-')).length;
  await assert.rejects(
    () => downloadOpencodeInstaller({ url, sha512: sha512(payload), size: payload.length + 5 }),
    /size did not match/,
  );
  const after = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('autohydra-opencode-')).length;
  assert.equal(after, before, 'a temp dir created by the downloader is removed on failure');

  await assert.rejects(
    () => downloadOpencodeInstaller({ url: notFound.url, sha512: sha512(payload), size: payload.length }, { dir }),
    /HTTP 404/,
  );
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('opencodeCliLatest reads the npm latest version and rejects bad answers', async () => {
  let seen = null;
  const version = await opencodeCliLatest({
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return { ok: true, status: 200, json: async () => ({ version: '2.6.3' }) };
    },
  });
  assert.equal(version, '2.6.3');
  assert.equal(seen.url, 'https://registry.npmjs.org/@opencode/cli/latest');
  assert.equal(seen.options.headers.accept, 'application/json');
  await assert.rejects(
    () => opencodeCliLatest({ fetchImpl: async () => ({ ok: false, status: 500 }) }),
    /HTTP 500/,
  );
  await assert.rejects(
    () => opencodeCliLatest({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) }),
    /did not list a version/,
  );
});
