'use strict';

function err(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function isFiniteAt(at) {
  return typeof at === 'number' && Number.isFinite(at) && at > 0;
}

function passStatus(pass, at) {
  if (pass.status === 'REFUNDED') return 'REFUNDED';
  if (pass.frozenUses > 0) return 'FROZEN';
  if (pass.remainingUses <= 0 && pass.frozenUses === 0) return 'EXHAUSTED';
  if (isFiniteAt(at) && at >= Date.parse(pass.expiresAt)) return 'EXPIRED';
  return 'ACTIVE';
}

function validateBookInput(input, store, slot, pass) {
  if (!store) throw err('UNKNOWN_STORE');
  if (!slot) throw err('UNKNOWN_SLOT');
  if (slot.storeId !== store.storeId) throw err('SLOT_STORE_MISMATCH');
  if (!pass) throw err('UNKNOWN_PASS');
  if (pass.customerId !== input.customerId) throw err('PASS_NOT_OWNER');
  if (input.at >= Date.parse(pass.expiresAt)) throw err('PASS_EXPIRED');
  if (pass.remainingUses <= 0) throw err('NO_USES');
  if (input.at >= Date.parse(slot.startsAt)) throw err('SLOT_PAST');
  if (!isFiniteAt(input.at)) throw err('BAD_AT');
}

function sameBookInput(a, b) {
  // Idempotency identity is the four business fields; `at` is only used for
  // time validation and does not distinguish two requests for the same booking.
  return a && b &&
    a.customerId === b.customerId && a.passId === b.passId &&
    a.storeId === b.storeId && a.slotId === b.slotId;
}

module.exports = { err, isFiniteAt, passStatus, validateBookInput, sameBookInput };
