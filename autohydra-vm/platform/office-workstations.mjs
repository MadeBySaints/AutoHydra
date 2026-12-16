/**
 * Workstation roles for the first reviewed Mini Shop pieces.
 *
 * This is only an asset definition registry. It does not assign an agent, alter
 * a map, or claim that a run is happening at a station.
 */
const DEFINITIONS = new Map([
  ['mini-shop/cash-register', Object.freeze({
    asset: 'mini-shop/cash-register',
    role: 'checkout',
    workAnimation: 'interact-right',
    approachOffset: Object.freeze([0, 1]),
  })],
  ['mini-shop/cash-register-self', Object.freeze({
    asset: 'mini-shop/cash-register-self',
    role: 'self-checkout-assistance',
    workAnimation: 'interact-right',
    approachOffset: Object.freeze([0, 1]),
  })],
  ['mini-shop/clothing-table', Object.freeze({
    asset: 'mini-shop/clothing-table',
    role: 'stocking-table',
    workAnimation: 'interact-right',
    approachOffset: Object.freeze([0, 1]),
  })],
]);

/** Resolve an exact Office asset id to its optional workstation definition. */
export function resolveOfficeWorkstation(assetId) {
  if (typeof assetId !== 'string') return null;
  return DEFINITIONS.get(assetId) || null;
}

/** Resolve the workstation's local approach cell after its quarter-turn rotation. */
export function officeWorkstationApproach(item, workstation) {
  const [frontU, frontV] = workstation?.approachOffset || [];
  if (!Number.isFinite(frontU) || !Number.isFinite(frontV)
    || !Number.isFinite(item?.u) || !Number.isFinite(item?.v)) return null;
  const rot = ((Number(item.rot) || 0) % 4 + 4) % 4;
  const offsets = [
    [frontU, frontV],
    [frontV, -frontU],
    [-frontU, -frontV],
    [-frontV, frontU],
  ][rot];
  return { u: item.u + offsets[0], v: item.v + offsets[1] };
}
