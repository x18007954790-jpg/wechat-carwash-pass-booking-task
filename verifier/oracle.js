'use strict';
/**
 * Independent specification oracle for the car-wash pass booking task.
 * Written directly from TASK.md without importing solution/ modules; used by
 * the verifier as a black-box comparison baseline for generated event streams.
 */
function makeOracle(seed) {
  const bookings = [];
  const passes = new Map(seed.passes.map(p => [p.passId, {
    passId: p.passId, customerId: p.customerId, totalUses: p.totalUses,
    remainingUses: p.remainingUses, frozenUses: p.frozenUses || 0,
    expiresAt: p.expiresAt, unitPriceCents: p.unitPriceCents, version: p.version || 1,
    status: deriveStatus(p, 0)
  }]));
  const stores = new Map(seed.stores.map(s => [s.storeId, s]));
  const slots = new Map(seed.slots.map(s => [s.slotId, s]));

  function err(code) { const e = new Error(code); e.code = code; return e; }
  function deriveStatus(p, at) {
    if (p.status === 'REFUNDED') return 'REFUNDED';
    if (p.frozenUses > 0) return 'FROZEN';
    if (p.remainingUses <= 0 && p.frozenUses === 0) return 'EXHAUSTED';
    if (at >= Date.parse(p.expiresAt)) return 'EXPIRED';
    return 'ACTIVE';
  }
  function touch(pass, at) {
    pass.status = deriveStatus(pass, at);
    pass.version += 1;
  }
  function semantic() {
    return {
      bookings: bookings.map(b => ({
        bookingId: b.bookingId, customerId: b.customerId, passId: b.passId,
        storeId: b.storeId, slotId: b.slotId, state: b.state, createdAt: b.createdAt
      })),
      passes: [...passes.values()].map(p => ({
        passId: p.passId, remainingUses: p.remainingUses, frozenUses: p.frozenUses,
        status: p.status
      }))
    };
  }

  function book(gw, input) {
    const { bookingId, customerId, passId, storeId, slotId, at } = input;
    const existing = bookings.find(b => b.bookingId === bookingId);
    if (existing) {
      if (existing.customerId === customerId && existing.passId === passId &&
          existing.storeId === storeId && existing.slotId === slotId) return existing;
      throw err('DUPLICATE_ID');
    }
    const store = stores.get(storeId), slot = slots.get(slotId), pass = passes.get(passId);
    if (!store) throw err('UNKNOWN_STORE');
    if (!slot) throw err('UNKNOWN_SLOT');
    if (slot.storeId !== store.storeId) throw err('SLOT_STORE_MISMATCH');
    if (!pass) throw err('UNKNOWN_PASS');
    if (pass.customerId !== customerId) throw err('PASS_NOT_OWNER');
    if (at >= Date.parse(pass.expiresAt)) throw err('PASS_EXPIRED');
    if (pass.remainingUses <= 0) throw err('NO_USES');
    if (at >= Date.parse(slot.startsAt)) throw err('SLOT_PAST');
    if (!Number.isFinite(at)) throw err('BAD_AT');

    let q = gw.slotQuery({ storeId, slotId, at });
    try {
      gw.passLock({ passId, customerId, expectedVersion: pass.version, at });
      pass.remainingUses -= 1; pass.frozenUses += 1; touch(pass, at);
    } catch (e) { throw e; }
    let reserved = false, lastCode = 'SLOT_CONFLICT';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        gw.slotReserve({ storeId, slotId, bookingId, expectedVersion: q.version, at });
        reserved = true; break;
      } catch (e) {
        lastCode = e.code || 'GATEWAY_ERROR';
        if (lastCode !== 'SLOT_CONFLICT') break;
        if (attempt < 2) q = gw.slotQuery({ storeId, slotId, at });
      }
    }
    if (!reserved) {
      try { gw.passUnfreeze({ passId, bookingId, at }); } catch (_) {}
      pass.remainingUses += 1; pass.frozenUses -= 1; touch(pass, at);
      throw err(lastCode);
    }
    try {
      const created = gw.bookingCreate({ bookingId, customerId, storeId, slotId, passId, at });
      const b = { bookingId, customerId, passId, storeId, slotId, state: 'CONFIRMED', createdAt: created.createdAt };
      bookings.push(b);
      try { gw.notify({ customerId, bookingId, kind: 'BOOKED', at }); } catch (_) {}
      return b;
    } catch (e) {
      try { gw.slotRelease({ storeId, slotId, bookingId, at }); } catch (_) {}
      try { gw.passUnfreeze({ passId, bookingId, at }); } catch (_) {}
      pass.remainingUses += 1; pass.frozenUses -= 1; touch(pass, at);
      throw e;
    }
  }

  function redeem(gw, { bookingId, at }) {
    const b = bookings.find(x => x.bookingId === bookingId);
    if (!b) throw err('UNKNOWN_BOOKING');
    if (b.state !== 'CONFIRMED') throw err('BAD_STATUS');
    const slot = slots.get(b.slotId);
    if (at < Date.parse(slot.startsAt) - 900000) throw err('TOO_EARLY');
    if (!Number.isFinite(at)) throw err('BAD_AT');
    const pass = passes.get(b.passId);
    gw.passRedeem({ passId: pass.passId, bookingId, at });
    b.state = 'REDEEMED';
    pass.frozenUses -= 1; touch(pass, at);
    return b;
  }

  function cancel(gw, { bookingId, at }) {
    const b = bookings.find(x => x.bookingId === bookingId);
    if (!b) throw err('UNKNOWN_BOOKING');
    if (b.state !== 'CONFIRMED') throw err('BAD_STATUS');
    const pass = passes.get(b.passId);
    gw.slotRelease({ storeId: b.storeId, slotId: b.slotId, bookingId, at });
    try {
      gw.passUnfreeze({ passId: pass.passId, bookingId, at });
    } catch (e) {
      try {
        const q = gw.slotQuery({ storeId: b.storeId, slotId: b.slotId, at });
        gw.slotReserve({ storeId: b.storeId, slotId: b.slotId, bookingId, expectedVersion: q.version, at });
      } catch (_) { throw err('COMPENSATION_FAILED'); }
      throw e;
    }
    b.state = 'CANCELLED';
    pass.frozenUses -= 1; pass.remainingUses += 1; touch(pass, at);
    return b;
  }

  function expireRefund(gw, { passId, at }) {
    const pass = passes.get(passId);
    if (!pass) throw err('UNKNOWN_PASS');
    if (pass.status === 'REFUNDED') return pass;
    if (!Number.isFinite(at)) throw err('BAD_AT');
    if (at < Date.parse(pass.expiresAt)) throw err('PASS_NOT_EXPIRED');
    if (pass.frozenUses > 0) throw err('PASS_HAS_ACTIVE_HOLDS');
    const units = pass.remainingUses;
    gw.refund({ passId, units, amountCents: units * pass.unitPriceCents, at });
    pass.remainingUses = 0; pass.status = 'REFUNDED'; pass.version += 1;
    return pass;
  }

  return { book, redeem, cancel, expireRefund, semantic };
}

module.exports = { makeOracle };
