'use strict';
/**
 * Alternative correct implementation used as a verifier fixture.
 * Deliberately different structure: one class, Map-backed state, inline
 * validation and explicit transition tables; no solution/ modules imported.
 */
const STATES = ['CONFIRMED', 'REDEEMED', 'CANCELLED'];
const PASS_STATES = ['ACTIVE', 'FROZEN', 'EXPIRED', 'EXHAUSTED', 'REFUNDED'];
const TRANSITIONS = { CONFIRMED: ['REDEEMED', 'CANCELLED'], REDEEMED: [], CANCELLED: [] };

const E = c => { const e = new Error(c); e.code = c; return e; };
const clone = v => JSON.parse(JSON.stringify(v));

function drive(gen) {
  const step = r => {
    if (r.done) return r.value;
    let v;
    try { v = r.value.call(); } catch (e) { return step(gen.throw(e)); }
    return v && typeof v.then === 'function'
      ? v.then(x => step(gen.next(x)), e => step(gen.throw(e)))
      : step(gen.next(v));
  };
  return step(gen.next());
}

function detectAsync(gateway, hint) {
  if (typeof hint === 'boolean') return hint;
  if (!gateway || typeof gateway.slotQuery !== 'function') return false;
  if (Array.isArray(gateway.trace)) {
    const before = gateway.trace.length;
    try {
      const out = gateway.slotQuery({ storeId: '__probe__', slotId: '__probe__', at: 1 });
      gateway.trace.length = before;
      if (out && typeof out.then === 'function') { out.catch(() => {}); return true; }
      return false;
    } catch (_) { gateway.trace.length = before; return false; }
  }
  return /Promise/.test(String(gateway.slotQuery));
}

