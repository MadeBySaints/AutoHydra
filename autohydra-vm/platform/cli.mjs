#!/usr/bin/env node
/**
 * hydra — one AutoHydra run from a terminal, without the dashboard.
 *
 *   hydra -p "Summarise yesterday's logs" --agent "DevOps" --minutes 240
 *
 * A thin client of the loopback control plane (127.0.0.1:8791): the same store,
 * agents, approvals and OUTBOX apply, so nothing here duplicates the server.
 * It creates one ephemeral task (deleted when the run ends) and starts it with
 * an optional Night Shift leash.
 *
 * Exit codes: 0 completed, 1 failed, 2 capped or cancelled, 3 no control plane,
 * 4 bad usage.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const VERSION = '0.52.0';
const TERMINAL = ['completed', 'failed', 'cancelled', 'capped'];
import { MAX_STEPS } from './limits.mjs';

const POLL_MS = 1200;
const DEFAULT_PORT = 8791;

/** The control plane's origin: env first, then the desktop app's ports file, then 8791. */
function defaultOrigin() {
  if (process.env.PLATFORM_PORT) return `http://127.0.0.1:${process.env.PLATFORM_PORT}`;
  for (const dir of dataDirs()) {
    try {
      const ports = JSON.parse(fs.readFileSync(path.join(dir, 'service-ports.json'), 'utf8'));
      const port = Number(ports.platform);
      if (Number.isInteger(port) && port > 0 && port < 65536) return `http://127.0.0.1:${port}`;
    } catch {
      /* try the next data folder */
    }
  }
  return `http://127.0.0.1:${DEFAULT_PORT}`;
}

const USAGE = `hydra — one AutoHydra run from the terminal

Usage
  hydra -p "<goal>" [options]
  hydra open             open the dashboard in your browser (running from source)

Options
  -p, --prompt <goal>    what the run should do (required)
      --agent <name|id>  agent to run (default: the only agent, when there is one)
      --model <model>    override the agent's model
      --route <route>    local | llamacpp | anthropic | openrouter | compatible | codex
      --steps <n>        tool-step budget (1-${MAX_STEPS})
      --minutes <n>      Night Shift leash: stop after n minutes of running
      --tokens <n>       Night Shift leash: stop after n tokens
  -y, --yes              approve machine-scope actions without asking
      --json             print the finished run as JSON
  -q, --quiet            only the final result, no per-step lines
      --no-wait          start the run and exit
      --url <origin>     control plane origin (default http://127.0.0.1:8791, or this launch's port)
  -h, --help             this text
      --version          print the version

Exit codes
  0 completed · 1 failed · 2 capped or cancelled · 3 no control plane · 4 bad usage
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const args = { yes: false, json: false, quiet: false, wait: true, help: false, version: false };
  const value = (i, flag) => {
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('-')) throw new UsageError(`\`${flag}\` needs a value.`);
    return next;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '-p':
      case '--prompt':
        args.prompt = value(i, arg);
        i += 1;
        break;
      case '--agent':
        args.agent = value(i, arg);
        i += 1;
        break;
      case '--model':
        args.model = value(i, arg);
        i += 1;
        break;
      case '--route':
        args.route = value(i, arg);
        i += 1;
        break;
      case '--steps':
        args.steps = Number(value(i, arg));
        i += 1;
        break;
      case '--minutes':
        args.minutes = Number(value(i, arg));
        i += 1;
        break;
      case '--tokens':
        args.tokens = Number(value(i, arg));
        i += 1;
        break;
      case '--url':
        args.url = value(i, arg);
        i += 1;
        break;
      case '-y':
      case '--yes':
        args.yes = true;
        break;
      case '--json':
        args.json = true;
        break;
      case '-q':
      case '--quiet':
        args.quiet = true;
        break;
      case '--no-wait':
        args.wait = false;
        break;
      case '-h':
      case '--help':
        args.help = true;
        break;
      case '--version':
        args.version = true;
        break;
      default:
        if (arg.startsWith('-')) throw new UsageError(`Unknown option ${arg}.`);
        // Bare words after the flags are part of the prompt.
        args.prompt = args.prompt ? `${args.prompt} ${arg}` : arg;
    }
  }
  return args;
}

function dataDirs() {
  return [
    process.env.PLATFORM_DATA,
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'data'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'AutoHydra', 'data'),
  ].filter(Boolean);
}

