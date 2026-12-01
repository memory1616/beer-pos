/**
 * Migration: Backfill paid_quantity / reward_quantity cho sale_items (073)
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH:
 *  Mô hình mới "bia thưởng nằm BÊN TRONG số lượng đặt" yêu cầu mỗi dòng
 *  `sale_items` lưu rõ:
 *    - `quantity`         = số lượng khách ĐẶT
 *    - `paid_quantity`    = số lượng TÍNH TIỀN
 *    - `reward_quantity`  = lượng thưởng GIAO thực tế
 *
 *  Dữ liệu CŨ dùng mô hình "tách row":
 *    - Dòng giá > 0  : sản phẩm mua thật, `quantity` = số lượng mua.
 *    - Dòng giá = 0  : dòng THƯỞNG, `quantity` = lượng thưởng.
 *
 * HÀNH ĐỘNG (backfill tương thích, KHÔNG phá dữ liệu lịch sử):
 *   1. Với mỗi dòng GIÁ > 0: `paid_quantity = quantity`,
 *      `reward_quantity = 0` (giữ nguyên hành vi cũ — chưa có khấu trừ).
 *   2. Với mỗi dòng GIÁ = 0 (dòng thưởng): `paid_quantity = 0`,
 *      `reward_quantity = quantity` (giữ nguyên cấu trúc cũ).
 *
 *  → Dữ liệu lịch sử GIỮ NGUYÊN nguyên trạng: sản lượng mua và lượng
 *    thưởng không bị đổi. Chỉ các đơn MỚI tạo sau migration mới dùng
 *    mô hình khấu trừ mới.
 *
 * AN TOÀN:
 *   - Idempotent: chạy lại nhiều lần cho cùng kết quả.
 *   - Chỉ UPDATE cột, KHÔNG xoá/sửa số liệu lịch sử.
 *   - Rollback: đặt lại `paid_quantity = quantity` cho dòng giá > 0,
 *     `paid_quantity = 0` cho dòng giá = 0 (trả về trạng thái cũ).
 */

const migration = {
  id: 73,
  name: 'backfill_reward_deduction_columns',

  up: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 073] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    const hasTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sale_items'")
      .get();
    if (!hasTable) {
      log('Bảng sale_items chưa tồn tại → bỏ qua.');
      return;
    }

    const cols = db.prepare('PRAGMA table_info(sale_items)').all().map((c) => c.name);

    // Đảm bảo các cột cần thiết tồn tại (mô hình mới).
    // Một số DB cũ chưa có các cột này → tạo trước khi backfill.
    const ensureColumn = (name, ddl) => {
      if (!cols.includes(name)) {
        db.exec(ddl);
        log(`Đã thêm cột ${name} vào sale_items.`);
        cols.push(name);
      }
    };
    ensureColumn('paid_quantity', 'ALTER TABLE sale_items ADD COLUMN paid_quantity REAL DEFAULT 0');
    ensureColumn('reward_quantity', 'ALTER TABLE sale_items ADD COLUMN reward_quantity REAL DEFAULT 0');
    ensureColumn('reward_source', "ALTER TABLE sale_items ADD COLUMN reward_source TEXT DEFAULT NULL");
    ensureColumn('reward_month', 'ALTER TABLE sale_items ADD COLUMN reward_month INTEGER DEFAULT NULL');
    ensureColumn('reward_year', 'ALTER TABLE sale_items ADD COLUMN reward_year INTEGER DEFAULT NULL');
    ensureColumn('delivered_quantity', 'ALTER TABLE sale_items ADD COLUMN delivered_quantity REAL DEFAULT 0');

    const hasPaid = cols.includes('paid_quantity');
    const hasReward = cols.includes('reward_quantity');
    if (!hasPaid || !hasReward) {
      log('Thiếu cột paid_quantity/reward_quantity → bỏ qua.');
      return;
    }

    const tx = db.transaction(() => {
      // Dòng mua thật (giá > 0): toàn bộ số lượng là sản lượng mua.
      // `delivered_quantity` = số lượng đã giao (mô hình cũ = quantity).
      const paid = db
        .prepare(
          `UPDATE sale_items
              SET paid_quantity = quantity,
                  delivered_quantity = quantity
            WHERE COALESCE(price, 0) > 0
              AND COALESCE(paid_quantity, 0) = 0
              AND COALESCE(quantity, 0) > 0`
        )
        .run();

      // Dòng thưởng (giá = 0): giữ nguyên là lượng thưởng giao.
      // Đặt `reward_source` để phân biệt dòng CÓ THƯỞNG với dòng thường
      // (dòng thường dùng `quantity` làm sản lượng mua).
      const reward = db
        .prepare(
          `UPDATE sale_items
              SET reward_quantity = quantity,
                  delivered_quantity = quantity,
                  reward_source = COALESCE(reward_source, 'MONTHLY_BONUS')
            WHERE COALESCE(price, 0) = 0
              AND COALESCE(reward_quantity, 0) = 0
              AND COALESCE(quantity, 0) > 0`
        )
        .run();

      log(
        `Backfill paid_quantity cho ${paid.changes} dong gia > 0; ` +
          `reward_quantity cho ${reward.changes} dong gia = 0.`
      );
    });

    tx();
  },

  down: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 073 DOWN] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    const cols = db.prepare('PRAGMA table_info(sale_items)').all().map((c) => c.name);
    if (!cols.includes('paid_quantity')) return;

    db.prepare(
      `UPDATE sale_items
          SET paid_quantity = CASE WHEN COALESCE(price, 0) > 0 THEN quantity ELSE 0 END
        WHERE COALESCE(paid_quantity, 0) <> CASE WHEN COALESCE(price, 0) > 0 THEN COALESCE(quantity, 0) ELSE 0 END`
    ).run();

    log('Đã trả paid_quantity về trạng thái cũ (theo price).');
  },
};

module.exports = migration;
