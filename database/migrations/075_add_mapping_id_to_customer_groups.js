/**
 * Migration: `mapping_id` trên `debt_customer_groups` (075)
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH:
 *  Checkpoint 3 — BeerPOS liên kết khách hàng với nhóm Zalo qua Catalog API
 *  của BeerZaloHub. `debt_customer_groups` ở BeerPOS là MIRROR (bản sao
 *  cục bộ), còn nguồn sự thật là bảng `customer_mappings` bên BeerZaloHub.
 *
 *  Để GỠ liên kết đúng, BeerPOS cần biết chính xác `mapping_id` mà
 *  BeerZaloHub đã cấp. Không có cột này, BeerPOS chỉ có `group_id` — và
 *  `group_id` KHÔNG phải định danh mapping:
 *
 *    - BeerZaloHub cho phép 1 nhóm phục vụ N khách hàng (C2.9);
 *    - nhiều khách có thể từng được liên kết tới cùng 1 nhóm theo lịch sử;
 *    - mapping bị disable vẫn nằm trong DB với `id` riêng.
 *
 *  → Disable theo `group_id` sẽ tắt nhầm mapping của khách khác. Đó là
 *    lý do cột này là BẮT BUỘC, không phải tiện lợi.
 *
 * ADDITIVE — chỉ thêm CỘT nullable, KHÔNG sửa/xóa dữ liệu lịch sử:
 *   - `mapping_id = NULL`  ⇒ dòng cold chưa từng đồng bộ với BeerZaloHub.
 *     Hành vi: unlink chỉ soft-unlink cục bộ + ghi audit cảnh báo, KHÔNG
 *     gọi BeerZaloHub (vì không biết mapping nào cần disable).
 *   - `mapping_id = <uuid>` ⇒ đã đồng bộ; unlink sẽ disable ĐÚNG mapping đó.
 *
 * ⚠️ KHÔNG tạo FOREIGN KEY: `mapping_id` trỏ tới bảng ở database KHÁC
 *    (BeerZaloHub). SQLite không hỗ trợ FK xuyên database, và một ràng
 *    buộc giả (không có DB đích) chỉ gây hiểu nhầm.
 *
 * Rollback: SQLite không hỗ trợ `DROP COLUMN` trên mọi phiên bản → rollback
 * an toàn là để nguyên cột (nullable, không ảnh hưởng hành vi cũ).
 * Cùng chính sách với migration 074.
 */

const migration = {
  id: 75,
  name: 'add_mapping_id_to_customer_groups',

  up: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 075] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    const hasTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='debt_customer_groups'")
      .get();
    if (!hasTable) {
      log('Bảng debt_customer_groups chưa tồn tại → bỏ qua.');
      return;
    }

    const cols = db.prepare('PRAGMA table_info(debt_customer_groups)').all().map((c) => c.name);

    /**
     * Thêm cột nếu chưa có. Nullable + không DEFAULT → các dòng cũ giữ
     * nguyên giá trị NULL và không bị "bịa" dữ liệu.
     */
    if (!cols.includes('mapping_id')) {
      db.exec('ALTER TABLE debt_customer_groups ADD COLUMN mapping_id TEXT');
      log('  + debt_customer_groups.mapping_id');
    } else {
      log('  = debt_customer_groups.mapping_id đã tồn tại → bỏ qua');
    }

    /**
     * Index phục vụ tra cứu theo mapping_id.
     *
     * KHÔNG phải UNIQUE: cùng một mapping_id không nên xuất hiện ở hai dòng
     * khác nhau (đó là dữ liệu hỏng), nhưng việc thêm UNIQUE index có thể
     * THẤT BẠI trên dữ liệu cũ đang bẩn và làm hỏng cả migration. Vì vậy
     * chỉ dùng index thường; tính duy nhất được kiểm tra ở tầng nghiệp vụ.
     */
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_debt_customer_groups_mapping_id
        ON debt_customer_groups(mapping_id)
    `);
  },

  down: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 075 DOWN] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    try {
      db.exec('DROP INDEX IF EXISTS idx_debt_customer_groups_mapping_id');
    } catch (_) {
      /* ignore */
    }

    /**
     * ⚠️ Cột được GIỮ LẠI (nullable) — xem header file để biết lý do.
     * Mọi code cũ đọc cột có sẵn, và cột mới chỉ được đọc bởi lớp mapping
     * mới (chưa được bật ở production).
     */
    log('Cột mapping_id được giữ lại (nullable) — xem header file để biết lý do.');
  }
};

module.exports = migration;
