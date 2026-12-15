/**
 * Migration: Gia cố bảng đối soát vỏ (080)
 * ─────────────────────────────────────────────────────────────────────────────
 * MIGRATION 079 tạo `keg_reconciliations` nhưng còn 3 lỗ hổng:
 *
 *  1. KHÔNG có FK tới `delivery_records` / `sales` → xoá phiếu giao hay hoá đơn
 *     để lại bản ghi mồ côi (chỉ `customer_id` có cascade).
 *  2. "Bản ghi BẤT BIẾN" chỉ được đảm bảo bằng code service, không có ràng buộc
 *     ở DB → một câu UPDATE thủ công (script, console, retry lỗi) có thể ghi đè
 *     số liệu gốc, phá audit trail.
 *  3. Index `(customer_id, created_at DESC)` / `(driver_username, created_at DESC)`
 *     không dùng được vì mọi truy vấn danh sách đều `ORDER BY id DESC`.
 *
 * SQLite KHÔNG thêm FK vào bảng đã tồn tại bằng ALTER TABLE → phải dựng bảng
 * mới rồi copy dữ liệu. Làm đúng thứ tự: tắt FK (SQLite bắt buộc khi đổi tên
 * bảng có tham chiếu), copy, drop bảng cũ, đổi tên, tạo lại index, bật FK.
 *
 * ADDITIVE với dữ liệu: mọi dòng hiện có được giữ nguyên giá trị.
 * Rollback (`down`): chỉ bỏ trigger/index/foreign key mới.
 */

