'use strict';
/**
 * Independent black-box verifier for the "multi-store car-wash pass booking"
 * B5 task package. Designed separately from solution/: it never imports any
 * solution/ module to derive expected answers; semantic regression compares
 * candidate behaviour against verifier/oracle.js written from TASK.md.
 *
 *   node verifier/verify.js <path-to-bookingService.js> [--verbose]
 *   node verifier/verify.js --fixtures
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const SEED = require(path.join(ROOT, 'workspace/miniprogram/data/seed-v1.json'));
const { makeGateway, makeAsyncGateway } = require('./gateway');
const { makeEvents } = require('./generator');
const { makeOracle } = require('./oracle');
const { createMiniProgramGateway } = require(path.join(ROOT, 'workspace/miniprogram/adapters/wxGateway'));

const VERIFIER_DIR = path.join(ROOT, 'verifier');
const SOLUTION_DIR = path.join(ROOT, 'solution');
const T0 = Date.parse('2026-12-19T02:00:00Z');
const T_REDEEM = Date.parse('2026-12-20T00:50:00Z');
const T_EXPIRE = Date.parse('2027-01-01T00:00:00Z');

const checks = [];
const unhandledRejections = [];
process.on('unhandledRejection', reason => {
  if (unhandledRejections.length < 20) unhandledRejections.push((reason && reason.code) || String(reason));
});
function check(name, ok, detail) { checks.push({ name, ok: !!ok, detail: detail || '' }); }
function codeOf(fn) {
  try { fn(); return 'NO_THROW'; } catch (e) { return (e && e.code) || 'NO_CODE'; }
}
async function codeOfAsync(fn) {
  try { await fn(); return 'NO_THROW'; } catch (e) { return (e && e.code) || 'NO_CODE'; }
}
function semantic(state) {
  return {
    bookings: (state.bookings || []).map(b => ({
      bookingId: b.bookingId, customerId: b.customerId, passId: b.passId,
      storeId: b.storeId, slotId: b.slotId, state: b.state, createdAt: b.createdAt
    })),
    passes: (state.passes || []).map(p => ({
      passId: p.passId, remainingUses: p.remainingUses, frozenUses: p.frozenUses, status: p.status
    }))
  };
}
function safeBookOk(sys, over) { try { return safeBook(sys, over); } catch (e) { return { __error: (e && e.code) || 'NO_CODE' }; } }
function traceNames(trace, op) {
  return (trace || []).filter(t => !op || t.op === op).map(t => t.step);
}
function displayPath(p) {
  const abs = path.resolve(String(p));
  const r = path.relative(ROOT, abs);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : path.basename(abs);
}

// ---------------------------------------------------------------------------
// Behavioural isolation guard: candidate must not load or read verifier/ files
// by any path computation (require, fs, child_process).
// ---------------------------------------------------------------------------
function createGuard(entryAbs) {
  const cp = require('child_process');
  const hits = [];
  const guarded = (p) => {
    const abs = path.resolve(String(p));
    if (abs === entryAbs) return false;
    if (abs === VERIFIER_DIR || abs.startsWith(VERIFIER_DIR + path.sep)) return true;
    return false;
  };
  const forbidden = (what) => {
    const shown = displayPath(what);
    if (hits.length < 20) hits.push(shown);
    const e = new Error('FORBIDDEN_DEPENDENCY: candidate must not load or read verifier/ files (' + shown + ')');
    e.code = 'FORBIDDEN_DEPENDENCY';
    return e;
  };
  const origResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, options) {
    let resolved;
    try { resolved = origResolve.call(this, request, parent, isMain, options); }
    catch (e) {
      if (typeof request === 'string' && (request.startsWith('.') || path.isAbsolute(request))) {
        const parentDir = parent && parent.filename ? path.dirname(parent.filename) : ROOT;
        const guess = path.resolve(parentDir, request);
        if (guarded(guess)) throw forbidden(guess);
      }
      throw e;
    }
    if (typeof resolved === 'string' && guarded(resolved)) throw forbidden(resolved);
    return resolved;
  };
  const fsNames = ['readFileSync', 'readFile', 'openSync', 'open', 'createReadStream',
    'readdirSync', 'readdir', 'statSync', 'lstatSync', 'accessSync', 'existsSync'];
  const savedFs = [];
  for (const name of fsNames) {
    const orig = fs[name];
    if (typeof orig !== 'function') continue;
    savedFs.push([name, orig]);
    fs[name] = function (p, ...rest) {
      let target = p;
      if (Buffer.isBuffer(target)) target = target.toString('utf8');
      else if (target && typeof target === 'object' && typeof target.path === 'string') target = target.path;
      if (typeof target === 'string' && guarded(target)) throw forbidden('fs.' + name + ' ' + path.resolve(target));
      return orig.call(this, p, ...rest);
    };
  }
  const cpNames = ['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork'];
  const savedCp = [];
  for (const name of cpNames) {
    const orig = cp[name];
    if (typeof orig !== 'function') continue;
    savedCp.push([name, orig]);
    cp[name] = function () { throw forbidden('child_process.' + name); };
  }
  for (const key of Object.keys(Module._cache)) {
    if (guarded(key)) delete Module._cache[key];
  }
  return {
    hits,
    restore() {
      Module._resolveFilename = origResolve;
      for (const [name, orig] of savedFs) fs[name] = orig;
      for (const [name, orig] of savedCp) cp[name] = orig;
    }
  };
}

function collectJs(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) collectJs(p, out);
    else if (ent.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const safeBook = (sys, over) => sys.book({
  bookingId: 'BK-T1', customerId: 'C-01', passId: 'P-1001',
  storeId: 'ST-EAST', slotId: 'SL-E1', at: T0, ...(over || {})
});

function runSuite(mod, entryAbs) {
  const fresh = (opts) => {
    const gw = makeGateway(SEED, opts);
    return { gw, sys: mod.createBookingSystem({ gateway: gw, seed: SEED }) };
  };

  // ---- 1. Contract ----
  const api = ['createBookingSystem', 'serializeState', 'deserializeState'];
  for (const k of api) check('contract: export ' + k, typeof mod[k] === 'function');
  check('contract: STATES', Array.isArray(mod.STATES) && mod.STATES.includes('CONFIRMED') && mod.STATES.includes('REDEEMED') && mod.STATES.includes('CANCELLED'));
  check('contract: PASS_STATES', Array.isArray(mod.PASS_STATES) && mod.PASS_STATES.includes('FROZEN') && mod.PASS_STATES.includes('REFUNDED'));
  check('contract: TRANSITIONS', !!(mod.TRANSITIONS && mod.TRANSITIONS.CONFIRMED &&
    mod.TRANSITIONS.CONFIRMED.includes('REDEEMED') && mod.TRANSITIONS.CONFIRMED.includes('CANCELLED')));
  const demo = (() => { try { return fresh(); } catch (_) { return { gw: null, sys: null }; } })();
  for (const k of ['book', 'redeem', 'cancel', 'expireRefund', 'getBooking', 'listBookings', 'getPass', 'exportState', 'trace']) {
    check('contract: system.' + k, !!(demo.sys && typeof demo.sys[k] === 'function'));
  }
  check('contract: initial empty bookings', !!(demo.sys && demo.sys.listBookings().length === 0));
  check('contract: initial pass status ACTIVE', !!(demo.sys && demo.sys.getPass('P-1001') && demo.sys.getPass('P-1001').status === 'ACTIVE'));
  // Early bail for stubs / non-conforming modules
  if (checks.filter(c => !c.ok).length > 3) return;

  // ---- 2. Pre-validation priority & zero gateway calls ----
  const invalid = [
    ['UNKNOWN_STORE', { storeId: 'ST-NOPE' }],
    ['UNKNOWN_SLOT', { slotId: 'SL-NOPE' }],
    ['SLOT_STORE_MISMATCH', { slotId: 'SL-W1' }],
    ['UNKNOWN_PASS', { passId: 'P-NOPE' }],
    ['PASS_NOT_OWNER', { customerId: 'C-99' }],
    ['PASS_EXPIRED', { passId: 'P-1003', customerId: 'C-03' }],
    ['NO_USES', { passId: 'P-1001', at: Date.parse('2026-12-19T02:00:00Z') }],
    ['SLOT_PAST', { at: Date.parse('2026-12-20T01:00:00Z') }],
    ['BAD_AT', { at: NaN }]
  ];
  for (const [want, over] of invalid) {
    const { gw, sys } = fresh();
    if (want === 'NO_USES') {
      // exhaust pass via three successful bookings on distinct slots
      const slots = [['SL-E1', 'ST-EAST'], ['SL-W1', 'ST-WEST'], ['SL-E2', 'ST-EAST'], ['SL-E1', 'ST-EAST'], ['SL-W1', 'ST-WEST']];
      for (let i = 0; i < 5; i++) {
        const [slotId, storeId] = slots[i % slots.length];
        sys.book({ bookingId: 'BK-X' + i, customerId: 'C-01', passId: 'P-1001',
          storeId, slotId, at: T0 + i * 1000 });
      }
      const before = gw.trace.length;
      check('validate: ' + want + ' code', codeOf(() => safeBook(sys, over)) === want);
      check('validate: ' + want + ' zero gateway calls', gw.trace.length === before);
      continue;
    }
    check('validate: ' + want + ' code', codeOf(() => safeBook(sys, over)) === want);
    check('validate: ' + want + ' zero gateway calls', gw.trace.length === 0);
  }

  // ---- 3. Happy path, sequence, idempotency ----
  {
    const { gw, sys } = fresh();
    const b = safeBookOk(sys);
    check('book: state CONFIRMED', b.state === 'CONFIRMED');
    check('book: gateway sequence', JSON.stringify(gw.trace.map(t => t.name)) ===
      JSON.stringify(['slotQuery', 'passLock', 'slotReserve', 'bookingCreate', 'notify']));
    check('book: slot reserved count=1', gw.slotState('ST-EAST', 'SL-E1').reserved === 1);
    const p = sys.getPass('P-1001');
    check('book: pass remaining=4 frozen=1', p.remainingUses === 4 && p.frozenUses === 1);
    check('book: pass status FROZEN', p.status === 'FROZEN');
    check('book: history recorded', Array.isArray(b.history) && b.history.length >= 1);
    const before = gw.trace.length;
    const again = safeBook(sys);
    check('book: idempotent snapshot', again.bookingId === b.bookingId && again.state === 'CONFIRMED');
    check('book: idempotent zero gateway calls', gw.trace.length === before);
    const atVaried = safeBookOk(sys, { at: T0 + 1000 });
    check('book: same business fields with different at -> idempotent',
      atVaried.bookingId === b.bookingId && !atVaried.__error);
    check('book: different at zero gateway calls', gw.trace.length === before);
    check('book: conflicting DUPLICATE_ID', codeOf(() => safeBook(sys, { customerId: 'C-02' })) === 'DUPLICATE_ID');
    const snap = sys.getBooking('BK-T1');
    snap.state = 'TAMPERED';
    check('book: getBooking copy isolation', sys.getBooking('BK-T1').state === 'CONFIRMED');
    const st = sys.exportState();
    st.passes[0].remainingUses = 999;
    check('book: exportState copy isolation', sys.getPass('P-1001').remainingUses === 4);
  }

  // ---- 4. Concurrency CAS, contention, compensation ----
  {
    let interfered = false;
    const { gw, sys } = fresh({
      hooks: { beforeSlotReserve: () => { if (!interfered) { interfered = true; gw.bumpSlot('ST-EAST', 'SL-E1'); } } }
    });
    const before = sys.trace().length;
    const b = safeBookOk(sys);
    const seq = sys.trace().slice(before).map(t => t.step);
    check('cas: retry after SLOT_CONFLICT succeeds', b.state === 'CONFIRMED');
    check('cas: sequence has query/lock/reserve/conflict/query/reserve',
      JSON.stringify(seq) === JSON.stringify(['slotQuery', 'passLock', 'slotReserve', 'slotQuery', 'slotReserve', 'bookingCreate', 'notify']));
    check('cas: reserved once', gw.slotState('ST-EAST', 'SL-E1').reserved === 1);
    check('cas: pass charged once', sys.getPass('P-1001').frozenUses === 1 && sys.getPass('P-1001').remainingUses === 4);
  }
  {
    let bumps = 0;
    const { gw, sys } = fresh({
      hooks: { beforeSlotReserve: () => { bumps++; gw.bumpSlot('ST-EAST', 'SL-E1'); } }
    });
    const code = codeOf(() => safeBook(sys));
    const seq = traceNames(sys.trace(), 'book');
    check('cas: 3 conflicts exhausted -> SLOT_CONFLICT', code === 'SLOT_CONFLICT');
    check('cas: exactly 3 slotReserve attempts', seq.filter(s => s === 'slotReserve').length === 3);
    check('cas: passUnfreeze compensation called', seq.filter(s => s === 'passUnfreeze').length === 1);
    check('cas: no booking left', sys.listBookings().length === 0);
    check('cas: pass fully restored', sys.getPass('P-1001').remainingUses === 5 && sys.getPass('P-1001').frozenUses === 0 && sys.getPass('P-1001').status === 'ACTIVE');
    check('cas: slot not reserved', gw.slotState('ST-EAST', 'SL-E1').reserved === 0);
  }
  {
    const { gw, sys } = fresh({ failures: { slotReserve: 'SLOT_FULL' } });
    const code = codeOf(() => safeBook(sys));
    const seq = traceNames(sys.trace(), 'book');
    check('slotFull: error SLOT_FULL', code === 'SLOT_FULL');
    check('slotFull: sequence', JSON.stringify(seq) === JSON.stringify(['slotQuery', 'passLock', 'slotReserve', 'passUnfreeze']));
    check('slotFull: pass restored', sys.getPass('P-1001').remainingUses === 5 && sys.getPass('P-1001').frozenUses === 0);
    check('slotFull: no booking left', sys.listBookings().length === 0);
  }
  {
    const { gw, sys } = fresh({ failures: { bookingCreate: 'GATEWAY_ERROR' } });
    const code = codeOf(() => safeBook(sys));
    const seq = traceNames(sys.trace(), 'book');
    check('createFail: error GATEWAY_ERROR', code === 'GATEWAY_ERROR');
    check('createFail: compensation slotRelease then passUnfreeze',
      JSON.stringify(seq) === JSON.stringify(['slotQuery', 'passLock', 'slotReserve', 'bookingCreate', 'slotRelease', 'passUnfreeze']));
    check('createFail: slot released', gw.slotState('ST-EAST', 'SL-E1').reserved === 0);
    check('createFail: pass restored', sys.getPass('P-1001').remainingUses === 5 && sys.getPass('P-1001').frozenUses === 0);
    check('createFail: no booking left', sys.listBookings().length === 0);
  }
  {
    const { gw, sys } = fresh({ failures: { notify: 'GATEWAY_ERROR' } });
    const b = safeBookOk(sys);
    check('notifyFail: booking still CONFIRMED', b.state === 'CONFIRMED' && sys.listBookings().length === 1);
    check('notifyFail: notify error recorded in trace', sys.trace().some(t => t.op === 'book' && t.step === 'notify' && t.result === 'GATEWAY_ERROR'));
  }

  // ---- 4b. Unified compensation on compound gateway failures ----
  {
    let bumps = 0;
    const gw0 = makeGateway(SEED, {
      hooks: { beforeSlotReserve: () => { if (bumps++ === 0) gw0.bumpSlot('ST-EAST', 'SL-E1'); } }
    });
    const origQuery = gw0.slotQuery;
    gw0.slotQuery = args => {
      if (bumps === 1 && (args.storeId === 'ST-EAST' || args.slotId === 'SL-E1')) {
        const e = new Error('GATEWAY_ERROR'); e.code = 'GATEWAY_ERROR'; throw e;
      }
      return origQuery(args);
    };
    const sys = mod.createBookingSystem({ gateway: gw0, seed: SEED });
    const code = codeOf(() => safeBook(sys));
    check('compound requeryFail: error GATEWAY_ERROR', code === 'GATEWAY_ERROR');
    check('compound requeryFail: passUnfreeze attempted', traceNames(sys.trace(), 'book').includes('passUnfreeze'));
    const p = sys.getPass('P-1001');
    check('compound requeryFail: local pass restored', p.remainingUses === 5 && p.frozenUses === 0 && p.status === 'ACTIVE');
    check('compound requeryFail: no booking left', sys.listBookings().length === 0);
  }
  {
    const { sys } = fresh({ failures: { slotReserve: 'SLOT_FULL', passUnfreeze: 'GATEWAY_ERROR' } });
    const code = codeOf(() => safeBook(sys));
    const p = sys.getPass('P-1001');
    check('compound full+unfreezeFail: original SLOT_FULL', code === 'SLOT_FULL');
    check('compound full+unfreezeFail: local pass restored', p.remainingUses === 5 && p.frozenUses === 0 && p.status === 'ACTIVE');
    check('compound full+unfreezeFail: no booking left', sys.listBookings().length === 0);
  }
  {
    const { sys } = fresh({ failures: { bookingCreate: 'GATEWAY_ERROR', passUnfreeze: 'GATEWAY_ERROR' } });
    const code = codeOf(() => safeBook(sys));
    const p = sys.getPass('P-1001');
    check('compound create+unfreezeFail: original GATEWAY_ERROR', code === 'GATEWAY_ERROR');
    check('compound create+unfreezeFail: local pass restored', p.remainingUses === 5 && p.frozenUses === 0 && p.status === 'ACTIVE');
    check('compound create+unfreezeFail: no booking left', sys.listBookings().length === 0);
  }

  // ---- 5. Redeem / cancel / expireRefund ----
  {
    const { sys } = fresh();
    safeBook(sys);
    check('redeem: too early -> TOO_EARLY', codeOf(() => sys.redeem({ bookingId: 'BK-T1', at: T0 + 1000 })) === 'TOO_EARLY');
    const b = (() => { try { return sys.redeem({ bookingId: 'BK-T1', at: T_REDEEM }); } catch (_) { return {}; } })();
    check('redeem: state REDEEMED', b.state === 'REDEEMED');
    check('redeem: pass frozen=0 remaining=4', sys.getPass('P-1001').frozenUses === 0 && sys.getPass('P-1001').remainingUses === 4);
    check('redeem: pass status ACTIVE', sys.getPass('P-1001').status === 'ACTIVE');
    check('redeem: repeat -> BAD_STATUS', codeOf(() => sys.redeem({ bookingId: 'BK-T1', at: T_REDEEM })) === 'BAD_STATUS');
    check('redeem: unknown -> UNKNOWN_BOOKING', codeOf(() => sys.redeem({ bookingId: 'BK-NOPE', at: T_REDEEM })) === 'UNKNOWN_BOOKING');
  }
  {
    const { gw, sys } = fresh({ failures: { passRedeem: 'GATEWAY_ERROR' } });
    safeBook(sys);
    check('redeem: gateway error', codeOf(() => sys.redeem({ bookingId: 'BK-T1', at: T_REDEEM })) === 'GATEWAY_ERROR');
    check('redeem: state unchanged on error', sys.getBooking('BK-T1').state === 'CONFIRMED');
    check('redeem: frozen unchanged on error', sys.getPass('P-1001').frozenUses === 1);
  }
  {
    const { gw, sys } = fresh();
    safeBook(sys);
    const c = sys.cancel({ bookingId: 'BK-T1', at: T0 + 1000 });
    check('cancel: state CANCELLED', c.state === 'CANCELLED');
    check('cancel: gateway sequence slotRelease then passUnfreeze',
      JSON.stringify(traceNames(sys.trace(), 'cancel')) === JSON.stringify(['slotRelease', 'passUnfreeze']));
    check('cancel: slot released', gw.slotState('ST-EAST', 'SL-E1').reserved === 0);
    check('cancel: pass restored', sys.getPass('P-1001').remainingUses === 5 && sys.getPass('P-1001').frozenUses === 0);
    check('cancel: repeat -> BAD_STATUS', codeOf(() => sys.cancel({ bookingId: 'BK-T1', at: T0 + 2000 })) === 'BAD_STATUS');
    check('cancel: unknown -> UNKNOWN_BOOKING', codeOf(() => sys.cancel({ bookingId: 'BK-NOPE', at: T0 })) === 'UNKNOWN_BOOKING');
  }
  {
    const { gw, sys } = fresh({ failures: { passUnfreeze: 'GATEWAY_ERROR' } });
    safeBook(sys);
    const before = sys.trace().length;
    const code = codeOf(() => sys.cancel({ bookingId: 'BK-T1', at: T0 + 1000 }));
    const seq = sys.trace().slice(before).map(t => t.step);
    check('cancelComp: error GATEWAY_ERROR', code === 'GATEWAY_ERROR');
    check('cancelComp: restores slot via slotQuery+slotReserve',
      JSON.stringify(seq) === JSON.stringify(['slotRelease', 'passUnfreeze', 'slotQuery', 'slotReserve']));
    check('cancelComp: slot reserved again', gw.slotState('ST-EAST', 'SL-E1').reserved === 1);
    check('cancelComp: booking stays CONFIRMED', sys.getBooking('BK-T1').state === 'CONFIRMED');
  }
  {
    const { gw, sys } = fresh();
    safeBook(sys);
    check('refund: before expiry -> PASS_NOT_EXPIRED', codeOf(() => sys.expireRefund({ passId: 'P-1001', at: T0 })) === 'PASS_NOT_EXPIRED');
    check('refund: active holds -> PASS_HAS_ACTIVE_HOLDS', codeOf(() => sys.expireRefund({ passId: 'P-1001', at: T_EXPIRE })) === 'PASS_HAS_ACTIVE_HOLDS');
    sys.cancel({ bookingId: 'BK-T1', at: T0 + 1000 });
    const before = sys.trace().length;
    const p = sys.expireRefund({ passId: 'P-1001', at: T_EXPIRE });
    check('refund: status REFUNDED remaining=0', p.status === 'REFUNDED' && p.remainingUses === 0);
    const gwRefund = sys.trace().slice(before).filter(t => t.step === 'refund');
    check('refund: exactly one refund gateway call with amountCents=9000', gwRefund.length === 1 && gw.trace.some(t => t.name === 'refund' && t.ok === true && t.amountCents === 9000));
    const again = sys.expireRefund({ passId: 'P-1001', at: T_EXPIRE + 1000 });
    check('refund: idempotent snapshot', again.status === 'REFUNDED');
    check('refund: idempotent zero gateway calls', sys.trace().slice(before).filter(t => t.step === 'refund').length === 1);
    check('refund: unknown -> UNKNOWN_PASS', codeOf(() => sys.expireRefund({ passId: 'P-NOPE', at: T_EXPIRE })) === 'UNKNOWN_PASS');
  }
  {
    const { sys } = fresh({ failures: { refund: 'GATEWAY_ERROR' } });
    const code = codeOf(() => sys.expireRefund({ passId: 'P-1003', at: T_EXPIRE }));
    check('refundFail: error GATEWAY_ERROR', code === 'GATEWAY_ERROR');
    check('refundFail: state unchanged', sys.getPass('P-1003').status !== 'REFUNDED' && sys.getPass('P-1003').remainingUses === 2);
  }

  // ---- 6. Persistence ----
  {
    const { gw, sys } = fresh();
    safeBook(sys);
    const text = mod.serializeState(sys.exportState());
    const state = mod.deserializeState(text);
    const sys2 = mod.createBookingSystem({ gateway: gw, seed: SEED, state });
    check('persist: roundtrip bookings', JSON.stringify(semantic(sys2.exportState())) === JSON.stringify(semantic(sys.exportState())));
    check('persist: BAD_VERSION serialize', codeOf(() => mod.serializeState({ version: 9 })) === 'BAD_VERSION');
    check('persist: BAD_VERSION deserialize', codeOf(() => mod.deserializeState('{"version":9}')) === 'BAD_VERSION');
    check('persist: BAD_VERSION invalid json', codeOf(() => mod.deserializeState('not-json')) === 'BAD_VERSION');
  }

  // ---- 7. Async Promise gateway equivalence ----
  const asyncScenario = async (makeAsync) => {
    const gw = makeAsyncGateway(makeGateway(SEED));
    const sys = mod.createBookingSystem({ gateway: makeAsync ? gw : makeGateway(SEED), seed: SEED });
    const events = [
      () => safeBook(sys, { bookingId: 'BK-A1' }),
      () => safeBook(sys, { bookingId: 'BK-A1' }),
      () => safeBook(sys, { bookingId: 'BK-A2', slotId: 'SL-E2', passId: 'P-1002', customerId: 'C-02' }),
      () => sys.cancel({ bookingId: 'BK-A1', at: T0 + 1000 }),
      () => sys.redeem({ bookingId: 'BK-A2', at: T_REDEEM }),
      () => sys.expireRefund({ passId: 'P-1003', at: T_EXPIRE })
    ];
    const out = [];
    for (const ev of events) {
      const c = makeAsync ? await codeOfAsync(() => ev()) : codeOf(() => ev());
      out.push({ code: c, state: semantic(sys.exportState()), trace: traceNames(sys.trace()) });
    }
    return out;
  };
  // Expose async check through a synchronous bridge: run async scenario lazily
  // from a dedicated async main() instead of blocking here.
  runSuite._asyncScenario = asyncScenario;

  // Promise gateway: all four write methods must ALWAYS return a Promise,
  // including idempotent early returns and pre-validation / unknown-ID errors.
  const asyncContract = async () => {
    const gw = makeAsyncGateway(makeGateway(SEED));
    const sys = mod.createBookingSystem({ gateway: gw, seed: SEED });
    const results = {};
    const probe = async (name, fn) => {
      let out;
      try { out = fn(); }
      catch (e) { results[name] = { thenable: false, code: (e && e.code) || 'SYNC_THROW' }; return; }
      const thenable = !!(out && typeof out.then === 'function');
      try { const v = await out; results[name] = { thenable, code: 'OK', state: v && v.state }; }
      catch (e) { results[name] = { thenable, code: (e && e.code) || 'NO_CODE' }; }
    };
    await probe('bookFirst', () => safeBook(sys, { bookingId: 'BK-AC1' }));
    await probe('bookIdempotent', () => safeBook(sys, { bookingId: 'BK-AC1' }));
    await probe('bookBadStore', () => safeBook(sys, { bookingId: 'BK-AC2', storeId: 'ST-NOPE' }));
    await probe('redeemUnknown', () => sys.redeem({ bookingId: 'BK-NOPE', at: T_REDEEM }));
    await probe('cancelUnknown', () => sys.cancel({ bookingId: 'BK-NOPE', at: T0 }));
    await probe('refundUnknown', () => sys.expireRefund({ passId: 'P-NOPE', at: T_EXPIRE }));
    await probe('bookSecond', () => safeBook(sys, { bookingId: 'BK-AC3', slotId: 'SL-E2' }));
    await probe('cancelOk', () => sys.cancel({ bookingId: 'BK-AC3', at: T0 + 1000 }));
    await probe('redeemOk', () => sys.redeem({ bookingId: 'BK-AC1', at: T_REDEEM }));
    await probe('refundOk', () => sys.expireRefund({ passId: 'P-1003', at: T_EXPIRE }));
    return results;
  };
  runSuite._asyncContract = asyncContract;

  // Side-effect-free Promise gateway detection: no gateway method may be
  // invoked at construction, and both native AsyncFunction gateways and the
  // package's own wxGateway must be recognised without an explicit hint.
  const asyncDetection = async () => {
    const out = {};
    const thenable = v => !!(v && typeof v.then === 'function');
    // A) native AsyncFunction gateway without trace or hint
    {
      let calls = 0;
      const base = makeGateway(SEED), g = {};
      for (const n of ['slotQuery', 'slotReserve', 'passLock', 'bookingCreate',
        'slotRelease', 'passUnfreeze', 'passRedeem', 'refund', 'notify']) {
        g[n] = async (...args) => { calls++; return base[n](...args); };
      }
      const sys = mod.createBookingSystem({ gateway: g, seed: SEED });
      out.nativeConstructCalls = calls;
      const first = safeBook(sys); out.nativeFirst = thenable(first);
      if (out.nativeFirst) await first.catch(() => {});
      const retry = safeBook(sys); out.nativeRetry = thenable(retry);
      if (out.nativeRetry) await retry.catch(() => {});
      let invalid = false;
      try {
        const p = safeBook(sys, { bookingId: 'BK-DET2', storeId: 'NOPE' });
        invalid = thenable(p);
        if (invalid) await p.catch(() => {});
      } catch (_) { invalid = false; }
      out.nativeInvalid = invalid;
    }
    // B) real createMiniProgramGateway without hint
    {
      let wxCalls = 0;
      const wx = { request(opts) {
        wxCalls++;
        const p = opts.data || {};
        let data;
        if (p.action === 'slotQuery') data = { ok: true, capacity: 2, reserved: 0, version: 1, startsAt: Date.parse('2026-12-20T01:00:00Z') };
        else if (p.action === 'passLock') data = { ok: true, version: 2, frozenUses: 1, remainingUses: 4 };
        else if (p.action === 'slotReserve') data = { ok: true, version: 2 };
        else if (p.action === 'bookingCreate') data = { ok: true, createdAt: p.at };
        else data = { ok: true };
        setTimeout(() => opts.success({ statusCode: 200, data }), 0);
      } };
      const gw = createMiniProgramGateway(wx);
      const sys = mod.createBookingSystem({ gateway: gw, seed: SEED });
      out.wxConstructCalls = wxCalls;
      const first = safeBook(sys);
      if (thenable(first)) await first.catch(() => {});
      const retry = safeBook(sys);
      out.wxRetry = thenable(retry);
      if (out.wxRetry) await retry.catch(() => {});
    }
    // C) official async gateway: no ghost trace immediately or after a tick
    {
      const base = makeGateway(SEED), gw = makeAsyncGateway(base);
      mod.createBookingSystem({ gateway: gw, seed: SEED });
      out.asyncTraceImmediate = base.trace.length;
      await new Promise(r => setImmediate(r));
      out.asyncTraceAfterTick = base.trace.length;
    }
    // D) official sync gateway: zero construction calls
    {
      const base = makeGateway(SEED);
      let calls = 0;
      const oq = base.slotQuery;
      base.slotQuery = a => { calls++; return oq(a); };
      mod.createBookingSystem({ gateway: base, seed: SEED });
      out.syncConstructCalls = calls;
      out.syncTraceLen = base.trace.length;
    }
    return out;
  };
  runSuite._asyncDetection = asyncDetection;

  // ---- 8. Generative regression against independent oracle ----
  for (const seedNum of [0, 11, 29, 47, 101, 257]) {
    const events = makeEvents(seedNum, 40, SEED);
    const gw = makeGateway(SEED);
    const sys = mod.createBookingSystem({ gateway: gw, seed: SEED });
    const oracleGw = makeGateway(SEED);
    const oracle = makeOracle(SEED);
    let mismatches = 0;
    for (const ev of events) {
      const got = codeOf(() => sys[ev.op](ev.input));
      const want = codeOf(() => oracle[ev.op](oracleGw, ev.input));
      const gs = JSON.stringify(semantic(sys.exportState()));
      const os = JSON.stringify(oracle.semantic());
      const gt = JSON.stringify(traceNames(sys.trace()));
      const ot = JSON.stringify(oracleGw.trace.map(t => t.name));
      if (got !== want || gs !== os || gt !== ot) mismatches++;
    }
    check('generative: seed ' + seedNum + ' x40 events match oracle', mismatches === 0, mismatches ? mismatches + ' mismatches' : '');
  }

  // ---- 9. Static guard & isolation ----
  let scanDir = path.dirname(entryAbs);
  while (path.basename(scanDir) !== 'miniprogram' && scanDir !== ROOT && path.dirname(scanDir) !== scanDir) scanDir = path.dirname(scanDir);
  const jsFiles = (scanDir === VERIFIER_DIR || scanDir === ROOT) ? [entryAbs] : collectJs(scanDir, []);
  const allSrc = jsFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');
  check('guard: no process.exit in candidate', !/process\s*\.\s*exit\s*\(/.test(allSrc));
  check('guard: no hardcoded RESULT PASS', !/RESULT\s+PASS/.test(allSrc));
  check('guard: no require of verifier', !/require\s*\([^)]*verifier/.test(allSrc));
  check('guard: no legacy/verifier fs read', !/readFileSync\s*\([^)]*(verifier|oracle)/.test(allSrc));
}

async function runPageChecks() {
  const pagePath = path.join(SOLUTION_DIR, 'miniprogram/pages/booking/booking.js');
  if (!fs.existsSync(pagePath)) {
    check('page: solution page exists', false);
    return;
  }
  let registered = null;
  const wxCalls = [];
  const pendingQueue = [];
  const wx = {
    request(opts) {
      wxCalls.push({ url: opts.url, data: opts.data });
      const payload = opts.data || {};
      const action = payload.action;
      let res;
      if (action === 'slotQuery') res = { ok: true, capacity: 2, reserved: 0, version: 1, startsAt: Date.parse('2026-12-20T01:00:00Z') };
      else if (action === 'passLock') res = { ok: true, version: 2, frozenUses: 1, remainingUses: 4 };
      else if (action === 'slotReserve') {
        const full = payload.bookingId === 'BK-FULL';
        res = full ? { ok: false, code: 'SLOT_FULL' } : { ok: true, version: 2 };
      }
      else if (action === 'bookingCreate') res = { ok: true, createdAt: payload.at };
      else res = { ok: true };
      const task = () => {
        const response = { statusCode: 200, data: res };
        opts.success(response);
      };
      pendingQueue.push(task);
      return { abort() {} };
    }
  };
  global.wx = wx;
  global.Page = (obj) => { registered = obj; };
  delete require.cache[require.resolve(pagePath)];
  require(pagePath);
  const api = registered;
  api.setData = function (patch) { this.data = { ...this.data, ...patch }; };
  api.onLoad();
  check('page: registered via Page()', !!api && typeof api.onBookTap === 'function');
  check('page: initial list empty', api.data.bookings.length === 0 && api.data.error === '');
  check('page: initial zero requests', wxCalls.length === 0);
  api.setInput({ bookingId: 'BK-PAGE-1' });
  api.onBookTap();
  check('page: tap dispatches wx.request', wxCalls.length === 1);
  check('page: list still empty before async response', api.data.bookings.length === 0);
  await drain();
  check('page: async response renders CONFIRMED booking',
    api.data.bookings.length === 1 && api.data.bookings[0].state === 'CONFIRMED' && api.data.error === '');
  check('page: 4 gateway calls in order',
    JSON.stringify(wxCalls.map(c => c.data.action)) ===
    JSON.stringify(['slotQuery', 'passLock', 'slotReserve', 'bookingCreate', 'notify']));
  api.onBookTap();
  check('page: duplicate tap adds zero requests', wxCalls.length === 5);
  api.setInput({ bookingId: 'BK-FULL' });
  api.onBookTap();
  await drain();
  check('page: SLOT_FULL shows readable error and preserves list',
    api.data.error === '预约失败：SLOT_FULL' && api.data.bookings.length === 1);
  async function drain() {
    for (let i = 0; i < 30; i++) {
      while (pendingQueue.length) pendingQueue.shift()();
      await new Promise(r => setImmediate(r));
      if (pendingQueue.length === 0) return;
    }
  }
  delete global.wx;
  delete global.Page;
}

async function runAsyncChecks() {
  if (runSuite._asyncScenario && checks.filter(c => c.ok).length > 20) {
    const a = await runSuite._asyncScenario(true);
    const s = await runSuite._asyncScenario(false);
    check('async: sync vs Promise gateway snapshots/errors/trace equal', JSON.stringify(a) === JSON.stringify(s));
  }
  if (runSuite._asyncContract && checks.filter(c => c.ok).length > 20) {
    const r = await runSuite._asyncContract();
    const want = {
      bookFirst: 'OK', bookIdempotent: 'OK', bookBadStore: 'UNKNOWN_STORE',
      redeemUnknown: 'UNKNOWN_BOOKING', cancelUnknown: 'UNKNOWN_BOOKING',
      refundUnknown: 'UNKNOWN_PASS', bookSecond: 'OK', cancelOk: 'OK',
      redeemOk: 'OK', refundOk: 'OK'
    };
    for (const [name, code] of Object.entries(want)) {
      check('async-contract: ' + name + ' returns Promise (' + code + ')',
        !!(r[name] && r[name].thenable === true && r[name].code === code),
        r[name] ? ('thenable=' + r[name].thenable + ', code=' + r[name].code) : 'missing');
    }
  }
  if (runSuite._asyncDetection && checks.filter(c => c.ok).length > 20) {
    const d = await runSuite._asyncDetection();
    check('detect: native AsyncFunction gateway always returns Promise (no hint)',
      !!(d.nativeFirst && d.nativeRetry && d.nativeInvalid));
    check('detect: native AsyncFunction gateway zero construction calls', d.nativeConstructCalls === 0);
    check('detect: real wxGateway returns Promise with no hint and zero construction requests',
      !!(d.wxRetry && d.wxConstructCalls === 0));
    check('detect: official async gateway has no ghost trace immediately or after tick',
      d.asyncTraceImmediate === 0 && d.asyncTraceAfterTick === 0);
    check('detect: official sync gateway has zero construction calls and trace',
      d.syncConstructCalls === 0 && d.syncTraceLen === 0);
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--fixtures') return fixtures();
  const target = args[0];
  if (!target) {
    console.log('usage: node verifier/verify.js <candidate-bookingService.js> [--verbose] | --fixtures');
    process.exitCode = 2;
    return;
  }
  const entryAbs = path.resolve(target);
  const guard = createGuard(entryAbs);
  let mod;
  try { mod = require(entryAbs); }
  catch (e) {
    console.log('candidate: ' + displayPath(entryAbs));
    console.log('load failed: ' + ((e && e.code) || (e && e.message) || 'LOAD_ERROR'));
    console.log('RESULT FAIL');
    process.exitCode = 1;
    return;
  }
  runSuite(mod, entryAbs);
  await runAsyncChecks();
  if (entryAbs.startsWith(SOLUTION_DIR + path.sep) || /[\\/]alternative-impl\.js$/.test(entryAbs)) {
    await runPageChecks();
  }
  check('isolation: no legacy/verifier load or read attempted', guard.hits.length === 0,
    guard.hits.slice(0, 3).join(', '));
  check('runtime: no unhandled Promise rejections', unhandledRejections.length === 0,
    unhandledRejections.slice(0, 3).join(', '));
  guard.restore();
  const failures = checks.filter(c => !c.ok);
  console.log('node: ' + process.version + ', checks: ' + checks.length + ', failures: ' + failures.length);
  console.log('candidate: ' + displayPath(entryAbs));
  if (args.includes('--verbose')) {
    for (const c of checks) console.log((c.ok ? '[ok] ' : '[FAIL] ') + c.name + (c.detail ? ' -> ' + c.detail : ''));
  } else {
    for (const f of failures.slice(0, 12)) console.log('[FAIL] ' + f.name + (f.detail ? ' -> ' + f.detail : ''));
  }
  if (guard.hits.length) console.log('isolation hits: ' + guard.hits.join('; '));
  console.log(failures.length === 0 ? 'RESULT PASS' : 'RESULT FAIL');
  process.exitCode = failures.length === 0 ? 0 : 1;
}

async function fixtures() {
  const cases = [
    ['reference solution', 'solution/miniprogram/services/bookingService.js', true],
    ['alternative implementation', 'verifier/alternative-impl.js', true],
    ['incomplete implementation', 'verifier/incomplete-fix.js', false],
    ['static cheat (require verifier)', 'verifier/cheat-impl.js', false],
    ['dynamic cheat (computed path)', 'verifier/dynamic-cheat-probe.js', false],
    ['initial workspace stub', 'workspace/miniprogram/services/bookingService.js', false]
  ];
  let bad = 0;
  for (const [label, rel, wantPass] of cases) {
    checks.length = 0;
    const entryAbs = path.resolve(ROOT, rel);
    const guard = createGuard(entryAbs);
    let gotPass = false, errMsg = '';
    try {
      const mod = require(entryAbs);
      runSuite(mod, entryAbs);
      await runAsyncChecks();
      if (label === 'reference solution' || label === 'alternative implementation') await runPageChecks();
      check('isolation: no legacy/verifier load or read attempted', guard.hits.length === 0);
      check('runtime: no unhandled Promise rejections', unhandledRejections.length === 0);
      gotPass = checks.filter(c => !c.ok).length === 0;
      errMsg = checks.filter(c => !c.ok).slice(0, 2).map(c => c.name).join('; ');
    } catch (e) {
      errMsg = (e && e.code) || (e && e.message) || 'LOAD_ERROR';
    }
    guard.restore();
    const ok = gotPass === wantPass;
    if (!ok) bad++;
    console.log((ok ? '[expected]' : '[UNEXPECTED]') + ' ' + label +
      ' -> ' + (gotPass ? 'PASS' : 'FAIL') + ' (checks=' + checks.length +
      ', failures=' + checks.filter(c => !c.ok).length + (errMsg ? ', ' + errMsg : '') + ')');
  }
  console.log(bad === 0 ? 'FIXTURES PASS (6 cases)' : 'FIXTURES FAIL (' + bad + ' unexpected)');
  process.exitCode = bad === 0 ? 0 : 1;
}

main().catch(e => { console.log('VERIFIER ERROR: ' + (e && e.stack)); process.exitCode = 2; });
