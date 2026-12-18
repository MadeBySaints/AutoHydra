import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OLLAMA_SILENT_ARGS,
  downloadOllamaInstaller,
  elevatedInstallerScript,
  fetchOllamaUpdate,
  ollamaUpdateChoice,
  ollamaUpdateVersion,
  ollamaVerifyScript,
  runOllamaOfficialUpdate,
  stagedOllamaInstallers,
} from './ollama-update.mjs';

const FEED = {
  current: false,
  version: '0.40.24',
  url: 'https://github.com/ollama/ollama/releases/download/v0.40.24/OllamaSetup.exe',
};
const fastSleep = () => new Promise((resolve) => setTimeout(resolve, 2));

function makeTemp(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  test.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function stageInstaller(root) {
  const dir = path.join(root, 'Ollama', 'updates_v2', 'hash123');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'OllamaSetup.exe');
  fs.writeFileSync(file, 'installer');
  return { dir, file };
}

test('ollama update: feed finds the official installer and rejects other hosts', async () => {
  assert.equal(ollamaUpdateVersion('https://github.com/ollama/ollama/releases/download/v0.40.24/OllamaSetup.exe'), '0.40.24');
  assert.equal(ollamaUpdateVersion('https://example.com/ollama/ollama/releases/download/v0.40.24/OllamaSetup.exe'), '');
  assert.equal(ollamaUpdateVersion('https://github.com/ollama/ollama/releases/download/v0.40.24/Other.exe'), '');

  let asked = '';
  const got = await fetchOllamaUpdate({
    version: '0.40.23',
    platform: 'win32',
    arch: 'x64',
    fetchImpl: async (url) => {
      asked = String(url);
      return new Response(JSON.stringify({
        url: 'https://github.com/ollama/ollama/releases/download/v0.40.24/OllamaSetup.exe',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(got.current, false);
  assert.equal(got.version, '0.40.24');
  assert.match(asked, /os=windows/);
  assert.match(asked, /arch=amd64/);
  assert.match(asked, /version=0\.40\.23/);

  const current = await fetchOllamaUpdate({
    version: '0.40.24',
    fetchImpl: async () => new Response(null, { status: 204 }),
  });
  assert.deepEqual(current, { current: true, version: '0.40.24', url: '' });

  await assert.rejects(
    () => fetchOllamaUpdate({
      version: '0.40.23',
      fetchImpl: async () => new Response(JSON.stringify({ url: 'https://evil.example/OllamaSetup.exe' }), { status: 200 }),
    }),
    /Windows installer/,
  );
  await assert.rejects(
    () => fetchOllamaUpdate({
      version: '0.40.23',
      fetchImpl: async () => new Response('', { status: 503 }),
    }),
    /HTTP 503/,
  );
});

test('ollama update: route uses winget unless Ollama feed is ahead', () => {
  assert.deepEqual(
    ollamaUpdateChoice({ installedVersion: '0.40.23', wingetVersion: '0.40.23', wingetLatest: '', officialLatest: '0.40.24' }),
    { latest: '0.40.24', updateAvailable: true, updateRoute: 'official' },
    'winget has no upgrade, so the official installer updates the same copy',
  );
  assert.deepEqual(
    ollamaUpdateChoice({ installedVersion: '0.40.23', wingetVersion: '0.40.23', wingetLatest: '0.40.24', officialLatest: '0.40.24' }),
    { latest: '0.40.24', updateAvailable: true, updateRoute: 'winget' },
  );
  assert.deepEqual(
    ollamaUpdateChoice({ installedVersion: '0.40.23', wingetVersion: '0.40.23', wingetLatest: '0.40.24', officialLatest: '0.40.25' }),
    { latest: '0.40.25', updateAvailable: true, updateRoute: 'official' },
    'an official build newer than winget skips the lagging manifest',
  );
  assert.deepEqual(
    ollamaUpdateChoice({ installedVersion: '0.40.23', wingetVersion: '0.40.23', wingetLatest: '0.40.24', officialLatest: '' }),
    { latest: '0.40.24', updateAvailable: true, updateRoute: 'winget' },
    'winget still updates when the official feed cannot be read',
  );
  assert.deepEqual(
    ollamaUpdateChoice({ installedVersion: '0.40.24', wingetVersion: '0.40.23', wingetLatest: '', officialLatest: '0.40.24' }),
    { latest: '0.40.24', updateAvailable: false, updateRoute: 'winget' },
  );
});

test('ollama update: verification and elevation scripts quote paths', () => {
  const verify = ollamaVerifyScript("C:\\Temp\\O'Brien\\OllamaSetup.exe", '0.40.24');
  assert.match(verify, /Get-AuthenticodeSignature/);
  assert.ok(verify.includes('-notmatch'));
  assert.ok(verify.includes('O=Ollama Inc'));
  assert.ok(verify.includes("C:\\Temp\\O''Brien\\OllamaSetup.exe"));
  assert.match(verify, /\$expected = '0\.40\.24'/);
  const elevated = elevatedInstallerScript('C:\\Temp\\Ollama Setup.exe');
  assert.match(elevated, /Start-Process/);
  assert.match(elevated, /-Verb RunAs/);
  assert.match(elevated, /Ollama Setup\.exe/);
  assert.ok(OLLAMA_SILENT_ARGS.includes('/VERYSILENT'));
  assert.ok(OLLAMA_SILENT_ARGS.includes('/FORCECLOSEAPPLICATIONS'));
  assert.ok(elevated.includes("'/VERYSILENT'"));
});

test('ollama update: installer downloads stream the official installer', async () => {
  const dir = makeTemp('ollama-dl-test-');
  const payload = new Uint8Array(1024);
  payload[0] = 77;
  payload[1023] = 99;
  const progress = [];
  const got = await downloadOllamaInstaller(
    { url: FEED.url, version: '0.40.24' },
    {
      dir,
      onProgress: (p) => progress.push(p.done),
      fetchImpl: async () => new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } }),
    },
  );
  assert.equal(fs.statSync(got.file).size, payload.length);
  assert.equal(fs.readFileSync(got.file)[0], 77);
  assert.ok(progress.includes(payload.length));
  await assert.rejects(
    () => downloadOllamaInstaller({ url: 'https://example.com/OllamaSetup.exe' }, { dir }),
    /official Ollama setup/,
  );
});

test('ollama update: staged installers are found under the Ollama update stage', () => {
  const root = makeTemp('ollama-stage-');
  const { file } = stageInstaller(root);
  fs.writeFileSync(path.join(path.dirname(file), 'notes.txt'), 'x');
  assert.deepEqual(stagedOllamaInstallers({ localAppData: root }), [file]);
});

test('ollama update: reuses a verified staged installer once, cleans staging and waits for the new build', async () => {
  const root = makeTemp('ollama-upd-a-');
  const tempRoot = path.join(root, 'temp');
  fs.mkdirSync(tempRoot);
  const { dir, file } = stageInstaller(root);
  const stages = [];
  let verifies = 0;
  let installs = 0;
  let downloaded = 0;
  let stagedEmptyDuringInstall = false;
  const result = await runOllamaOfficialUpdate({
    previousVersion: '0.40.23',
    feed: FEED,
    wasRunning: true,
    exePath: 'D:/Ollama/ollama.exe',
    tempRoot,
    sleep: fastSleep,
    setStage: (stage) => stages.push(stage),
    staged: () => stagedOllamaInstallers({ localAppData: root }),
    verifyInstaller: async (candidate, expected) => {
      verifies += 1;
      assert.equal(candidate, file);
      assert.equal(expected, '0.40.24');
      return { code: 0, stdout: 'ok 0.40.24', stderr: '' };
    },
    download: async () => {
      downloaded += 1;
      throw new Error('should not download');
    },
    installDirect: async (installer, args) => {
      installs += 1;
      assert.deepEqual(args, OLLAMA_SILENT_ARGS);
      assert.equal(path.basename(installer), 'OllamaSetup.exe');
      stagedEmptyDuringInstall = stagedOllamaInstallers({ localAppData: root }).length === 0;
      return { code: 0, stdout: '', stderr: '' };
    },
    installElevated: async () => {
      throw new Error('should not need elevation');
    },
    readExeVersion: async () => '0.40.24',
    apiVersion: async () => '0.40.24',
  });
  assert.equal(result.newVersion, '0.40.24');
  assert.equal(result.warning, '');
  assert.equal(verifies, 1, 'a verified staged installer is not verified twice');
  assert.equal(installs, 1);
  assert.equal(downloaded, 0);
  assert.ok(stagedEmptyDuringInstall, 'the staged installer is moved out of Ollama staging before install');
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(fs.readdirSync(tempRoot), [], 'the temp installer folder is cleaned');
  assert.ok(stages.includes('installing'));
});

test('ollama update: a failed install restores the staged update and reports a dismissed prompt', async () => {
  const root = makeTemp('ollama-upd-b-');
  const tempRoot = path.join(root, 'temp');
  fs.mkdirSync(tempRoot);
  const { file } = stageInstaller(root);
  let elevated = 0;
  await assert.rejects(
    () => runOllamaOfficialUpdate({
      previousVersion: '0.40.23',
      feed: FEED,
      tempRoot,
      sleep: fastSleep,
      staged: () => stagedOllamaInstallers({ localAppData: root }),
      verifyInstaller: async () => ({ code: 0, stdout: 'ok 0.40.24', stderr: '' }),
      download: async () => {
        throw new Error('should not download');
      },
      installDirect: async () => ({ code: 1, stdout: '', stderr: 'access denied' }),
      installElevated: async () => {
        elevated += 1;
        return { code: 1, stdout: '', stderr: 'The operation was canceled by the user.' };
      },
      readExeVersion: async () => '0.40.23',
      apiVersion: async () => '0.40.23',
    }),
    (error) => error.status === 502 && /You dismissed the Windows permission prompt/.test(error.message),
  );
  assert.equal(elevated, 1);
  assert.equal(fs.existsSync(file), true, 'the staged installer is returned to Ollama staging');
  assert.deepEqual(fs.readdirSync(tempRoot), []);
});

test('ollama update: elevated retry lands the build and a failed restart becomes a warning', async () => {
  const root = makeTemp('ollama-upd-c-');
  const tempRoot = path.join(root, 'temp');
  fs.mkdirSync(tempRoot);
  const job = { percent: null, done: 0, total: 0 };
  const tracker = { job, touch: () => {} };
  let disk = '0.40.23';
  let restarted = 0;
  let progressSeen = null;
  const result = await runOllamaOfficialUpdate({
    previousVersion: '0.40.23',
    feed: FEED,
    wasRunning: true,
    tempRoot,
    tracker,
    sleep: fastSleep,
    timeouts: { landed: 25, elevatedLanded: 25, api: 12, apiAfterRestart: 12 },
    staged: () => [],
    verifyInstaller: async () => ({ code: 0, stdout: 'ok 0.40.24', stderr: '' }),
    download: async (_feed, { dir, onProgress }) => {
      const file = path.join(dir, 'OllamaSetup.exe');
      fs.writeFileSync(file, 'installer');
      onProgress({ done: 512, total: 1024 });
      progressSeen = { ...job };
      return { file, dir };
    },
    installDirect: async () => ({ code: 1, stdout: '', stderr: 'needs permission' }),
    installElevated: async () => {
      disk = '0.40.24';
      return { code: 0, stdout: '', stderr: '' };
    },
    readExeVersion: async () => disk,
    apiVersion: async () => '',
    restartOllama: async () => {
      restarted += 1;
      throw new Error('wait for the model download to finish');
    },
  });
  assert.equal(result.newVersion, '0.40.24');
  assert.match(result.warning, /Ollama did not restart automatically: wait for the model download to finish/);
  assert.equal(restarted, 1);
  assert.deepEqual(progressSeen, { percent: 50, done: 512, total: 1024 });
  assert.equal(job.percent, null, 'the download bar resets when the install begins');
  assert.deepEqual(fs.readdirSync(tempRoot), []);
});

test('ollama update: an installer that fails verification never runs', async () => {
  const root = makeTemp('ollama-upd-d-');
  const tempRoot = path.join(root, 'temp');
  fs.mkdirSync(tempRoot);
  let installs = 0;
  await assert.rejects(
    () => runOllamaOfficialUpdate({
      previousVersion: '0.40.23',
      feed: FEED,
      tempRoot,
      sleep: fastSleep,
      staged: () => [],
      verifyInstaller: async () => ({ code: 2, stdout: 'signature NotSigned', stderr: '' }),
      download: async (_feed, { dir }) => {
        const file = path.join(dir, 'OllamaSetup.exe');
        fs.writeFileSync(file, 'bad');
        return { file, dir };
      },
      installDirect: async () => {
        installs += 1;
        return { code: 0 };
      },
      installElevated: async () => {
        installs += 1;
        return { code: 0 };
      },
    }),
    (error) => error.status === 502 && /failed verification \(signature NotSigned\)/.test(error.message),
  );
  assert.equal(installs, 0);
  assert.deepEqual(fs.readdirSync(tempRoot), []);
});

test('ollama update: an active local run stops the install and restores staging', async () => {
  const root = makeTemp('ollama-upd-e-');
  const tempRoot = path.join(root, 'temp');
  fs.mkdirSync(tempRoot);
  const { file } = stageInstaller(root);
  let installs = 0;
  await assert.rejects(
    () => runOllamaOfficialUpdate({
      previousVersion: '0.40.23',
      feed: FEED,
      tempRoot,
      sleep: fastSleep,
      staged: () => stagedOllamaInstallers({ localAppData: root }),
      verifyInstaller: async () => ({ code: 0, stdout: 'ok 0.40.24', stderr: '' }),
      installDirect: async () => {
        installs += 1;
        return { code: 0 };
      },
      installElevated: async () => ({ code: 0 }),
      checkBusy: async () => 'A local run is active. Update Ollama after it finishes.',
    }),
    (error) => error.status === 409 && /A local run is active/.test(error.message),
  );
  assert.equal(installs, 0);
  assert.equal(fs.existsSync(file), true, 'the staged installer is returned when the update is refused');
  assert.deepEqual(fs.readdirSync(tempRoot), []);
});

test('ollama update: a stopped Ollama does not wait for its API after the install', async () => {
  const root = makeTemp('ollama-upd-g-');
  const tempRoot = path.join(root, 'temp');
  fs.mkdirSync(tempRoot);
  let apiCalls = 0;
  const result = await runOllamaOfficialUpdate({
    previousVersion: '0.40.23',
    feed: FEED,
    wasRunning: false,
    tempRoot,
    sleep: fastSleep,
    timeouts: { landed: 20, api: 5000 },
    staged: () => [],
    verifyInstaller: async () => ({ code: 0, stdout: 'ok 0.40.24', stderr: '' }),
    download: async (_feed, { dir }) => {
      const file = path.join(dir, 'OllamaSetup.exe');
      fs.writeFileSync(file, 'installer');
      return { file, dir };
    },
    installDirect: async () => ({ code: 0 }),
    installElevated: async () => {
      throw new Error('should not need elevation');
    },
    readExeVersion: async () => '0.40.24',
    apiVersion: async () => {
      apiCalls += 1;
      return '';
    },
    restartOllama: async () => {
      throw new Error('should not restart a stopped Ollama');
    },
  });
  assert.equal(result.newVersion, '0.40.24');
  assert.equal(result.warning, '');
  assert.equal(apiCalls, 0, 'a stopped copy has no API to wait for');
  assert.deepEqual(fs.readdirSync(tempRoot), []);
});

test('ollama update: a changed version that is not the feed target does not count as landed', async () => {
  const root = makeTemp('ollama-upd-f-');
  const tempRoot = path.join(root, 'temp');
  fs.mkdirSync(tempRoot);
  let attempts = 0;
  await assert.rejects(
    () => runOllamaOfficialUpdate({
      previousVersion: '0.40.20',
      feed: FEED,
      tempRoot,
      sleep: fastSleep,
      timeouts: { landed: 15, elevatedLanded: 15 },
      staged: () => [],
      verifyInstaller: async () => ({ code: 0, stdout: 'ok 0.40.24', stderr: '' }),
      download: async (_feed, { dir }) => {
        const file = path.join(dir, 'OllamaSetup.exe');
        fs.writeFileSync(file, 'installer');
        return { file, dir };
      },
      installDirect: async () => {
        attempts += 1;
        return { code: 0 };
      },
      installElevated: async () => {
        attempts += 1;
        return { code: 0 };
      },
      readExeVersion: async () => '0.40.21',
    }),
    (error) => error.status === 502 && /Ollama is still on 0\.40\.21/.test(error.message),
  );
  assert.equal(attempts, 2, 'a version that misses the target gets the elevated retry and still fails');
});
