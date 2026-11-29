/**
 * Migration: Dọn index trùng (071)
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH:
 *  Audit toàn repo (docs/audit/REPOSITORY_AUDIT.md §7.1) phát hiện 14 nhóm
 *  index TRÙNG CỘT trên cùng một bảng — tức là SQLite phải ghi 2 cây
 *  index cho cùng một tập cột, tốn disk và làm chậm mọi INSERT/UPDATE.
 *
 *  Nguyên nhân: các đợt refactor schema khác nhau đã tạo index với tên
 *  khác nhau cho cùng cột (vd. `idx_sales_date` và `idx_sales_date_str`
 *  đều là `sales(date)`).
 *
 * VÌ SAO KHÔNG SỬA CÁC MIGRATION CŨ?
 *  Migration lịch sử phải giữ nguyên (rule 5 của đợt cleanup). Nếu sửa
 *  migration cũ, các DB đã chạy qua sẽ không bao giờ drop index thừa.
 *  → Tạo migration MỚI (071) chỉ DROP index trùng.
 *
 * AN TOÀN:
 *  - DROP INDEX KHÔNG đụng vào dữ liệu (chỉ xóa cấu trúc phụ trợ truy vấn).
 *  - Với mỗi index bị drop, migration kiểm tra trước rằng index CÒN LẠI
 *    thực sự tồn tại và có ĐÚNG cột → nếu không thì BỎ QUA (không drop).
 *  - Các index UNIQUE được giữ nguyên (ràng buộc toàn vẹn dữ liệu).
 *  - Rollback (`down`) tạo lại đúng index đã drop.
 */

