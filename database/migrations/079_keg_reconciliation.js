/**
 * Migration: Kiểm đếm vỏ tại khách hàng khi giao hàng (079)
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU
 *  Khi tài xế đến cửa hàng, anh ta đếm:
 *    T = số vỏ NGUYÊN đang tồn thực tế trong kho khách (trước khi giao thêm)
 *    R = số vỏ RỖNG thu hồi trong chuyến
 *  Hệ thống tự lấy:
 *    N = tổng vỏ khách đang chịu trách nhiệm TRƯỚC chuyến giao
 *    G = số vỏ giao thêm theo hóa đơn
 *  và tính:
 *    TOTAL_AFTER = N + G - R
 *    FULL_AFTER  = T + G
 *    LOST        = TOTAL_AFTER - FULL_AFTER  (rút gọn: N - R - T)
 *
 * QUYẾT ĐỊNH NGHIỆP VỤ (2026-12-15)
 *  - Vỏ thất lạc KHÔNG cộng dồn lũy kế. Mỗi lần kiểm đếm là một bản ghi
 *    ĐỘC LẬP, tính theo số dư vỏ HIỆN TẠI của khách. Vì vậy KHÔNG có cột
 *    "tổng thất lạc lũy kế" và KHÔNG cộng vào `keg_stats.lost`.
 *  - Mỗi hóa đơn/phiếu giao chỉ đối soát MỘT lần (UNIQUE delivery_id/sale_id).
 *  - Bản ghi là SNAPSHOT BẤT BIẾN: số liệu gốc không bị ghi đè. Quản lý
 *    điều chỉnh chênh lệch bằng cột riêng (adjustment_*) kèm lý do.
 *  - `client_token` UNIQUE → chống double-submit và đồng bộ offline an toàn
 *    (gửi lại cùng token không tạo bản ghi thứ 2).
 *
 * ADDITIVE — không sửa/xóa dữ liệu vỏ hiện có. Rollback: chỉ DROP bảng mới.
 */

const migration = {
  id: 79,
  name: 'keg_reconciliation',

  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS keg_reconciliations (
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

        -- 'OK' (không thất lạc) | 'LOST' (có thất lạc) | 'ANOMALY' (dữ liệu bất thường, LOST < 0)
        status             TEXT NOT NULL DEFAULT 'OK',
        note               TEXT,
        client_token       TEXT,

        -- Điều chỉnh của quản lý (KHÔNG ghi đè số liệu gốc)
        adjustment_kegs    INTEGER NOT NULL DEFAULT 0,
        adjustment_reason  TEXT,
        adjusted_by        TEXT,
        adjusted_at        TEXT,

        created_at         TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
        CHECK (holding_before >= 0),
        CHECK (delivered_kegs >= 0),
        CHECK (returned_empty >= 0),
        CHECK (full_in_stock >= 0),
        CHECK (status IN ('OK', 'LOST', 'ANOMALY'))
      )
    `);

    // Mỗi phiếu giao / hóa đơn chỉ đối soát 1 lần.
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_keg_recon_delivery
      ON keg_reconciliations(delivery_id)
    `);
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_keg_recon_sale
      ON keg_reconciliations(sale_id) WHERE sale_id IS NOT NULL
    `);
    // Chống double-submit / retry offline (cùng token → cùng bản ghi).
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_keg_recon_client_token
      ON keg_reconciliations(client_token) WHERE client_token IS NOT NULL
    `);
    // Tra cứu lịch sử theo khách / tài xế / thời gian.
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_keg_recon_customer_date
      ON keg_reconciliations(customer_id, created_at DESC)
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_keg_recon_driver_date
      ON keg_reconciliations(driver_username, created_at DESC)
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_keg_recon_created
      ON keg_reconciliations(created_at DESC)
    `);
  },

  down: (db) => {
    for (const idx of [
      'idx_keg_recon_created',
      'idx_keg_recon_driver_date',
      'idx_keg_recon_customer_date',
      'ux_keg_recon_client_token',
      'ux_keg_recon_sale',
      'ux_keg_recon_delivery',
    ]) {
      try {
        db.exec(`DROP INDEX IF EXISTS ${idx}`);
      } catch (_) {
        /* best-effort */
      }
    }
    db.exec('DROP TABLE IF EXISTS keg_reconciliations');
  },
};

module.exports = migration;
