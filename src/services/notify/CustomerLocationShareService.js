/**
 * CustomerLocationShareService — dựng nội dung chia sẻ vị trí khách qua Zalo.
 *
 * Dịch vụ này chỉ làm ba việc: kiểm tra toạ độ, dựng link Google Maps và dựng
 * nội dung tin nhắn. Nó không gửi tin, không đọc DB và không nhận nội dung
 * tuỳ ý từ trình duyệt.
 */

const LAT_MIN = 8;
const LAT_MAX = 24;
const LNG_MIN = 102;
const LNG_MAX = 110;

function validateLocation(input = {}) {
  const lat = Number(input.lat);
  const lng = Number(input.lng);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { valid: false, reason: 'INVALID_LOCATION', lat: null, lng: null };
  }

  if (lat < LAT_MIN || lat > LAT_MAX || lng < LNG_MIN || lng > LNG_MAX) {
    return { valid: false, reason: 'INVALID_LOCATION', lat: null, lng: null };
  }

  return { valid: true, reason: null, lat, lng };
}

function buildLocationMessage({ name, address, lat, lng } = {}) {
  const mapQuery = encodeURIComponent(`${Number(lat)},${Number(lng)}`);
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${mapQuery}`;

  return [
    '[VỊ TRÍ KHÁCH HÀNG - BEERPOS]',
    `Tên khách: ${String(name ?? '').trim() || '—'}`,
    `Địa chỉ: ${String(address ?? '').trim() || 'Chưa có địa chỉ'}`,
    'Xem vị trí trên bản đồ:',
    mapUrl
  ].join('\n');
}

function buildLocationShareId(customerId, requestedAt) {
  return `location_share:ts:${String(requestedAt)}:cust:${String(customerId)}`;
}

module.exports = {
  validateLocation,
  buildLocationMessage,
  buildLocationShareId
};
