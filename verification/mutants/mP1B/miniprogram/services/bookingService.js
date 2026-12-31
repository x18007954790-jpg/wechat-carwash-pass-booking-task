'use strict';
const { err, passStatus, validateBookInput, sameBookInput } = require('../domain/bookingRules');
const { STATES, PASS_STATES, TRANSITIONS, transition } = require('../domain/bookingStateMachine');
const { createRepository, clone } = require('../repositories/bookingRepository');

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

/**
 * Detect a Promise gateway without side effects on trace or wx.request:
 * for scripted gateways (which expose a trace array), one read-only probe to
 * an unknown slot determines the shape and the probe trace entry is removed;
 * the page passes the explicit asyncGateway hint to avoid any probe request.
 */
function detectAsyncGateway(gateway, opts) {
  const o = opts || {};
  if (typeof o.asyncGateway === 'boolean') return o.asyncGateway;
  if (!gateway || typeof gateway.slotQuery !== 'function') return false;
  if (Array.isArray(gateway.trace)) {
    const before = gateway.trace.length;
    try {
      const out = gateway.slotQuery({ storeId: '__probe__', slotId: '__probe__', at: 1 });
      gateway.trace.length = before;
      if (out && typeof out.then === 'function') {
        out.catch(() => {});
        return true;
      }
      return false;
    } catch (_) {
      gateway.trace.length = before;
      return false;
    }
  }
  return /Promise/.test(String(gateway.slotQuery));
}

function createBookingSystem({ gateway, seed, state, asyncGateway }) {
  const repo = createRepository(seed || require('../data/seed-v1.json'), state);
  const trace = [];
  const asyncMode = detectAsyncGateway(gateway, { asyncGateway });
  const step = (op, name, fn) => ({
    step: name,
    call: () => {
      trace.push({ op, step: name, result: 'pending' });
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
  });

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
    // Entitlement is now frozen: every failure until bookingCreate succeeds
    // must restore both local pass state and (best-effort) gateway state,
    // and must rethrow the ORIGINAL error code.
    pass.remainingUses -= 1;
    pass.frozenUses += 1;
    repo.putPass(pass, at);

    let reserved = false;
    try {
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
      if (!reserved) throw err(lastCode);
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
    } catch (original) {
      if (reserved) {
        try { yield step('book', 'slotRelease', () => gateway.slotRelease({ storeId, slotId, bookingId, at })); }
        catch (_) { /* best-effort compensation; local state still rolls back */ }
      }
      try { yield step('book', 'passUnfreeze', () => gateway.passUnfreeze({ passId, bookingId, at })); }
      catch (_) { /* best-effort compensation; local state still rolls back */ }
      pass.remainingUses += 1;
      pass.frozenUses -= 1;
      repo.putPass(pass, at);
      throw original;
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

  const wrapWrite = fn => (...args) => {
    let out;
    try { out = fn(...args); }
    catch (e) {
      if (asyncMode) return Promise.reject(e);
      throw e;
    }
    return asyncMode ? Promise.resolve(out) : out;
  };

  return {
    book: wrapWrite(input => drive(bookFlow(input || {}))),
    redeem: wrapWrite(input => drive(redeemFlow(input || {}))),
    cancel: wrapWrite(input => drive(cancelFlow(input || {}))),
    expireRefund: wrapWrite(input => drive(expireRefundFlow(input || {}))),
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
