const assert = require('node:assert/strict');
const service = require('../../src/services/notify/CustomerLocationShareService');

describe('CustomerLocationShareService', () => {
  it('accepts finite coordinates inside Vietnam bounds', () => {
    assert.deepEqual(service.validateLocation({ lat: 10.8231, lng: 106.6297 }), {
      valid: true,
      reason: null,
      lat: 10.8231,
      lng: 106.6297
    });
  });

  it('rejects missing or out-of-range coordinates', () => {
    assert.equal(service.validateLocation({ lat: null, lng: 106.6297 }).valid, false);
    assert.equal(service.validateLocation({ lat: 25, lng: 106.6297 }).valid, false);
  });

  it('builds a server-owned message with a Google Maps query link', () => {
    const text = service.buildLocationMessage({
      name: 'Quán A',
      address: 'Tây Ninh',
      lat: 10.8231,
      lng: 106.6297
    });
    assert.match(text, /^\[VỊ TRÍ KHÁCH HÀNG - BEERPOS\]/);
    assert.match(text, /Tên khách: Quán A/);
    assert.match(text, /Địa chỉ: Tây Ninh/);
    assert.match(text, /https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=10\.8231%2C106\.6297/);
    assert.doesNotMatch(text, /công nợ|số dư|điện thoại/i);
  });

  it('derives a deterministic idempotency key per share request', () => {
    assert.equal(
      service.buildLocationShareId(42, '2026-12-20T01:02:03.000Z'),
      'location_share:ts:2026-12-20T01:02:03.000Z:cust:42'
    );
  });
});
