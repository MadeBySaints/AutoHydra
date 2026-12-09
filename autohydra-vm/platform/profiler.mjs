/**
 * App profiler: the platform's own usage, sampled only while the owner has it on.
 *
 * Off by default and cheap by design. A sample reads `process.cpuUsage()` and
 * `process.memoryUsage()`, times one turn of the event loop and asks the caller for
 * run counts; nothing walks a file or starts a child process. The owner is warned
 * that sampling costs CPU and memory before it starts, because a run in flight is
 * exactly when that matters.
 *
 * One series per metric, each point `{t, v}`. The history is capped, so a long
 * session cannot grow without bound, and turning the profiler off keeps the points
 * it already took so the graphs stay readable.
 */

// Five minutes at one sample every two seconds.
const MAX_POINTS = 150;
const SAMPLE_MS = 2000;
const DEFAULT_LAG_PROBE_MS = 25;

/** The series the dashboard draws: one card per entry. */
export const PROFILER_METRICS = [
  { id: 'cpu', label: 'CPU', unit: '%', blurb: 'The platform process, one sample at a time.', tone: 'accent' },
  { id: 'memory', label: 'Memory', unit: 'MB', blurb: 'Resident memory of the platform process.', tone: 'violet' },
  { id: 'lag', label: 'Event loop lag', unit: 'ms', blurb: 'How late a timer fired: the lag a run can feel.', tone: 'amber' },
  { id: 'running', label: 'Active runs', unit: '', blurb: 'Runs in flight right now.', tone: 'green' },
  { id: 'queued', label: 'Queued runs', unit: '', blurb: 'Runs waiting behind the one-at-a-time queue.', tone: 'accent' },
  { id: 'steps', label: 'Tool steps / min', unit: '', blurb: 'Tool calls finished in the last minute.', tone: 'green' },
];

const round = (value) => Math.round(Number(value || 0) * 10) / 10;

export function createProfiler(options = {}) {
  const sampleMs = Math.max(500, Number(options.sampleMs) || SAMPLE_MS);
  const counts = typeof options.counts === 'function' ? options.counts : () => ({});
  const series = new Map(PROFILER_METRICS.map((metric) => [metric.id, []]));
  let enabled = false;
  let timer = null;
  let startedAt = '';
  let lastCpu = process.cpuUsage();
  let lastAt = Date.now();
  let lastLag = 0;
  let lagProbe = null;

  const push = (id, value) => {
    const points = series.get(id);
    if (!points) return;
    points.push({ t: Date.now(), v: round(value) });
    if (points.length > MAX_POINTS) points.splice(0, points.length - MAX_POINTS);
  };

  /** One sample. Cheap on purpose: no probes that could stall a run. */
  const sample = () => {
    const at = Date.now();
    const cpu = process.cpuUsage(lastCpu);
    const span = Math.max(1, at - lastAt);
    lastCpu = process.cpuUsage();
    lastAt = at;
    const memory = process.memoryUsage();
    const now = counts() || {};
    push('cpu', ((cpu.user + cpu.system) / 1000) / span * 100);
    push('memory', memory.rss / (1024 * 1024));
    push('lag', lastLag);
    push('running', Number(now.running) || 0);
    push('queued', Number(now.queued) || 0);
    push('steps', Number(now.stepsPerMinute) || 0);
  };

  /**
   * Event loop lag needs a timer of its own, and a short one: it measures the gap
   * between when a probe was due and when it actually ran. It only runs while the
   * profiler is on.
   */
  const lagTimer = () => {
    const due = Date.now() + DEFAULT_LAG_PROBE_MS;
    lagProbe = setTimeout(() => {
      lastLag = Math.max(0, Date.now() - due);
      if (enabled) lagTimer();
    }, DEFAULT_LAG_PROBE_MS);
    if (lagProbe.unref) lagProbe.unref();
  };

  const start = () => {
    if (enabled) return state();
    enabled = true;
    startedAt = new Date().toISOString();
    lastCpu = process.cpuUsage();
    lastAt = Date.now();
    sample();
    timer = setInterval(sample, sampleMs);
    if (timer.unref) timer.unref();
    lagTimer();
    return state();
  };

  const stop = () => {
    enabled = false;
    if (timer) clearInterval(timer);
    if (lagProbe) clearTimeout(lagProbe);
    timer = null;
    lagProbe = null;
    return state();
  };

  const set = (on) => (on ? start() : stop());

  const clear = () => {
    for (const points of series.values()) points.length = 0;
  };

  /** The whole picture: what the dashboard draws, and what it needs to draw it. */
  const state = () => ({
    enabled,
    startedAt: enabled ? startedAt : '',
    sampleMs,
    maxPoints: MAX_POINTS,
    series: PROFILER_METRICS.map((metric) => {
      const points = series.get(metric.id) || [];
      const values = points.map((point) => point.v);
      return {
        ...metric,
        latest: values.length ? values[values.length - 1] : null,
        min: values.length ? Math.min(...values) : null,
        max: values.length ? Math.max(...values) : null,
        avg: values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : null,
        points,
      };
    }),
  });

  return { start, stop, set, sample, clear, state, enabled: () => enabled, sampleMs };
}