const migration = {
  id: 80,
  name: 'keg_reconciliation_hardening',

  up: (db) => {
    // ── 0. Chống chạy lặp ────────────────────────────────────────────────
    // File này chạy mỗi lần khởi động (giống 079). Nếu FK đã có từ lần trước
    // thì KHÔNG dựng lại bảng (tránh drop/copy lặp đi lặp lại).
    const fks = db.pragma('foreign_key_list(keg_reconciliations)');
    const hasDeliveryFk = fks.some((fk) => fk.from === 'delivery_id');

    if (!hasDeliveryFk) {
      // ── 1. Dựng bảng mới có FK + dùng đúng tên bảng tạm ───────────────
      db.exec(`
      CREATE TABLE IF NOT EXISTS keg_reconciliations_new (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        delivery_id        INTEGER NOT NULL,
        sale_id            INTEGER,
        customer_id        INTEGER NOT NULL,
        customer_name      TEXT,
        driver_username    TEXT NOT NULL,

        -- Số liệu đầu vào (snapshot tại thời điểm kiểm đếm)
        holding_before     INTEGER NOT NULL,          -- N
        delivered_kegs     INTEGER NOT NULL DEFAULT 0, -- G (từ hóa đơn)
        returned_empty     INTEGER NOT NULL DEFAULT 0, -- R (tài xế nhập)
        full_in_stock      INTEGER NOT NULL DEFAULT 0, -- T (tài xế nhập)

        -- Số liệu hệ thống tính (lưu lại để đối chiếu, không tính lại)
        total_after        INTEGER NOT NULL,          -- N + G - R
        full_after         INTEGER NOT NULL,          -- T + G
        lost_kegs          INTEGER NOT NULL,          -- total_after - full_after

        -- 'OK' | 'LOST' | 'ANOMALY'
        status             TEXT NOT NULL DEFAULT 'OK',
        note               TEXT,
        client_token       TEXT,

        -- Điều chỉnh của quản lý (KHÔNG ghi đè số liệu gốc)
        adjustment_kegs    INTEGER NOT NULL DEFAULT 0,
        adjustment_reason  TEXT,
        adjusted_by        TEXT,
        adjusted_at        TEXT,

        created_at         TEXT DEFAULT CURRENT_TIMESTAMP,

        -- Xoá khách / phiếu giao / hoá đơn → dọn luôn bản ghi đối soát.
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
        FOREIGN KEY (delivery_id) REFERENCES delivery_records(id) ON DELETE CASCADE,
        FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,

        CHECK (holding_before >= 0),
        CHECK (delivered_kegs >= 0),
        CHECK (returned_empty >= 0),
        CHECK (full_in_stock >= 0),
        CHECK (status IN ('OK', 'LOST', 'ANOMALY'))
      )
    `);

    // ── 2. Copy dữ liệu hiện có ───────────────────────────────────────────
    db.exec(`
      INSERT INTO keg_reconciliations_new
        (id, delivery_id, sale_id, customer_id, customer_name, driver_username,
         holding_before, delivered_kegs, returned_empty, full_in_stock,
         total_after, full_after, lost_kegs, status, note, client_token,
         adjustment_kegs, adjustment_reason, adjusted_by, adjusted_at, created_at)
      SELECT
         id, delivery_id, sale_id, customer_id, customer_name, driver_username,
         holding_before, delivered_kegs, returned_empty, full_in_stock,
         total_after, full_after, lost_kegs, status, note, client_token,
         adjustment_kegs, adjustment_reason, adjusted_by, adjusted_at, created_at
        FROM keg_reconciliations
    `);

    // ── 3. Thay bảng (tắt FK để đổi tên an toàn) ──────────────────────────
    db.pragma('foreign_keys = OFF');
    try {
      db.exec('DROP TABLE keg_reconciliations');
      db.exec('ALTER TABLE keg_reconciliations_new RENAME TO keg_reconciliations');
    } finally {
      db.pragma('foreign_keys = ON');
    }

    // ── 4. Tạo lại index (bảng mới làm mất index của bảng cũ) ─────────────
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_keg_recon_delivery
      ON keg_reconciliations(delivery_id)
    `);
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_keg_recon_sale
      ON keg_reconciliations(sale_id) WHERE sale_id IS NOT NULL
    `);
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_keg_recon_client_token
      ON keg_reconciliations(client_token) WHERE client_token IS NOT NULL
    `);
    // Truy vấn danh sách đều `ORDER BY id DESC` → index theo id mới dùng được.
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_keg_recon_customer_id
      ON keg_reconciliations(customer_id, id DESC)
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_keg_recon_driver_id
      ON keg_reconciliations(driver_username, id DESC)
    `);

    // ── 5. Trigger: số liệu GỐC là bất biến ───────────────────────────────
    // Chỉ cho phép cập nhật nhóm điều chỉnh của quản lý (adjustment_*).
    // Mọi cột snapshot/đầu vào/calculated đều bị chặn.
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_keg_recon_immutable
      BEFORE UPDATE ON keg_reconciliations
      FOR EACH ROW
      WHEN
        NEW.delivery_id     IS NOT OLD.delivery_id     OR
        NEW.sale_id         IS NOT OLD.sale_id         OR
        NEW.customer_id     IS NOT OLD.customer_id     OR
        NEW.customer_name   IS NOT OLD.customer_name   OR
        NEW.driver_username IS NOT OLD.driver_username OR
        NEW.holding_before  IS NOT OLD.holding_before  OR
        NEW.delivered_kegs  IS NOT OLD.delivered_kegs  OR
        NEW.returned_empty  IS NOT OLD.returned_empty  OR
        NEW.full_in_stock   IS NOT OLD.full_in_stock   OR
        NEW.total_after     IS NOT OLD.total_after     OR
        NEW.full_after      IS NOT OLD.full_after      OR
        NEW.lost_kegs       IS NOT OLD.lost_kegs       OR
        NEW.status          IS NOT OLD.status          OR
        NEW.note            IS NOT OLD.note            OR
        NEW.client_token    IS NOT OLD.client_token    OR
        NEW.created_at      IS NOT OLD.created_at
      BEGIN
        SELECT RAISE(ABORT, 'keg_reconciliations: số liệu gốc là bất biến — chỉ được điều chỉnh bằng adjustment_*');
      END
    `);

    // ── 6. Trigger: nhóm điều chỉnh phải đi cùng nhau ─────────────────────
    // Không cho sửa adjustment mà thiếu lý do / người điều chỉnh.
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_keg_recon_adjustment_requires_reason
      BEFORE UPDATE ON keg_reconciliations
      FOR EACH ROW
      WHEN
        (NEW.adjustment_kegs IS NOT OLD.adjustment_kegs OR
         NEW.adjustment_reason IS NOT OLD.adjustment_reason)
        AND (NEW.adjustment_reason IS NULL OR TRIM(NEW.adjustment_reason) = '')
      BEGIN
        SELECT RAISE(ABORT, 'keg_reconciliations: điều chỉnh phải có lý do');
      END
    `);

    // ── 7. Trigger: bản ghi đối soát không được xoá ───────────────────────
    // Ngoại lệ: xoá dây chuyền khi khách / phiếu giao / hoá đơn mẹ bị xoá
    // (FK ON DELETE CASCADE) → lúc đó dòng mẹ đã không còn tồn tại.
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_keg_recon_no_delete
      BEFORE DELETE ON keg_reconciliations
      FOR EACH ROW
      WHEN
        EXISTS (SELECT 1 FROM delivery_records WHERE id = OLD.delivery_id) AND
        (OLD.sale_id IS NULL OR EXISTS (SELECT 1 FROM sales WHERE id = OLD.sale_id)) AND
        EXISTS (SELECT 1 FROM customers WHERE id = OLD.customer_id)
      BEGIN
        SELECT RAISE(ABORT, 'keg_reconciliations: bản ghi đối soát không được xoá — dùng adjustment_* để điều chỉnh');
      END
    `);
    }
  },

  down: (db) => {
    for (const trg of [
      'trg_keg_recon_no_delete',
      'trg_keg_recon_adjustment_requires_reason',
      'trg_keg_recon_immutable',
    ]) {
      try {
        db.exec(`DROP TRIGGER IF EXISTS ${trg}`);
      } catch (_) {
        /* best-effort */
      }
    }
    for (const idx of ['idx_keg_recon_driver_id', 'idx_keg_recon_customer_id']) {
      try {
        db.exec(`DROP INDEX IF EXISTS ${idx}`);
      } catch (_) {
        /* best-effort */
      }
    }
    // FK không bỏ được bằng ALTER TABLE → giữ nguyên (an toàn hơn).
  },
};

module.exports = migration;
