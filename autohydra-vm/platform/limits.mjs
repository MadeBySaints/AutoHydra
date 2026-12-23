/**
 * The numeric limits an agent, a task and a backup share.
 *
 * `maxSteps` stopped at 40: fine for a hosted model that answers in small
 * batches, too tight for a local one working through a long ingest. The owner
 * now sets it up to 1000 — a book written by several agents in one run — and
 * the run's own leash (`leash {minutes, tokens}`) is what bounds the wall
 * clock, not this number.
 */
export const MIN_STEPS = 1;
export const MAX_STEPS = 1000;
// Tool-step budgets live on agents only. A run without an agent budget uses 500.
export const DEFAULT_MAX_STEPS = 500;

/*
 * Studio run logs.
 *
 * The dashboard keeps 50 runs in memory, so a studio writes every finished run
 * to its own JSONL file instead: history is never lost, and an agent can read
 * it back. A file is closed at 5 MB or 500 runs, whichever comes first, so one
 * page of the log stays quick to read. Cleanup is opt-in and never removes the
 * file a run is still writing to.
 */
export const STUDIO_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const STUDIO_LOG_MAX_RUNS = 500;
export const STUDIO_LOG_OUTPUT_CHARS = 8000;
export const STUDIO_LOG_KEEP_DAYS = 30;
