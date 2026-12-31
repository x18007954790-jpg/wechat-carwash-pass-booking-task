'use strict';
const { err, passStatus } = require('../domain/bookingRules');

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

function createRepository(seed, initial) {
  const state = initial ? clone(initial)
    : { version: 1, stores: clone(seed.stores), slots: clone(seed.slots), passes: clone(seed.passes), bookings: [] };
  if (!state || state.version !== 1) throw err('BAD_VERSION');
  for (const p of state.passes) {
    if (!Array.isArray(p.history)) p.history = [];
    if (!p.status) p.status = passStatus(p, 0);
  }

  const findStore = id => state.stores.find(s => s.storeId === id) || null;
  const findSlot = id => state.slots.find(s => s.slotId === id) || null;
  const findPass = id => state.passes.find(p => p.passId === id) || null;
  const findBooking = id => state.bookings.find(b => b.bookingId === id) || null;

  function bookingsOf(passId) {
    return state.bookings.filter(b => b.passId === passId).sort((a, b) => a.createdAt - b.createdAt);
  }

  function putPass(pass, at) {
    pass.status = passStatus(pass, at);
    pass.version = (pass.version || 1) + 1;
    pass.history.push({ status: pass.status, at });
    return clone(pass);
  }

  function putBooking(booking) {
    state.bookings.push(booking);
    return clone(booking);
  }

  return {
    state,
    findStore, findSlot, findPass, findBooking, bookingsOf,
    putPass, putBooking,
    getSnapshot: () => clone(state)
  };
}

module.exports = { createRepository, clone };
