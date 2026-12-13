/**
 * Built-in scripts for the Scripts feature (see platform/scripts.mjs).
 *
 * Each entry here is a small, documented, scope-gated script that an agent
 * can run as a tool call, or a human can run manually. This file only
 * supplies the content for each one — id, name, doc, runtime, code, and
 * scopes. The registry module is responsible for the bookkeeping fields
 * (enabled, createdAt, dedup by id, etc.) on top of these.
 */

/**
 * queue-pop
 *
 * Why this exists: an earlier, one-off version of this idea was a script
 * wired to a single project. It got deleted along with that project. It's
 * rebuilt here as a general-purpose builtin because the problem it solves
 * keeps recurring — a task once made a model read an entire 70,000-line file
 * on every single run just to grab the first line, which overflowed its
 * context window and crashed the run. Popping a small, fixed batch off a
 * list on the host side, one call at a time, means an agent never has to
 * hold the full source list in its own context just to get the next item to
 * work on.
 */
const QUEUE_POP_DOC = `
# queue-pop

Pops a small, fixed-size batch of lines off the front of a plain-text list
file and writes them to a separate queue file, then rewrites the list file
to remove the popped lines. Built so an agent can process a large list one
small batch at a time without ever reading the whole list into its own
context — call it again each time you need the next batch.

## Why call this instead of reading the list yourself

If the source list is large (hundreds, thousands, or more lines), reading it
directly into your context just to find "the next item" is wasteful and can
overflow your context window entirely. This script does that work on the
host side and only ever hands back the small batch you asked for — never the
whole list.

## Args

- \`list\` (string, **required**) — path to the source list, relative to the
  workspace, e.g. \`/workspace/domain-names.txt\`. One item per line; blank
  lines are ignored. No default — omitting it is an error.
- \`queue\` (string, **required**) — path to the queue file to (over)write
  with the popped batch, relative to the workspace, e.g.
  \`/workspace/queue/current-batch.txt\`. Any existing content there is
  replaced. Parent directories are created automatically. No default —
  omitting it is an error.
- \`batch\` (integer, optional, default \`1\`) — how many lines to pop per
  call.

## Behavior

1. Reads \`list\` as UTF-8, splits into lines, trims each, drops blanks.
2. If fewer lines remain than \`batch\`, nothing is written (neither
   \`queue\` nor \`list\` is touched) — the script prints \`INPUT_EXHAUSTED\`
   plus the available-vs-needed counts, and exits 0. **Treat
   \`INPUT_EXHAUSTED\` as a normal, expected stop signal, not an error: stop
   calling this script, the source list is drained.**
3. Otherwise, the first \`batch\` lines are written to \`queue\` (one per
   line, single trailing newline, overwriting whatever was there before),
   and the remaining lines are written back to \`list\` safely — via a
   \`<list>.tmp\` temp file in the same directory, then renamed over the
   original, so an interrupted run can never corrupt the list.
4. Prints a short JSON summary to stdout:
   \`{ popped, remaining, queuePath }\`
   where \`popped\` is the array of lines just popped, \`remaining\` is the
   *count* of lines still left in \`list\` (a number, never the lines
   themselves — keeping this a count instead of a dump is the whole point:
   you should never have to hold the rest of the list in your own context),
   and \`queuePath\` is the path that was written to.

## Meant to be called repeatedly

This script is designed to be called once per item you want to process, not
once for the whole list. Pop a batch, process it, pop the next batch, and so
on, stopping when you see \`INPUT_EXHAUSTED\`. That's the entire reason it
exists: so an agent never has to read a huge source list into its own
context just to grab the next item off the front of it.

## Example

\`\`\`json
{ "list": "/workspace/domain-names.txt", "queue": "/workspace/queue/next-domain.txt", "batch": 1 }
\`\`\`

Call this repeatedly with the same args. Each call pops the next domain name
into \`/workspace/queue/next-domain.txt\` and removes it from
\`domain-names.txt\`. Read the (small) queue file for the item to work on
next. Keep calling until you get \`INPUT_EXHAUSTED\`, then stop — everything
has been processed.

## Why this exists

An earlier, one-off version of this idea was a script wired to a single
project; it got deleted along with that project. It's rebuilt here as a
general-purpose builtin because the problem it solves keeps recurring: a
task once made a model read an entire 70,000-line file on every single run
just to grab the first line, which overflowed its context window and
crashed the run. Popping a small batch off the list on the host side, one
call at a time, is the fix.
`;

const QUEUE_POP_CODE = `import fs from 'node:fs';
import path from 'node:path';

function fail(message) {
  process.stderr.write('queue-pop: ' + message + '\\n');
  process.exit(1);
}

const argsPath = process.argv[2];
if (!argsPath) {
  fail('expected a path to a JSON args file as the only CLI argument.');
}

let args;
try {
  args = JSON.parse(fs.readFileSync(argsPath, 'utf8'));
} catch (err) {
  fail('could not read or parse args file "' + argsPath + '": ' + err.message);
}

const list = args && args.list;
const queue = args && args.queue;
const rawBatch = args && args.batch;
const batch = rawBatch === undefined || rawBatch === null ? 1 : Number(rawBatch);

if (!list || !queue) {
  fail('both "list" and "queue" are required (there are no default paths).');
}

if (!Number.isInteger(batch) || batch < 1) {
  fail('"batch" must be a positive integer, got ' + JSON.stringify(rawBatch));
}

let raw;
try {
  raw = fs.readFileSync(list, 'utf8');
} catch (err) {
  fail('could not read list file "' + list + '": ' + err.message);
}

const lines = raw
  .split(/\\r?\\n/)
  .map((line) => line.trim())
  .filter((line) => line.length > 0);

if (lines.length < batch) {
  console.log(
    'INPUT_EXHAUSTED: only ' +
      lines.length +
      ' line(s) available, needed ' +
      batch +
      '. Stop popping and treat the source list as drained.'
  );
  process.exit(0);
}

const popped = lines.slice(0, batch);
const remaining = lines.slice(batch);

const queueDir = path.dirname(queue);
fs.mkdirSync(queueDir, { recursive: true });
fs.writeFileSync(queue, popped.join('\\n') + '\\n', 'utf8');

const tmpListPath = list + '.tmp';
fs.writeFileSync(tmpListPath, remaining.length > 0 ? remaining.join('\\n') + '\\n' : '', 'utf8');
fs.renameSync(tmpListPath, list);

console.log(JSON.stringify({ popped, remaining: remaining.length, queuePath: queue }));
`;

export const BUILTIN_SCRIPTS = [
  {
    id: 'queue-pop',
    name: 'Queue Pop',
    doc: QUEUE_POP_DOC,
    runtime: 'node',
    code: QUEUE_POP_CODE,
    scopes: { machine: false, workspace: true, vm: false },
  },
];
