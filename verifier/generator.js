'use strict';
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeEvents(seed, count, seedData) {
  const r = rng(seed);
  const pick = arr => arr[Math.floor(r() * arr.length)];
  const storeIds = seedData.stores.map(s => s.storeId);
  const slotIds = seedData.slots.map(s => s.slotId);
  const passIds = seedData.passes.map(p => p.passId);
  const customerIds = [...new Set(seedData.passes.map(p => p.customerId))];
  const slotById = Object.fromEntries(seedData.slots.map(s => [s.slotId, s]));
  const passById = Object.fromEntries(seedData.passes.map(p => [p.passId, p]));
  const baseAt = Date.parse('2026-12-19T00:00:00Z');
  const events = [];
  for (let i = 0; i < count; i++) {
    const roll = r();
    if (roll < 0.62) {
      const passId = pick(passIds);
      const slotId = pick(slotIds);
      events.push({
        op: 'book',
        input: {
          bookingId: 'BK-G' + (Math.floor(r() * 14) + 1),
          customerId: r() < 0.9 ? passById[passId].customerId : pick(customerIds),
          passId,
          storeId: r() < 0.8 ? slotById[slotId].storeId : pick(storeIds),
          slotId,
          at: baseAt + i * 60000
        }
      });
    } else if (roll < 0.80) {
      events.push({ op: 'redeem', input: { bookingId: 'BK-G' + (Math.floor(r() * 14) + 1), at: baseAt + 24 * 3600000 + i * 60000 } });
    } else if (roll < 0.95) {
      events.push({ op: 'cancel', input: { bookingId: 'BK-G' + (Math.floor(r() * 14) + 1), at: baseAt + i * 60000 + 1000 } });
    } else {
      const passId = pick(passIds);
      events.push({ op: 'expireRefund', input: { passId, at: Date.parse(passById[passId].expiresAt) + 3600000 } });
    }
  }
  return events;
}

module.exports = { makeEvents, rng };
