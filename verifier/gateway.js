'use strict';
/** Deterministic in-memory gateway with CAS versions and fault injection. */
function makeGateway(seed, opts) {
  const options = opts || {};
  const failures = options.failures || {};
  const hooks = options.hooks || {};
  const trace = [];
  const slots = new Map();
  const passes = new Map();

  for (const s of seed.slots) {
    slots.set(s.storeId + '|' + s.slotId, {
      capacity: s.capacity, startsAt: Date.parse(s.startsAt),
      reserved: new Set(), version: 1
    });
  }
  for (const p of seed.passes) {
    passes.set(p.passId, {
      version: p.version || 1, remainingUses: p.remainingUses, frozenUses: p.frozenUses || 0
    });
  }

  function err(code) { const e = new Error(code); e.code = code; return e; }
  function fail(name) { if (failures[name]) throw err(failures[name]); }
  function record(name, args, ok, code) {
    trace.push({ name, ok, code: ok ? null : code, key: args.bookingId || args.slotId || args.passId || null, amountCents: args.amountCents });
  }
  const keyOf = (storeId, slotId) => storeId + '|' + slotId;

  const api = {
    trace,
    slotState(storeId, slotId) {
      const s = slots.get(keyOf(storeId, slotId));
      return s ? { capacity: s.capacity, reserved: s.reserved.size, version: s.version } : null;
    },
    passState(passId) {
      const p = passes.get(passId);
      return p ? { ...p } : null;
    },
    bumpSlot(storeId, slotId) {
      const s = slots.get(keyOf(storeId, slotId));
      if (s) s.version += 1;
    },
    slotQuery(args) {
      record('slotQuery', args, true);
      const s = slots.get(keyOf(args.storeId, args.slotId));
      if (!s) throw err('UNKNOWN_SLOT');
      return { ok: true, capacity: s.capacity, reserved: s.reserved.size, version: s.version, startsAt: s.startsAt };
    },
    slotReserve(args) {
      if (hooks.beforeSlotReserve) hooks.beforeSlotReserve(args);
      fail('slotReserve');
      const s = slots.get(keyOf(args.storeId, args.slotId));
      if (!s) { record('slotReserve', args, false, 'UNKNOWN_SLOT'); throw err('UNKNOWN_SLOT'); }
      if (args.expectedVersion !== s.version) {
        record('slotReserve', args, false, 'SLOT_CONFLICT'); throw err('SLOT_CONFLICT');
      }
      if (s.reserved.size >= s.capacity || s.reserved.has(args.bookingId)) {
        record('slotReserve', args, false, 'SLOT_FULL'); throw err('SLOT_FULL');
      }
      s.reserved.add(args.bookingId);
      s.version += 1;
      record('slotReserve', args, true);
      return { ok: true, version: s.version };
    },
    passLock(args) {
      fail('passLock');
      const p = passes.get(args.passId);
      if (!p) { record('passLock', args, false, 'UNKNOWN_PASS'); throw err('UNKNOWN_PASS'); }
      if (args.expectedVersion !== p.version) {
        record('passLock', args, false, 'PASS_CONFLICT'); throw err('PASS_CONFLICT');
      }
      if (p.remainingUses <= 0) { record('passLock', args, false, 'NO_USES'); throw err('NO_USES'); }
      p.remainingUses -= 1; p.frozenUses += 1; p.version += 1;
      record('passLock', args, true);
      return { ok: true, version: p.version, frozenUses: p.frozenUses, remainingUses: p.remainingUses };
    },
    bookingCreate(args) {
      fail('bookingCreate');
      record('bookingCreate', args, true);
      return { ok: true, createdAt: args.at };
    },
    slotRelease(args) {
      fail('slotRelease');
      const s = slots.get(keyOf(args.storeId, args.slotId));
      if (s) { s.reserved.delete(args.bookingId); s.version += 1; }
      record('slotRelease', args, true);
      return { ok: true, version: s ? s.version : null };
    },
    passUnfreeze(args) {
      fail('passUnfreeze');
      const p = passes.get(args.passId);
      if (p) { p.frozenUses -= 1; p.remainingUses += 1; p.version += 1; }
      record('passUnfreeze', args, true);
      return { ok: true, version: p ? p.version : null };
    },
    passRedeem(args) {
      fail('passRedeem');
      const p = passes.get(args.passId);
      if (p) { p.frozenUses -= 1; p.version += 1; }
      record('passRedeem', args, true);
      return { ok: true, version: p ? p.version : null };
    },
    refund(args) {
      fail('refund');
      record('refund', args, true);
      return { ok: true, units: args.units, amountCents: args.amountCents };
    },
    notify(args) {
      fail('notify');
      record('notify', args, true);
      return { ok: true };
    }
  };
  return api;
}

function makeAsyncGateway(sync) {
  const wrap = fn => (...args) => Promise.resolve().then(() => fn(...args));
  const out = { async: true, trace: sync.trace, slotState: sync.slotState, passState: sync.passState, bumpSlot: sync.bumpSlot };
  for (const name of ['slotQuery', 'slotReserve', 'passLock', 'bookingCreate',
    'slotRelease', 'passUnfreeze', 'passRedeem', 'refund', 'notify']) {
    out[name] = wrap(sync[name]);
  }
  return out;
}

module.exports = { makeGateway, makeScriptedGateway: makeGateway, makeAsyncGateway };
