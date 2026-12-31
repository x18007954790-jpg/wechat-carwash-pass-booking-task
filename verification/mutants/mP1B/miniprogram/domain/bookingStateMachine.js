'use strict';
const { err } = require('./bookingRules');

const STATES = ['CONFIRMED', 'REDEEMED', 'CANCELLED'];
const PASS_STATES = ['ACTIVE', 'FROZEN', 'EXPIRED', 'EXHAUSTED', 'REFUNDED'];
const TRANSITIONS = {
  CONFIRMED: ['REDEEMED', 'CANCELLED'],
  REDEEMED: [],
  CANCELLED: []
};
const PASS_TRANSITIONS = {
  ACTIVE: ['FROZEN', 'EXPIRED', 'EXHAUSTED', 'REFUNDED'],
  FROZEN: ['ACTIVE', 'FROZEN', 'EXHAUSTED', 'EXPIRED', 'REFUNDED'],
  EXPIRED: ['REFUNDED', 'EXPIRED'],
  EXHAUSTED: ['EXHAUSTED', 'REFUNDED'],
  REFUNDED: []
};

function transition(booking, next) {
  const allowed = TRANSITIONS[booking.state] || [];
  if (!allowed.includes(next)) throw err('BAD_STATUS');
  booking.state = next;
  booking.history.push({ state: next, at: booking.updatedAt });
}

module.exports = { STATES, PASS_STATES, TRANSITIONS, PASS_TRANSITIONS, transition };
