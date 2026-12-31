'use strict';
const SEED = require('../../data/seed-v1.json');
const { createMiniProgramGateway } = require('../../adapters/wxGateway');
const { createBookingSystem } = require('../../services/bookingService');

// Initial workspace page: calls the service with a real wx.request Promise
// gateway. Candidate must make this page work end-to-end after implementing
// the service; the reference completion is in solution/miniprogram/pages/.
Page({
  data: { bookings: [], passes: [], error: '', loading: false, submitting: false },
  onLoad() {
    this.system = createBookingSystem({ gateway: createMiniProgramGateway(wx), seed: SEED });
    this.setData({ bookings: this.system.listBookings(), passes: this.system.exportState().passes });
  },
  onBookTap() {
    const input = this.data.input || {};
    this.setData({ loading: true, error: '' });
    try {
      const res = this.system.book({
        bookingId: input.bookingId || 'BK-DEMO-001',
        customerId: input.customerId || 'C-01',
        passId: input.passId || 'P-1001',
        storeId: input.storeId || 'ST-EAST',
        slotId: input.slotId || 'SL-E1',
        at: input.at || Date.parse('2026-12-19T02:00:00Z')
      });
      this.setData({ bookings: this.system.listBookings(), passes: this.system.exportState().passes, loading: false });
      return res;
    } catch (e) {
      this.setData({ error: '预约失败：' + ((e && e.code) || 'GATEWAY_ERROR'), loading: false });
      return null;
    }
  }
});