/** The per-launch command-line tokens of the AutoHydra copies on this machine. */
function cliTokens(origin) {
  let host = '';
  try {
    host = new URL(origin).hostname;
  } catch {
    return [];
  }
  // A token is for this machine's own control plane and is never sent elsewhere.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return [];
  const tokens = [];
  for (const dir of dataDirs()) {
    try {
      const token = fs.readFileSync(path.join(dir, 'cli.token'), 'utf8').trim();
      if (token) tokens.push(token);
    } catch {
      /* not this one */
    }
  }
  return tokens;
}

async function api(origin, pathname, { method = 'GET', body } = {}) {
  let res;
  try {
    const tokens = cliTokens(origin);
    for (const token of tokens.length ? tokens : ['']) {
      res = await fetch(`${origin}${pathname}`, {
        method,
        headers: {
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...(token ? { 'x-autohydra-token': token } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      if (res.status !== 401) break;
    }
  } catch {
    const error = new Error(
      `Cannot reach AutoHydra at ${origin}. Start it with "bash autohydra-vm/start.sh --no-vm" or open the app.`,
    );
    error.offline = true;
    throw error;
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function describeStep(step, index) {
  const head = `${index}.`;
  if (step.type === 'tool') {
    const args = step.args || {};
    const call = args.command ? `$ ${args.command}` : JSON.stringify(args);
    const result = step.result || {};
    const output = result.stdout || result.stderr
      || (typeof result.content === 'string' ? result.content : '')
      || result.output || result.error || '';
    const lines = [`${head} ${step.tool}  ${String(call).replace(/\s+/g, ' ').slice(0, 220)}`];
    const body = String(output).trim().split('\n').filter(Boolean).slice(0, 6);
    for (const line of body) lines.push(`   ${line.slice(0, 220)}`);
    return lines.join('\n');
  }
  const text = String(step.text || '').replace(/\s+/g, ' ').slice(0, 220);
  return `${head} ${step.type === 'thought' ? 'thought' : step.type}  ${text}`.trimEnd();
}

/** Sign the default browser in to a control plane that was started from source. */
async function openDashboard() {
  const origin = defaultOrigin();
  let ui = '';
  for (const dir of dataDirs()) {
    try {
      ui = JSON.parse(fs.readFileSync(path.join(dir, 'local-auth.json'), 'utf8')).ui;
      if (ui) break;
    } catch {
      /* not this one */
    }
  }
  if (!ui) throw new Error('No AutoHydra started from source was found. Run "bash autohydra-vm/start.sh" first.');
  const res = await fetch(`${origin}/api/auth/code`, {
    method: 'POST',
    headers: { 'x-autohydra-token': ui },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  const json = res && res.ok ? await res.json() : null;
  if (!json?.code) throw new Error(`AutoHydra at ${origin} did not accept the sign-in. Is it running from source?`);
  const url = `${origin}/auth?code=${json.code}`;
  const [command, args] = process.platform === 'win32'
    ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command, args, { detached: true, stdio: 'ignore' }).unref();
  process.stdout.write('Opened the dashboard in your browser.\n');
  return 0;
}

async function main() {
  if (process.argv[2] === 'open' && process.argv.length === 3) return openDashboard();
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const goal = String(args.prompt || '').trim();
  if (!goal) {
    process.stderr.write(USAGE);
    return 4;
  }

  const origin = String(args.url || defaultOrigin()).replace(/\/$/, '');
  const progress = (line) => {
    if (args.quiet) return;
    (args.json ? process.stderr : process.stdout).write(`${line}\n`);
  };

  const state = await api(origin, '/api/state');
  const agents = Array.isArray(state.agents) ? state.agents : [];
  let agentId = '';
  if (args.agent) {
    const wanted = String(args.agent).toLowerCase();
    const hit = agents.find((agent) => agent.id === args.agent)
      || agents.find((agent) => String(agent.name).toLowerCase() === wanted);
    if (!hit) {
      throw new UsageError(
        `No agent named "${args.agent}". Agents: ${agents.map((agent) => agent.name).join(', ') || '(none yet)'}`,
      );
    }
    agentId = hit.id;
  } else if (agents.length === 1) {
    agentId = agents[0].id;
  } else if (agents.length > 1) {
    throw new UsageError(`Choose an agent with --agent. Agents: ${agents.map((agent) => agent.name).join(', ')}`);
  } else if (!args.route && !args.model) {
    throw new UsageError('No agents yet. Create one in the dashboard, or pass --route and --model for a legacy VM run.');
  }

  const body = {
    goal,
    name: `one-shot · ${goal.replace(/\s+/g, ' ').slice(0, 48)}`,
    agentId,
    leash: { minutes: Number(args.minutes) || 0, tokens: Number(args.tokens) || 0 },
  };
  if (args.model) body.model = String(args.model);
  if (args.route) body.provider = String(args.route);
  if (args.steps) body.maxSteps = Number(args.steps);

  const started = await api(origin, '/api/runs', { method: 'POST', body });
  const runId = started.run_id;
  progress(`run ${runId} ${started.status}${agentId ? '' : ' (no agent: legacy VM scope)'}`);
  if (!args.wait) {
    if (args.json) process.stdout.write(`${JSON.stringify({ ok: true, run_id: runId, status: started.status }, null, 2)}\n`);
    return 0;
  }

  let printed = 0;
  let answeredApproval = '';
  let answeredQuestion = '';
  let run = null;

  for (;;) {
    const got = await api(origin, `/api/runs/${runId}`);
    run = got.run;
    for (const step of run.steps.slice(printed)) {
      printed += 1;
      // Waits, screenshots and notes are noise in a terminal; keep the real ones.
      if (['wait', 'screenshot'].includes(step.tool)) continue;
      progress(describeStep(step, printed));
    }

    const approval = run.pendingApproval;
    if (approval && approval.id !== answeredApproval) {
      answeredApproval = approval.id;
      const what = [approval.kind, approval.command || approval.path || approval.tool].filter(Boolean).join(' · ');
      progress(`\napproval needed: ${what}`);
      let approve = false;
      if (args.yes) {
        approve = true;
      } else if (process.stdin.isTTY) {
        const answer = String(await ask('approve? [y/N] ')).trim().toLowerCase();
        approve = answer === 'y' || answer === 'yes';
      } else {
        progress('no terminal to ask in — answer it from the dashboard or Telegram (/approve), waiting…');
      }
      if (args.yes || process.stdin.isTTY) {
        await api(origin, `/api/runs/${runId}/approval`, {
          method: 'POST',
          body: { approve, all: Boolean(args.yes) },
        }).catch(() => {});
        progress(approve ? 'approved' : 'denied');
      }
    }

    const question = run.pendingQuestion;
    if (question && question.id !== answeredQuestion) {
      answeredQuestion = question.id;
      progress(`\nquestion: ${question.question}`);
      if (Array.isArray(question.options) && question.options.length) {
        progress(`options: ${question.options.join(' · ')}`);
      }
      if (process.stdin.isTTY) {
        const answer = String(await ask('answer: ')).trim();
        if (answer) {
          await api(origin, `/api/runs/${runId}/answer`, { method: 'POST', body: { answer } }).catch(() => {});
        }
      } else {
        progress('no terminal to answer in — answer it from the dashboard or Telegram, waiting…');
      }
    }

    if (TERMINAL.includes(run.status)) break;
    await sleep(POLL_MS);
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ok: run.status === 'completed', run }, null, 2)}\n`);
  } else {
    const tokens = run.usage ? `${Number(run.usage.total_tokens || 0).toLocaleString()} tokens` : '';
    process.stdout.write(
      `\n${run.status} · ${run.steps.length} steps${tokens ? ` · ${tokens}` : ''}\n`,
    );
    if (run.error) process.stdout.write(`${run.error}\n`);
    if (run.output) process.stdout.write(`\n${run.output}\n`);
    if (Array.isArray(run.outbox) && run.outbox.length) {
      process.stdout.write('\noutbox\n');
      for (const item of run.outbox) {
        process.stdout.write(
          `  ${item.file} · ${fmtBytes(item.bytes)}${item.note ? ` · ${item.note}` : ''}\n`
          + `  ${origin}/api/files/${run.id}/outbox/${encodeURIComponent(item.file)}\n`,
        );
      }
    }
  }

  return run.status === 'completed' ? 0 : run.status === 'failed' ? 1 : 2;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`hydra: ${(error && error.message) || error}\n`);
    process.exit(error instanceof UsageError ? 4 : error && error.offline ? 3 : 1);
  });
