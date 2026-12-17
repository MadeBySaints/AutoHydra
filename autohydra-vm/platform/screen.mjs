/**
 * The one coordinate space a model works in. The VM display is 1440x900, but a
 * model is always shown the screen at 1280x800 (small enough that model APIs do
 * not downscale it again behind our back) and answers in those pixels. Anything
 * that takes a point from a model maps it through toScreen() first.
 */
export const SCREEN = Object.freeze({ width: 1440, height: 900 });
export const SHOT = Object.freeze({ width: 1280, height: 800 });

/**
 * A screenshot tool result carries its picture under this key, as
 * { mediaType: 'image/png', data: '<base64>' }. It is a symbol on purpose:
 * JSON.stringify and Object.entries skip it, so the bytes never reach the store,
 * the run log or a text tool message. Only a run loop reads it.
 */
export const SHOT_IMAGE = Symbol.for('autohydra.screenshot');

// Some models point on a 0-1000 grid over the image, whatever the prompt says.
// Verified against gemma4; add a family only after watching it click.
const GRID_1000 = /(^|\/)gemma-?4/i;

/** Click arguments as a model wrote them -> the same click in screenshot pixels. */
export function fromModelPoint(model, args) {
  if (!GRID_1000.test(String(model || '')) || !Number.isFinite(Number(args?.x)) || !Number.isFinite(Number(args?.y))) return args;
  return { ...args, x: Math.round(Number(args.x) * SHOT.width / 1000), y: Math.round(Number(args.y) * SHOT.height / 1000) };
}

const clamp = (value, max) => Math.max(0, Math.min(max, value));

/** A point in screenshot pixels -> the same point in desktop pixels. */
export function toScreen(x, y) {
  return {
    x: clamp(Math.round(Number(x) * SCREEN.width / SHOT.width), SCREEN.width - 1),
    y: clamp(Math.round(Number(y) * SCREEN.height / SHOT.height), SCREEN.height - 1),
  };
}
