'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const pagePath = path.join(ROOT, 'solution/miniprogram/pages/booking/booking.js');
const wxCalls = [];
const queue = [];
global.wx = {
  request(opts) {
    const payload = opts.data || {};
    wxCalls.push({ url: opts.url, action: payload.action, bookingId: payload.bookingId });
    let res;
    if (payload.action === 'slotQuery') {
      res = { ok: true, capacity: 2, reserved: 0, version: 1, startsAt: Date.parse('2026-12-20T01:00:00Z') };
    } else if (payload.action === 'passLock') {
      res = { ok: true, version: 2, frozenUses: 1, remainingUses: 4 };
    } else if (payload.action === 'slotReserve') {
      res = payload.bookingId === 'BK-FULL' ? { ok: false, code: 'SLOT_FULL' } : { ok: true, version: 2 };
    } else if (payload.action === 'bookingCreate') {
      res = { ok: true, createdAt: payload.at };
    } else {
      res = { ok: true };
    }
    queue.push(() => opts.success({ statusCode: 200, data: res }));
  }
};
let page;
global.Page = obj => { page = obj; };
delete require.cache[require.resolve(pagePath)];
require(pagePath);
page.setData = function (patch) { this.data = { ...this.data, ...patch }; };

async function drain() {
  for (let i = 0; i < 30; i++) {
    while (queue.length) queue.shift()();
    await new Promise(r => setImmediate(r));
    if (queue.length === 0) return;
  }
}

(async () => {
  const out = { steps: [], environment: { node: process.version }, generatedAt: new Date().toISOString() };
  page.onLoad();
  out.steps.push({ step: 'load', bookings: page.data.bookings.length, requests: wxCalls.length, error: page.data.error });
  page.setInput({ bookingId: 'BK-PAGE-1' });
  page.onBookTap();
  out.steps.push({ step: 'tap', bookings: page.data.bookings.length, requests: wxCalls.length });
  await drain();
  out.steps.push({ step: 'async-result', bookings: page.data.bookings.length, state: page.data.bookings[0] && page.data.bookings[0].state, requests: wxCalls.length, error: page.data.error });
  page.onBookTap();
  out.steps.push({ step: 'duplicate-tap', addedRequests: wxCalls.length - 5 });
  page.setInput({ bookingId: 'BK-FULL' });
  page.onBookTap();
  await drain();
  out.steps.push({ step: 'slot-full', error: page.data.error, bookingsKept: page.data.bookings.length });
  fs.writeFileSync(path.join(ROOT, 'verification/page-behavior.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(JSON.stringify(out.steps));
  const ok = out.steps[0].bookings === 0 && out.steps[0].requests === 0 &&
    out.steps[1].requests === 1 && out.steps[2].bookings === 1 &&
    out.steps[2].state === 'CONFIRMED' && out.steps[3].addedRequests === 0 &&
    out.steps[4].error === '预约失败：SLOT_FULL' && out.steps[4].bookingsKept === 1;
  console.log(ok ? 'PAGE-SMOKE PASS steps=5' : 'PAGE-SMOKE FAIL');
  process.exitCode = ok ? 0 : 1;
})();
