/**
 * NEW-01 (B1): entity trong whitelist nhưng chưa có handler phải báo `failed`,
 * KHÔNG được tính là applied/dedup (trước đây `default: break` làm mất change).
 */
process.env.NODE_ENV = 'test';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Zxcv@1234';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';

const { ALLOWED_SYNC_ENTITIES, resolveSyncTable } = require('../../middleware/sync-guard');

// Danh sách entity CÓ handler thật trong routes/api/sync.js.
const HANDLED = ['sale', 'customer', 'product', 'expense', 'payment', 'keg_transaction'];

describe('sync entity handler coverage', () => {
  test('whitelist chỉ chứa entity đã có handler (nếu không, NEW-01 sẽ kích hoạt)', () => {
    const missing = ALLOWED_SYNC_ENTITIES.filter((e) => !HANDLED.includes(e));
    // Đây là bất biến: thêm entity vào whitelist PHẢI thêm handler.
    expect(missing).toEqual([]);
  });

  test('entity ngoài whitelist vẫn bị resolveSyncTable từ chối', () => {
    expect(resolveSyncTable('app_users')).toBeNull();
    expect(resolveSyncTable('anything_else')).toBeNull();
  });

  test('entity hợp lệ vẫn resolve được bảng', () => {
    for (const e of HANDLED) {
      expect(resolveSyncTable(e)).toBeTruthy();
    }
  });
});
