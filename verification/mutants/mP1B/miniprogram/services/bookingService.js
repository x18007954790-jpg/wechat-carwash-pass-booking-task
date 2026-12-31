'use strict';
const { err, passStatus, validateBookInput, sameBookInput } = require('../domain/bookingRules');
const { STATES, PASS_STATES, TRANSITIONS, transition } = require('../domain/bookingStateMachine');
const { createRepository, clone } = require('../repositories/bookingRepository');

function invoke(trace, op, step, fn) {
  trace.push({ op, step, result: 'pending' });
  const entry = trace[trace.length - 1];
  const settle = (ok, code) => { entry.result = ok ? 'OK' : (code || 'GATEWAY_ERROR'); };
  let out;
  try { out = fn(); }
  catch (e) { settle(false, e && e.code); throw e; }
  if (out && typeof out.then === 'function') {
    return out.then(v => { settle(true); return v; }, e => { settle(false, e && e.code); throw e; });
  }
  settle(true);
  return out;
}

/** Drive a generator of {step, call} commands in either sync or Promise mode. */
function drive(gen) {
  function advance(res) {
    if (res.done) return res.value;
    const cmd = res.value;
    let out;
    try { out = cmd.call(); }
    catch (e) { return advance(gen.throw(e)); }
    if (false && out && typeof out.then === 'function') {
      return out.then(v => advance(gen.next(v)), e => advance(gen.throw(e)));
    }
    return advance(gen.next(out));
  }
  return advance(gen.next());
}

