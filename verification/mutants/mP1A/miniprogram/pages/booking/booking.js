'use strict';
const SEED = require('../../data/seed-v1.json');
const { createMiniProgramGateway } = require('../../adapters/wxGateway');
const { createBookingSystem } = require('../../services/bookingService');

function settle(promiseOrValue, onOk, onErr) {
  if (promiseOrValue && typeof promiseOrValue.then === 'function') {
    promiseOrValue.then(onOk, onErr);
  } else {
    onOk(promiseOrValue);
  }
}

Page({
  data: { bookings: [], passes: [], error: '', loading: false, submitting: false },
  onLoad() {
    // Real wx.request gateway is Promise-based; explicit hint avoids any
    // construction-time probe request before the user taps "预约".
    this.system = createBookingSystem({
      gateway: createMiniProgramGateway(wx), seed: SEED, asyncGateway: true
    });
    this.pending = Object.create(null);
    this.setData({ bookings: this.system.listBookings(), passes: this.system.exportState().passes });
  },
  setInput(input) { this.input = input; },
  onBookTap() {
    const input = this.input || {};
    const bookingId = input.bookingId || 'BK-DEMO-001';
    if (this.pending[bookingId]) return null;
    this.pending[bookingId] = true;
    this.setData({ loading: true, submitting: true, error: '' });
    const payload = {
      bookingId,
      customerId: input.customerId || 'C-01',
      passId: input.passId || 'P-1001',
      storeId: input.storeId || 'ST-EAST',
      slotId: input.slotId || 'SL-E1',
      at: input.at || Date.parse('2026-12-19T02:00:00Z')
    };
    let out;
    try {
      out = this.system.book(payload);
    } catch (e) {
      delete this.pending[bookingId];
      this.setData({ error: '预约失败：' + ((e && e.code) || 'GATEWAY_ERROR'), loading: false, submitting: false });
      return null;
    }
    settle(out,
      () => {
        delete this.pending[bookingId];
        this.setData({
          bookings: this.system.listBookings(),
          passes: this.system.exportState().passes,
          loading: false, submitting: false, error: ''
        });
      },
      e => {
        delete this.pending[bookingId];
        this.setData({
          error: '预约失败：' + ((e && e.code) || 'GATEWAY_ERROR'),
          loading: false, submitting: false
        });
      });
    return out;
  }
});
