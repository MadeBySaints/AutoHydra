#!/usr/bin/env node
/**
 * One-shot Freebuff prompt through the local bridge.
 *
 *   node agent-scripts/ask-freebuff.mjs "Summarise this error in one line"
 *   echo "long text" | node agent-scripts/ask-freebuff.mjs --model deepseek-v4.1-flash
 *   node agent-scripts/ask-freebuff.mjs --system "You are terse." "What is 2+2?"
 *
 * Options:
 *   --model <id>     Freebuff model id (default: a tool-capable profile from the catalog)
 *   --system <text>  system message
 *   --max-tokens <n> cap the reply (default 1024)
 *
 * Environment: BRIDGE_URL, BRIDGE_TOKEN, FREEBUFF_MODEL
 * This spends Freebuff Developer API credit. It prints reply text to stdout.
 */
const base = (process.env.BRIDGE_URL || `http://127.0.0.1:${process.env.PORT || 8799}`).replace(/\/+$/, '');
const token = (process.env.BRIDGE_TOKEN || '').trim();

function readStdin() {
  return new Promise((resolve) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      text += chunk;
    });
    process.stdin.on('end', () => resolve(text));
    process.stdin.on('error', () => resolve(text));
  });
}

const args = process.argv.slice(2);
const options = { model: process.env.FREEBUFF_MODEL || '', system: '', maxTokens: 1024 };
const promptParts = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--model') options.model = args[++i] || '';
  else if (arg === '--system') options.system = args[++i] || '';
  else if (arg === '--max-tokens') options.maxTokens = Number(args[++i]) || 1024;
  else if (arg === '--help' || arg === '-h') {
    console.log('usage: node ask-freebuff.mjs [--model id] [--system text] [--max-tokens n] "prompt"');
    process.exit(0);
  } else promptParts.push(arg);
}

let prompt = promptParts.join(' ').trim();
if (!prompt && !process.stdin.isTTY) prompt = (await readStdin()).trim();
if (!prompt) {
  console.error('No prompt. Pass it as an argument or on stdin.');
  process.exit(1);
}

if (!options.model) {
  const catalog = await fetch(`${base}/v1/models`).then((res) => res.json()).catch((err) => {
    console.error(`bridge unreachable at ${base}: ${err.message}`);
    process.exit(1);
  });
  const rows = Array.isArray(catalog.data) ? catalog.data : [];
  options.model =
    rows.find((row) => row.supportsTools && row.capabilities?.streaming)?.id ||
    rows.find((row) => row.supportsTools)?.id ||
    rows[0]?.id;
  if (!options.model) {
    console.error('Freebuff catalog returned no models.');
    process.exit(1);
  }
}

const messages = [];
if (options.system) messages.push({ role: 'system', content: options.system });
messages.push({ role: 'user', content: prompt });

const res = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  },
  body: JSON.stringify({ model: options.model, stream: true, max_tokens: options.maxTokens, messages }),
});

if (!res.ok) {
  console.error(`HTTP ${res.status}: ${(await res.text()).slice(0, 1000)}`);
  process.exit(1);
}

let buffer = '';
let usage = null;
const decoder = new TextDecoder();
for await (const chunk of res.body) {
  buffer += decoder.decode(chunk, { stream: true });
  let split;
  while ((split = buffer.indexOf('\n\n')) >= 0) {
    const event = buffer.slice(0, split);
    buffer = buffer.slice(split + 2);
    for (const line of event.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta;
        if (delta?.content) process.stdout.write(delta.content);
        if (parsed.usage) usage = parsed.usage;
      } catch {
        // ignore keepalives
      }
    }
  }
}
process.stdout.write('\n');
if (usage) console.error(`[usage prompt=${usage.prompt_tokens} completion=${usage.completion_tokens}]`);
