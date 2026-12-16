import assert from 'node:assert/strict';
import test from 'node:test';
import { createAssetCatalogue } from './office-assets.mjs';
import { officeWorkstationApproach, resolveOfficeWorkstation } from './office-workstations.mjs';

test('office workstation registry describes reviewed Mini Shop candidates', () => {
  assert.deepEqual(resolveOfficeWorkstation('mini-shop/cash-register'), {
    asset: 'mini-shop/cash-register',
    role: 'checkout',
    workAnimation: 'interact-right',
    approachOffset: [0, 1],
  });
  assert.deepEqual(resolveOfficeWorkstation('mini-shop/cash-register-self'), {
    asset: 'mini-shop/cash-register-self',
    role: 'self-checkout-assistance',
    workAnimation: 'interact-right',
    approachOffset: [0, 1],
  });
  assert.deepEqual(resolveOfficeWorkstation('mini-shop/clothing-table'), {
    asset: 'mini-shop/clothing-table',
    role: 'stocking-table',
    workAnimation: 'interact-right',
    approachOffset: [0, 1],
  });
});

test('office workstation registry ignores assets without an explicit definition', () => {
  assert.equal(resolveOfficeWorkstation('mini-shop/shelf-boxes'), null);
  assert.equal(resolveOfficeWorkstation('mini-characters/character-worker'), null);
  assert.equal(resolveOfficeWorkstation('mini-shop/'), null);
  assert.equal(resolveOfficeWorkstation(undefined), null);
  assert.equal(resolveOfficeWorkstation(12), null);
});

test('workstation approach cell rotates with the placed station', () => {
  const workstation = resolveOfficeWorkstation('mini-shop/cash-register');
  assert.deepEqual(officeWorkstationApproach({ u: 4, v: 7, rot: 0 }, workstation), { u: 4, v: 8 });
  assert.deepEqual(officeWorkstationApproach({ u: 4, v: 7, rot: 1 }, workstation), { u: 5, v: 7 });
  assert.deepEqual(officeWorkstationApproach({ u: 4, v: 7, rot: 2 }, workstation), { u: 4, v: 6 });
  assert.deepEqual(officeWorkstationApproach({ u: 4, v: 7, rot: 3 }, workstation), { u: 3, v: 7 });
  assert.equal(officeWorkstationApproach({ u: 4, v: 7 }, null), null);
});

test('asset catalogue exposes workstation data on matching Mini Shop pieces only', () => {
  const catalogue = createAssetCatalogue();
  assert.equal(catalogue.piece('mini-shop/cash-register').workstation.role, 'checkout');
  assert.deepEqual(catalogue.piece('mini-shop/clothing-table').workstation.approachOffset, [0, 1]);
  assert.equal(catalogue.piece('mini-shop/shelf-boxes').workstation, undefined);
  const listed = catalogue.catalogue().pieces.find((piece) => piece.id === 'mini-shop/cash-register-self');
  assert.equal(listed.workstation.workAnimation, 'interact-right');
});