class BookingEngine {
  constructor({ gateway, seed, state, asyncGateway }) {
    this.gw = gateway;
    this.trace = [];
    this.asyncMode = detectAsync(gateway, asyncGateway);
    const st = state ? clone(state) : {
      version: 1, stores: clone(seed.stores), slots: clone(seed.slots),
      passes: clone(seed.passes), bookings: []
    };
    if (!st || st.version !== 1) throw E('BAD_VERSION');
    this.stores = new Map(st.stores.map(x => [x.storeId, x]));
    this.slots = new Map(st.slots.map(x => [x.slotId, x]));
    this.passes = new Map(st.passes.map(x => [x.passId, x]));
    this.bookings = new Map(st.bookings.map(x => [x.bookingId, x]));
    for (const p of this.passes.values()) {
      if (!Array.isArray(p.history)) p.history = [];
      if (!p.status) p.status = this.status(p, 0);
    }
  }
  call(op, name, fn) {
    this.trace.push({ op, step: name, result: 'pending' });
    const row = this.trace[this.trace.length - 1];
    const done = (ok, code) => { row.result = ok ? 'OK' : (code || 'GATEWAY_ERROR'); };
    let out;
    try { out = fn(); } catch (e) { done(false, e && e.code); throw e; }
    if (out && typeof out.then === 'function') {
      return out.then(v => { done(true); return v; }, e => { done(false, e && e.code); throw e; });
    }
    done(true);
    return out;
  }
  status(p, at) {
    if (p.status === 'REFUNDED') return 'REFUNDED';
    if (p.frozenUses > 0) return 'FROZEN';
    if (p.remainingUses <= 0 && p.frozenUses === 0) return 'EXHAUSTED';
    if (at >= Date.parse(p.expiresAt)) return 'EXPIRED';
    return 'ACTIVE';
  }
  savePass(p, at) {
    p.status = this.status(p, at);
    p.version = (p.version || 1) + 1;
    p.history.push({ status: p.status, at });
  }
  transition(b, next) {
    if (!TRANSITIONS[b.state] || !TRANSITIONS[b.state].includes(next)) throw E('BAD_STATUS');
    b.state = next;
    b.history.push({ state: next, at: b.updatedAt });
  }
  *bookFlow(i) {
    const c = (name, fn) => ({ step: name, call: () => this.call('book', name, fn) });
    const dup = this.bookings.get(i.bookingId);
    if (dup) {
      if (dup.customerId !== i.customerId || dup.passId !== i.passId ||
          dup.storeId !== i.storeId || dup.slotId !== i.slotId) throw E('DUPLICATE_ID');
      return clone(dup);
    }
    const st = this.stores.get(i.storeId), sl = this.slots.get(i.slotId), p = this.passes.get(i.passId);
    if (!st) throw E('UNKNOWN_STORE');
    if (!sl) throw E('UNKNOWN_SLOT');
    if (sl.storeId !== st.storeId) throw E('SLOT_STORE_MISMATCH');
    if (!p) throw E('UNKNOWN_PASS');
    if (p.customerId !== i.customerId) throw E('PASS_NOT_OWNER');
    if (i.at >= Date.parse(p.expiresAt)) throw E('PASS_EXPIRED');
    if (p.remainingUses <= 0) throw E('NO_USES');
    if (i.at >= Date.parse(sl.startsAt)) throw E('SLOT_PAST');
    if (!Number.isFinite(i.at)) throw E('BAD_AT');

    let q0 = yield c('slotQuery', () => this.gw.slotQuery({ storeId: i.storeId, slotId: i.slotId, at: i.at }));
    yield c('passLock', () => this.gw.passLock({ passId: i.passId, customerId: i.customerId, expectedVersion: p.version, at: i.at }));
    p.remainingUses -= 1; p.frozenUses += 1; this.savePass(p, i.at);

    let reserved = false;
    try {
      let q = q0, last = 'SLOT_CONFLICT';
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          yield c('slotReserve', () => this.gw.slotReserve({
            storeId: i.storeId, slotId: i.slotId, bookingId: i.bookingId, expectedVersion: q.version, at: i.at
          }));
          reserved = true; break;
        } catch (e) {
          last = (e && e.code) || 'GATEWAY_ERROR';
          if (last !== 'SLOT_CONFLICT') break;
          if (attempt < 2) q = yield c('slotQuery', () => this.gw.slotQuery({ storeId: i.storeId, slotId: i.slotId, at: i.at }));
        }
      }
      if (!reserved) throw E(last);
      const r = yield c('bookingCreate', () => this.gw.bookingCreate({ ...i }));
      const b = {
        bookingId: i.bookingId, customerId: i.customerId, passId: i.passId,
        storeId: i.storeId, slotId: i.slotId, state: 'CONFIRMED',
        createdAt: r.createdAt, updatedAt: i.at, history: [{ state: 'CONFIRMED', at: i.at }]
      };
      this.bookings.set(i.bookingId, b);
      try { yield c('notify', () => this.gw.notify({ customerId: i.customerId, bookingId: i.bookingId, kind: 'BOOKED', at: i.at })); }
      catch (_) {}
      return clone(b);
    } catch (original) {
      if (reserved) {
        try { yield c('slotRelease', () => this.gw.slotRelease({ storeId: i.storeId, slotId: i.slotId, bookingId: i.bookingId, at: i.at })); }
        catch (_) {}
      }
      try { yield c('passUnfreeze', () => this.gw.passUnfreeze({ passId: i.passId, bookingId: i.bookingId, at: i.at })); }
      catch (_) {}
      p.remainingUses += 1; p.frozenUses -= 1; this.savePass(p, i.at);
      throw original;
    }
  }
  *redeemFlow({ bookingId, at }) {
    const c = (name, fn) => ({ step: name, call: () => this.call('redeem', name, fn) });
    const b = this.bookings.get(bookingId);
    if (!b) throw E('UNKNOWN_BOOKING');
    if (b.state !== 'CONFIRMED') throw E('BAD_STATUS');
    if (at < Date.parse(this.slots.get(b.slotId).startsAt) - 900000) throw E('TOO_EARLY');
    if (!Number.isFinite(at)) throw E('BAD_AT');
    const p = this.passes.get(b.passId);
    yield c('passRedeem', () => this.gw.passRedeem({ passId: p.passId, bookingId, at }));
    b.updatedAt = at; this.transition(b, 'REDEEMED');
    p.frozenUses -= 1; this.savePass(p, at);
    return clone(b);
  }
  *cancelFlow({ bookingId, at }) {
    const c = (name, fn) => ({ step: name, call: () => this.call('cancel', name, fn) });
    const b = this.bookings.get(bookingId);
    if (!b) throw E('UNKNOWN_BOOKING');
    if (b.state !== 'CONFIRMED') throw E('BAD_STATUS');
    const p = this.passes.get(b.passId);
    yield c('slotRelease', () => this.gw.slotRelease({ storeId: b.storeId, slotId: b.slotId, bookingId, at }));
    try { yield c('passUnfreeze', () => this.gw.passUnfreeze({ passId: p.passId, bookingId, at })); }
    catch (e) {
      try {
        const q = yield c('slotQuery', () => this.gw.slotQuery({ storeId: b.storeId, slotId: b.slotId, at }));
        yield c('slotReserve', () => this.gw.slotReserve({
          storeId: b.storeId, slotId: b.slotId, bookingId, expectedVersion: q.version, at
        }));
      } catch (_) { throw E('COMPENSATION_FAILED'); }
      throw e;
    }
    b.updatedAt = at; this.transition(b, 'CANCELLED');
    p.frozenUses -= 1; p.remainingUses += 1; this.savePass(p, at);
    return clone(b);
  }
  *refundFlow({ passId, at }) {
    const c = (name, fn) => ({ step: name, call: () => this.call('expireRefund', name, fn) });
    const p = this.passes.get(passId);
    if (!p) throw E('UNKNOWN_PASS');
    if (p.status === 'REFUNDED') return clone(p);
    if (!Number.isFinite(at)) throw E('BAD_AT');
    if (at < Date.parse(p.expiresAt)) throw E('PASS_NOT_EXPIRED');
    if (p.frozenUses > 0) throw E('PASS_HAS_ACTIVE_HOLDS');
    const units = p.remainingUses;
    yield c('refund', () => this.gw.refund({ passId, units, amountCents: units * p.unitPriceCents, at }));
    p.remainingUses = 0; p.status = 'REFUNDED'; p.version += 1;
    p.history.push({ status: 'REFUNDED', at });
    return clone(p);
  }
}

