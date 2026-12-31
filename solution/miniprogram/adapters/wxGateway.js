'use strict';
/**
 * wx.request callback <-> Promise adapter.
 * createWxAdapter accepts either a synchronous gateway (returns object or
 * throws {code}) or a Promise gateway (returns Promise). In both cases it
 * exposes callback-shaped methods compatible with legacy mini program pages.
 * createMiniProgramGateway adapts the real wx.request callback API to the
 * Promise gateway shape used by the booking service.
 */
function createWxAdapter(gateway) {
  const call = (name, args, cb) => {
    let out;
    try { out = gateway[name](...args); }
    catch (e) { return cb(null, { ok: false, code: (e && e.code) || 'GATEWAY_ERROR' }); }
    const settle = (res, err) => {
      if (err) return cb(null, { ok: false, code: (err && err.code) || 'GATEWAY_ERROR' });
      return cb(res, { ok: true });
    };
    if (out && typeof out.then === 'function') {
      out.then(res => settle(res, null), err => settle(null, err));
    } else {
      settle(out, null);
    }
  };
  const out = { trace: gateway.trace };
  for (const name of ['slotQuery', 'slotReserve', 'passLock', 'bookingCreate',
    'slotRelease', 'passUnfreeze', 'passRedeem', 'refund', 'notify']) {
    out[name] = (...args) => {
      const cb = typeof args[args.length - 1] === 'function' ? args.pop() : () => {};
      call(name, args, cb);
    };
  }
  return out;
}

function createMiniProgramGateway(wx) {
  const request = (action, payload) => new Promise((resolve, reject) => {
    wx.request({
      url: 'https://api.example.invalid/carwash/' + action,
      method: 'POST',
      data: { action, ...payload },
      success(res) {
        const body = res && res.data;
        if (body && body.ok === true) return resolve(body);
        const err = new Error('GATEWAY_ERROR:' + ((body && body.code) || 'GATEWAY_ERROR'));
        err.code = (body && body.code) || 'GATEWAY_ERROR';
        return reject(err);
      },
      fail() {
        const err = new Error('GATEWAY_ERROR');
        err.code = 'GATEWAY_ERROR';
        reject(err);
      }
    });
  });
  return {
    async: true,
    slotQuery: p => request('slotQuery', p),
    slotReserve: p => request('slotReserve', p),
    passLock: p => request('passLock', p),
    bookingCreate: p => request('bookingCreate', p),
    slotRelease: p => request('slotRelease', p),
    passUnfreeze: p => request('passUnfreeze', p),
    passRedeem: p => request('passRedeem', p),
    refund: p => request('refund', p),
    notify: p => request('notify', p)
  };
}

module.exports = { createWxAdapter, createMiniProgramGateway };