function createBookingSystem({ gateway, seed, state }) {
  const repo = createRepository(seed || require('../data/seed-v1.json'), state);
  const trace = [];
  const step = (op, name, fn) => ({ step: name, call: () => invoke(trace, op, name, fn) });

  function restorePass(pass, at, bookingId) {
    return step('book', 'passUnfreeze', () => gateway.passUnfreeze({ passId: pass.passId, bookingId, at }));
  }

  function* bookFlow(input) {
    const { bookingId, customerId, passId, storeId, slotId, at } = input;
    if (!bookingId || !customerId || !passId || !storeId || !slotId) throw err('BAD_INPUT');
    const existing = repo.findBooking(bookingId);
    if (existing) {
      if (!sameBookInput(existing.input, input)) throw err('DUPLICATE_ID');
      return clone(existing);
    }
    const store = repo.findStore(storeId);
    const slot = repo.findSlot(slotId);
    const pass = repo.findPass(passId);
    validateBookInput(input, store, slot, pass);

    let q = yield step('book', 'slotQuery', () => gateway.slotQuery({ storeId, slotId, at }));
    yield step('book', 'passLock', () => gateway.passLock({ passId, customerId, expectedVersion: pass.version, at }));
    pass.remainingUses -= 1;
    pass.frozenUses += 1;
    const passSnap = repo.putPass(pass, at);

    let reserved = false;
    let lastCode = 'SLOT_CONFLICT';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        yield step('book', 'slotReserve', () => gateway.slotReserve({
          storeId, slotId, bookingId, expectedVersion: q.version, at
        }));
        reserved = true;
        break;
      } catch (e) {
        lastCode = (e && e.code) || 'GATEWAY_ERROR';
        if (lastCode !== 'SLOT_CONFLICT') break;
        if (attempt < 2) q = yield step('book', 'slotQuery', () => gateway.slotQuery({ storeId, slotId, at }));
      }
    }
    if (!reserved) {
      yield restorePass(pass, at, bookingId);
      pass.remainingUses += 1;
      pass.frozenUses -= 1;
      repo.putPass(pass, at);
      throw err(lastCode);
    }

    try {
      const created = yield step('book', 'bookingCreate', () => gateway.bookingCreate({
        bookingId, customerId, storeId, slotId, passId, at
      }));
      const booking = {
        bookingId, customerId, storeId, slotId, passId,
        state: 'CONFIRMED', createdAt: created.createdAt, updatedAt: at,
        history: [{ state: 'CONFIRMED', at }], input: clone(input)
      };
      repo.putBooking(booking);
      try { yield step('book', 'notify', () => gateway.notify({ customerId, bookingId, kind: 'BOOKED', at })); }
      catch (_) { /* notification failure does not invalidate a confirmed booking */ }
      return clone(booking);
    } catch (e) {
      try { yield step('book', 'slotRelease', () => gateway.slotRelease({ storeId, slotId, bookingId, at })); }
      catch (_) { /* best-effort compensation */ }
      yield restorePass(pass, at, bookingId);
      pass.remainingUses += 1;
      pass.frozenUses -= 1;
      repo.putPass(pass, at);
      throw e;
    }
  }

  function* redeemFlow({ bookingId, at }) {
    const booking = repo.findBooking(bookingId);
    if (!booking) throw err('UNKNOWN_BOOKING');
    if (booking.state !== 'CONFIRMED') throw err('BAD_STATUS');
    const slot = repo.findSlot(booking.slotId);
    if (at < Date.parse(slot.startsAt) - 900000) throw err('TOO_EARLY');
    if (!Number.isFinite(at)) throw err('BAD_AT');
    const pass = repo.findPass(booking.passId);
    yield step('redeem', 'passRedeem', () => gateway.passRedeem({ passId: pass.passId, bookingId, at }));
    booking.updatedAt = at;
    transition(booking, 'REDEEMED');
    pass.frozenUses -= 1;
    repo.putPass(pass, at);
    return clone(booking);
  }

  function* cancelFlow({ bookingId, at }) {
    const booking = repo.findBooking(bookingId);
    if (!booking) throw err('UNKNOWN_BOOKING');
    if (booking.state !== 'CONFIRMED') throw err('BAD_STATUS');
    const pass = repo.findPass(booking.passId);
    yield step('cancel', 'slotRelease', () => gateway.slotRelease({
      storeId: booking.storeId, slotId: booking.slotId, bookingId, at
    }));
    try {
      yield step('cancel', 'passUnfreeze', () => gateway.passUnfreeze({ passId: pass.passId, bookingId, at }));
    } catch (e) {
      let q;
      try {
        q = yield step('cancel', 'slotQuery', () => gateway.slotQuery({ storeId: booking.storeId, slotId: booking.slotId, at }));
        yield step('cancel', 'slotReserve', () => gateway.slotReserve({
          storeId: booking.storeId, slotId: booking.slotId, bookingId,
          expectedVersion: q.version, at
        }));
      } catch (_) { throw err('COMPENSATION_FAILED'); }
      throw e;
    }
    booking.updatedAt = at;
    transition(booking, 'CANCELLED');
    pass.frozenUses -= 1;
    pass.remainingUses += 1;
    repo.putPass(pass, at);
    return clone(booking);
  }

  function* expireRefundFlow({ passId, at }) {
    const pass = repo.findPass(passId);
    if (!pass) throw err('UNKNOWN_PASS');
    if (pass.status === 'REFUNDED') return clone(pass);
    if (!Number.isFinite(at)) throw err('BAD_AT');
    if (at < Date.parse(pass.expiresAt)) throw err('PASS_NOT_EXPIRED');
    if (pass.frozenUses > 0) throw err('PASS_HAS_ACTIVE_HOLDS');
    const units = pass.remainingUses;
    const amountCents = units * pass.unitPriceCents;
    yield step('expireRefund', 'refund', () => gateway.refund({ passId, units, amountCents, at }));
    pass.remainingUses = 0;
    pass.status = 'REFUNDED';
    pass.version = (pass.version || 1) + 1;
    pass.history.push({ status: 'REFUNDED', at, amountCents });
    return clone(pass);
  }

  return {
    book: input => drive(bookFlow(input || {})),
    redeem: input => drive(redeemFlow(input || {})),
    cancel: input => drive(cancelFlow(input || {})),
    expireRefund: input => drive(expireRefundFlow(input || {})),
    getBooking: id => clone(repo.findBooking(id)),
    listBookings: () => repo.state.bookings.map(clone),
    getPass: id => clone(repo.findPass(id)),
    exportState: () => repo.getSnapshot(),
    trace: () => trace.map(t => ({ ...t }))
  };
}

function serializeState(state) {
  if (!state || state.version !== 1) throw err('BAD_VERSION');
  return JSON.stringify(state);
}

function deserializeState(text) {
  let parsed;
  try { parsed = typeof text === 'string' ? JSON.parse(text) : text; }
  catch (_) { throw err('BAD_VERSION'); }
  if (!parsed || parsed.version !== 1) throw err('BAD_VERSION');
  return parsed;
}

module.exports = {
  createBookingSystem, serializeState, deserializeState,
  STATES, PASS_STATES, TRANSITIONS, passStatus
};