function createBookingSystem(opts) {
  const eng = new BookingEngine(opts);
  const wrapWrite = fn => (...args) => {
    let out;
    try { out = fn(...args); }
    catch (e) { if (eng.asyncMode) return Promise.reject(e); throw e; }
    return eng.asyncMode ? Promise.resolve(out) : out;
  };
  return {
    book: wrapWrite(i => drive(eng.bookFlow(i || {}))),
    redeem: wrapWrite(i => drive(eng.redeemFlow(i || {}))),
    cancel: wrapWrite(i => drive(eng.cancelFlow(i || {}))),
    expireRefund: wrapWrite(i => drive(eng.refundFlow(i || {}))),
    getBooking: id => clone(eng.bookings.get(id) || null),
    listBookings: () => [...eng.bookings.values()].map(clone),
    getPass: id => clone(eng.passes.get(id) || null),
    exportState: () => clone({
      version: 1,
      stores: [...eng.stores.values()],
      slots: [...eng.slots.values()],
      passes: [...eng.passes.values()],
      bookings: [...eng.bookings.values()]
    }),
    trace: () => eng.trace.map(t => ({ ...t }))
  };
}

module.exports = {
  createBookingSystem,
  serializeState: s => { if (!s || s.version !== 1) throw E('BAD_VERSION'); return JSON.stringify(s); },
  deserializeState: t => {
    let o; try { o = typeof t === 'string' ? JSON.parse(t) : t; } catch (_) { throw E('BAD_VERSION'); }
    if (!o || o.version !== 1) throw E('BAD_VERSION');
    return o;
  },
  STATES, PASS_STATES, TRANSITIONS
};
