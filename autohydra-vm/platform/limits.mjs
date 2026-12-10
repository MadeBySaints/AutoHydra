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