const migration = {
  id: 71,
  name: 'drop_duplicate_indexes',

  up: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 071] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    /**
     * Danh sách index TRÙNG cần dọn.
     * Mỗi mục: [index_cần_drop, index_giữ_lại, bang, cot_ky_vong_cua_index_giữ]
     * - `index_giữ_lại` phải tồn tại và có đúng cột mới được drop bản kia.
     * - Không drop index UNIQUE.
     */
    const DUPLICATES = [
      // sales: idx_sales_date (database.js) vs idx_sales_date_str (legacy)
      ['idx_sales_date_str', 'idx_sales_date', 'sales', 'date'],

      // prices: idx_prices_customer_product (thường) vs idx_prices_unique (UNIQUE)
      // → UNIQUE đã phục vụ lookup, index thường là thừa.
      ['idx_prices_customer_product', 'idx_prices_unique', 'prices', 'customer_id, product_id'],

      // order_debts: bản thường vs bản UNIQUE (004_business_features)
      ['idx_order_debts_sale', 'idx_order_debt_sale', 'order_debts', 'sale_id'],
      ['idx_order_debts_customer', 'idx_order_debt_customer', 'order_debts', 'customer_id'],

      // product_audit_log: idx_product_audit_product (database.js) vs
      // idx_product_audit_prod_created (migration 056) — cùng (product_id, created_at DESC)
      ['idx_product_audit_product', 'idx_product_audit_prod_created', 'product_audit_log', 'product_id, created_at DESC'],

      // inventory_movements: bộ index cũ (idx_inv_mov_*) vs bộ mới (idx_inv_movements_*)
      ['idx_inv_movements_product', 'idx_inv_mov_product', 'inventory_movements', 'product_id'],
      ['idx_inv_movements_type', 'idx_inv_mov_type', 'inventory_movements', 'movement_type'],
      ['idx_inv_movements_ref', 'idx_inv_mov_ref', 'inventory_movements', 'reference_type, reference_id'],
      ['idx_inv_movements_request', 'idx_inv_mov_reqid', 'inventory_movements', 'request_id'],
      ['idx_inv_movements_created', 'idx_inv_mov_date', 'inventory_movements', 'created_at DESC'],

      // shell_movements: bộ index cũ (idx_shell_mov_*) vs bộ mới (idx_shell_movements_*)
      ['idx_shell_movements_customer', 'idx_shell_mov_customer', 'shell_movements', 'customer_id'],
      ['idx_shell_movements_type', 'idx_shell_mov_type', 'shell_movements', 'movement_type'],
      ['idx_shell_movements_ref', 'idx_shell_mov_ref', 'shell_movements', 'reference_type, reference_id'],
      ['idx_shell_movements_request', 'idx_shell_mov_reqid', 'shell_movements', 'request_id'],
      ['idx_shell_movements_created', 'idx_shell_mov_date', 'shell_movements', 'created_at DESC'],
    ];

    const indexSql = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='index' AND name = ?"
    );

    const normalizeCols = (sql) => {
      const m = sql.match(/\(([^)]*)\)\s*$/);
      if (!m) return '';
      return m[1]
        .split(',')
        .map((c) => c.trim().toLowerCase().replace(/\s+/g, ' '))
        .filter(Boolean)
        .join(',');
    };

    const expected = (cols) => normalizeCols('(' + cols + ')');

    let dropped = 0;
    let skipped = 0;

    for (const [dropName, keepName, table, keepCols] of DUPLICATES) {
      try {
        // 1. Index cần drop có tồn tại?
        const dropRow = indexSql.get(dropName);
        if (!dropRow || !dropRow.sql) {
          skipped++;
          continue;
        }

        // 2. KHÔNG bao giờ drop index UNIQUE (ràng buộc toàn vẹn).
        if (/CREATE\s+UNIQUE\s+INDEX/i.test(dropRow.sql)) {
          log(`⏭️  ${dropName} là UNIQUE → giữ nguyên`);
          skipped++;
          continue;
        }

        // 3. Index giữ lại có tồn tại và có ĐÚNG cột không?
        const keepRow = indexSql.get(keepName);
        if (!keepRow || !keepRow.sql) {
          log(`⏭️  ${keepName} không tồn tại → giữ ${dropName}`);
          skipped++;
          continue;
        }
        if (normalizeCols(keepRow.sql) !== expected(keepCols)) {
          log(
            `⏭️  ${keepName} có cột khác dự kiến → giữ ${dropName} (an toàn)`
          );
          skipped++;
          continue;
        }

        // 4. Drop index trùng.
        db.exec(`DROP INDEX IF EXISTS ${dropName}`);
        dropped++;
        log(`🗑️  DROP ${dropName} (trùng ${keepName} trên bảng ${table})`);
      } catch (e) {
        log(`⚠️  ${dropName}: ${e.message}`);
        skipped++;
      }
    }

    log(`✅ Hoàn tất: đã drop ${dropped} index trùng, bỏ qua ${skipped}`);
  },

  down: (db) => {
    try {
      // Tạo lại các index đã drop (kèm tên gốc).
      const recreate = [
        'CREATE INDEX IF NOT EXISTS idx_sales_date_str ON sales(date)',
        'CREATE INDEX IF NOT EXISTS idx_prices_customer_product ON prices(customer_id, product_id)',
        'CREATE INDEX IF NOT EXISTS idx_order_debts_sale ON order_debts(sale_id)',
        'CREATE INDEX IF NOT EXISTS idx_order_debts_customer ON order_debts(customer_id)',
        'CREATE INDEX IF NOT EXISTS idx_product_audit_product ON product_audit_log(product_id, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_inv_movements_product ON inventory_movements(product_id)',
        'CREATE INDEX IF NOT EXISTS idx_inv_movements_type ON inventory_movements(movement_type)',
        'CREATE INDEX IF NOT EXISTS idx_inv_movements_ref ON inventory_movements(reference_type, reference_id)',
        'CREATE INDEX IF NOT EXISTS idx_inv_movements_request ON inventory_movements(request_id)',
        'CREATE INDEX IF NOT EXISTS idx_inv_movements_created ON inventory_movements(created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_shell_movements_customer ON shell_movements(customer_id)',
        'CREATE INDEX IF NOT EXISTS idx_shell_movements_type ON shell_movements(movement_type)',
        'CREATE INDEX IF NOT EXISTS idx_shell_movements_ref ON shell_movements(reference_type, reference_id)',
        'CREATE INDEX IF NOT EXISTS idx_shell_movements_request ON shell_movements(request_id)',
        'CREATE INDEX IF NOT EXISTS idx_shell_movements_created ON shell_movements(created_at DESC)',
      ];
      recreate.forEach((sql) => db.exec(sql));
    } catch (_) {
      /* rollback best-effort */
    }
  },
};

module.exports = migration;
