'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const SEED = require(path.join(ROOT, 'workspace/miniprogram/data/seed-v1.json'));
const { makeGateway } = require(path.join(ROOT, 'verifier/gateway'));
const { createBookingSystem } = require(path.join(ROOT, 'solution/miniprogram/services/bookingService'));

const gw = makeGateway(SEED);
const sys = createBookingSystem({ gateway: gw, seed: SEED });
const T0 = Date.parse('2026-12-19T02:00:00Z');
const T_REDEEM = Date.parse('2026-12-20T00:50:00Z');
const T_EXPIRE = Date.parse('2027-01-01T00:00:00Z');
const out = { steps: [], environment: { node: process.version }, generatedAt: new Date().toISOString() };
function step(name, fn) {
  const r = fn();
  out.steps.push({ name, result: r });
  console.log(name + ': ' + JSON.stringify(r));
}
const code = fn => { try { fn(); return 'OK'; } catch (e) { return (e && e.code) || 'NO_CODE'; } };

step('1 empty-bookings', () => sys.listBookings());
step('2 first-booking', () => sys.book({ bookingId: 'BK-S1', customerId: 'C-01', passId: 'P-1001', storeId: 'ST-EAST', slotId: 'SL-E1', at: T0 }));
step('3 first-booking-pass', () => sys.getPass('P-1001'));
step('4 duplicate-tap-idempotent', () => {
  const before = gw.trace.length;
  const b = sys.book({ bookingId: 'BK-S1', customerId: 'C-01', passId: 'P-1001', storeId: 'ST-EAST', slotId: 'SL-E1', at: T0 });
  return { bookingId: b.bookingId, addedRequests: gw.trace.length - before };
});
step('5 slot-capacity', () => gw.slotState('ST-EAST', 'SL-E1'));
step('6 redeem-too-early', () => code(() => sys.redeem({ bookingId: 'BK-S1', at: T0 + 1000 })));
step('7 cancel-second-booking', () => {
  sys.book({ bookingId: 'BK-S2', customerId: 'C-01', passId: 'P-1001', storeId: 'ST-EAST', slotId: 'SL-E2', at: T0 });
  return sys.cancel({ bookingId: 'BK-S2', at: T0 + 1000 });
});
step('8 redeem-success', () => sys.redeem({ bookingId: 'BK-S1', at: T_REDEEM }));
step('9 fail-path-error-codes', () => {
  const fill = code(() => sys.book({ bookingId: 'BK-S3', customerId: 'C-02', passId: 'P-1002', storeId: 'ST-EAST', slotId: 'SL-E1', at: T0 }));
  return {
    fillLastBay: fill,
    slotFull: code(() => sys.book({ bookingId: 'BK-S4', customerId: 'C-02', passId: 'P-1002', storeId: 'ST-EAST', slotId: 'SL-E1', at: T0 })),
    unknownPass: code(() => sys.expireRefund({ passId: 'P-NOPE', at: T_EXPIRE })),
    repeatRedeem: code(() => sys.redeem({ bookingId: 'BK-S1', at: T_REDEEM }))
  };
});
step('10 refund-expired-pass', () => sys.expireRefund({ passId: 'P-1003', at: T_EXPIRE }));
fs.writeFileSync(path.join(ROOT, 'verification/smoke-behavior.json'), JSON.stringify(out, null, 2) + '\n');
console.log('SMOKE steps=' + out.steps.length);
