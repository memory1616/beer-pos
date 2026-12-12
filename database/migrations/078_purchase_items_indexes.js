/**
 * Migration: Index cho purchase_items (078)
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH (2026-12-12, audit):
 *  `purchase_items` KHÔNG có index nào, nhưng được JOIN/LỌC theo
 *  `purchase_id` ở nhiều nơi:
 *    - routes/api/purchases.js  (chi tiết phiếu, sửa/xoá phiếu)
 *    - routes/api/stock.js, routes/stock.js
 *    - routes/reportData.js, routes/purchases.js
 *  Với dữ liệu nhỏ chưa thấy chậm, nhưng bảng tăng theo số lần nhập hàng →
 *  mỗi lần mở lịch sử nhập hàng quét toàn bảng.
 *
 * GIẢI PHÁP:
 *  Thêm index `idx_purchase_items_purchase (purchase_id)` và
 *  `idx_purchase_items_product (product_id)` (dùng khi hoàn kho/xoá phiếu).
 *
 * ADDITIVE — chỉ thêm index, không đổi dữ liệu. Rollback: DROP INDEX.
 */

function indexExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name);
}

const migration = {
  id: 78,
  name: 'purchase_items_indexes',

  up: (db) => {
    if (!indexExists(db, 'idx_purchase_items_purchase')) {
      db.exec('CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id)');
    }
    if (!indexExists(db, 'idx_purchase_items_product')) {
      db.exec('CREATE INDEX idx_purchase_items_product ON purchase_items(product_id)');
    }
  },

  down: (db) => {
    try {
      db.exec('DROP INDEX IF EXISTS idx_purchase_items_purchase');
      db.exec('DROP INDEX IF EXISTS idx_purchase_items_product');
    } catch (e) {
      // ignore
    }
  },
};

module.exports = migration;
