const express = require('express');
const router = express.Router();
const db = require('../../database');
const logger = require('../../src/utils/logger');
const { deleteSaleRestoringInventory } = require('../../src/services/saleDelete');
const RegionService = require('../../src/services/RegionService');
const { validateSalePayload } = require('../../src/sync/salePayloadValidator');
const { normalizeSaleRewards } = require('../../src/sync/saleRewardNormalizer');
const { resolveKegMovement, applyKegDelta, syncCustomerHolding } = require('../../src/sync/kegBalance');
const { PromotionService, DebtService } = require('../../src/services');
const {
  isAllowedSyncEntity,
  resolveSyncTable
} = require('../../middleware/sync-guard');
const { ROLE_ADMIN } = require('../../middleware/permissions');

// ── Ổn định 2026-12-22: chặn ghi lõi từ prefix PUBLIC /api/sync/* ──────────
// `/api/sync/*` vẫn public để PWA/offline pull. Các thao tác ghi làm thay đổi
// tồn kho / công nợ / số vỏ chỉ được phép khi có phiên ADMIN trong request;
// request anonymous (SW, script lạ) bị từ chối TRƯỚC khi chạm DB. Sale hợp lệ
// vẫn đi qua `applySaleChange` transaction hiện có.
//
// Cập nhật 2027-01-01 (audit toàn hệ thống): `sale` và `expense` cũng là ghi
// lõi (đơn bán ảnh hưởng tồn kho + sản lượng + sổ vỏ; chi phí ảnh hưởng sổ
// sách) nhưng KHÔNG thể đòi phiên ADMIN vì tài xế bán offline qua PWA —
// client hợp lệ luôn có phiên (admin hoặc driver) khi xếp hàng đợi. Vì vậy:
//   - product / payment / keg_transaction: chỉ ADMIN (như cũ).
//   - sale / expense: bắt buộc có phiên hợp lệ BẤT KỲ role nào (đã đăng
//     nhập), anonymous bị từ chối 403 trước khi chạm DB.
const PROTECTED_SYNC_WRITES = new Set(['product', 'payment', 'keg_transaction']);
const SESSION_REQUIRED_SYNC_WRITES = new Set(['sale', 'expense']);

function isAdminSyncRequest(req) {
  return Boolean(req && req.user && req.user.role === ROLE_ADMIN);
}

function isAuthenticatedSyncRequest(req) {
  return Boolean(req && req.user && req.user.role);
}

// ── Chặn lộ giá vốn/lợi nhuận qua kênh sync PUBLIC (audit 2026-12-30) ──────
// /api/sync/* đi qua được khi chưa đăng nhập (PWA offline). Response đọc
// (delta/pull/export) phải gỡ trường tài chính nhạy cảm cho mọi request
// không phải ADMIN. Client LAN vẫn nhận sell_price/stock/total để bán offline.
const SENSITIVE_SYNC_FIELDS = new Set([
  'cost_price', 'costPrice', 'purchase_price', 'purchasePrice',
  'profit', 'totalProfit', 'total_profit', 'grossProfit', 'gross_profit',
  'netProfit', 'net_profit', 'margin', 'marginPercent', 'margin_percent',
  'profitMargin', 'profit_margin', 'grossMargin', 'netMargin',
]);

function stripSensitiveSyncFields(value, depth = 0) {
  if (depth > 12 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => stripSensitiveSyncFields(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_SYNC_FIELDS.has(k)) continue;
      out[k] = stripSensitiveSyncFields(v, depth + 1);
    }
    return out;
  }
  return value;
}

function syncReadPayload(req, payload) {
  return isAdminSyncRequest(req) ? payload : stripSensitiveSyncFields(payload);
}

function assertSyncWriteAllowed(req, entity, action = null, data = null) {
  let protectedEntity = PROTECTED_SYNC_WRITES.has(entity);
  // `customer` vẫn dùng cho PWA offline (BP-SEC-04), nhưng không được phép
  // ghi đè công nợ / tiền đặt cọc / số vỏ hoặc xoá khách từ client ẩn danh.
  if (entity === 'customer' && !isAdminSyncRequest(req)) {
    // Payload offline của PWA thường kèm `debt: 0`, `deposit: 0`,
    // `keg_balance: 0` dù client chỉ đổi tên/địa chỉ. Chỉ chặn khi giá trị
    // lõi thực sự được ghi (khác null/undefined); mọi nỗ lực đổi công nợ,
    // tiền cọc hoặc số vỏ từ client ẩn danh vẫn bị từ chối.
    //
    // Cập nhật 2027-01-01: giá trị 0 là mặc định client cũ gửi kèm khi chỉ
    // đổi tên/địa chỉ — không chặn cả bản ghi vì trường 0 (trước đây làm
    // mất update hợp lệ). Thay vào đó `applyCustomerChange` sẽ BỎ QUA các
    // trường lõi khi không phải ADMIN nên 0 cũng không ghi đè được dữ liệu
    // thật. Giá trị khác 0 (đổi nợ thật) vẫn bị chặn như cũ.
    const coreValue = (v) => v != null && Number(v) !== 0;
    const writesCoreField = data && (
      coreValue(data.debt) ||
      coreValue(data.deposit) ||
      coreValue(data.keg_balance)
    );
    if (action === 'delete' || writesCoreField) protectedEntity = true;
  }
  if (protectedEntity && !isAdminSyncRequest(req)) {
    const err = new Error(`sync_write_forbidden:${entity}`);
    err.code = 'SYNC_WRITE_FORBIDDEN';
    err.status = 403;
    throw err;
  }
  // 2027-01-01: sale/expense bắt buộc có phiên hợp lệ (bất kỳ role nào).
  // Tài xế bán offline qua PWA luôn đã đăng nhập (cookie/Bearer được SW
  // chuyển tiếp) nên không ảnh hưởng luồng hợp lệ; client ẩn danh bị chặn.
  if (SESSION_REQUIRED_SYNC_WRITES.has(entity) && !isAuthenticatedSyncRequest(req)) {
    const err = new Error(`sync_write_forbidden:${entity}`);
    err.code = 'SYNC_WRITE_FORBIDDEN';
    err.status = 403;
    throw err;
  }
}

/**
 * Chỉ ra payload sale có đủ dòng hàng để áp dụng an toàn trong transaction.
 * Dùng chung cho /batch và /push để không có đường nào ghi nửa vời.
 *
 * Client CŨ (không gửi `items`) vẫn được giữ theo backward compatibility của
 * B6.1-A: `validateSalePayload` đã có cờ `SYNC_STRICT_SALE_ITEMS` để chặn cứng
 * khi sẵn sàng. Ở đây chỉ chặn `items: []` — trường hợp rõ ràng là sai.
 */
function assertSalePayloadComplete(data) {
  const isEmptyItems = Array.isArray(data?.items) && data.items.length === 0;
  if (isEmptyItems) {
    const err = new Error('empty_sale_items');
    err.code = 'INVALID_SALE_PAYLOAD';
    err.status = 422;
    throw err;
  }
  const items = Array.isArray(data?.items) ? data.items : [];
  for (const item of items) {
    if (!item || !item.product_id || !(Number(item.quantity) > 0)) {
      const err = new Error('invalid_sale_items');
      err.code = 'INVALID_SALE_PAYLOAD';
      err.status = 422;
      throw err;
    }
  }
}

/**
 * Tự động điều phố đơn theo khu vực của khách hàng.
 *
 * Gán `driver_username` + snapshot khu vực cho đơn vừa tạo từ LAN sync,
 * dựa trên tài xế đang phụ trách khu vực của khách.
 *
 * - Đơn đã có tài xế → giữ nguyên.
 * - Khách chưa có khu vực / khu vực chưa có tài xế → đơn chờ điều phố.
 * - Lỗi không được làm hỏng luồng sync (fail-open).
 */
function applyAutoDispatch(saleId, customerId) {
  try {
    const dispatch = RegionService.autoDispatchForCustomer(customerId);
    if (!dispatch.autoAssigned || !dispatch.driverUsername) {
      // Không tìm được tài xế → đánh dấu đơn chờ điều phố (chỉ hiện trong
      // danh sách "Đơn chờ điều phố" của Admin).
      // ⚠️ PHẢI ghi luôn snapshot khu vực — nếu không, đơn sẽ không biết
      //    thuộc khu vực nào → Admin bỏ phân công khu vực không giải phóng
      //    được đơn này (đơn mồi côi trong hàng đợi chờ điều phố).
      db.prepare(
        `UPDATE sales
            SET region_id = COALESCE(region_id, ?),
                region_name = COALESCE(region_name, ?),
                dispatch_status = ?,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`
      ).run(
        dispatch.regionId || null,
        dispatch.regionName || null,
        RegionService.DISPATCH_STATUS.UNASSIGNED,
        saleId
      );
      return false;
    }

    db.prepare(
      `UPDATE sales
       SET driver_username = ?,
           region_id = ?,
           region_name = ?,
           region_driver_username = ?,
           dispatch_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND (driver_username IS NULL OR driver_username = '')`
    ).run(
      dispatch.driverUsername,
      dispatch.regionId,
      dispatch.regionName,
      dispatch.driverUsername,
      RegionService.DISPATCH_STATUS.AUTO,
      saleId
    );
    logger.info('[api/sync] auto-dispatch by region', {
      saleId,
      regionName: dispatch.regionName,
      driverUsername: dispatch.driverUsername,
    });
    return true;
  } catch (err) {
    logger.error('[api/sync] auto-dispatch failed', {
      saleId,
      error: err.message,
    });
    return false;
  }
}

// ========== DEDUP CACHE ==========
// Idempotency 2 tầng:
//  1. RAM cache (_processedIds) — nhanh, tự xóa sau CACHE_TTL.
//  2. Bảng `sync_dedup` — sống qua restart server, chống ghi trùng khi
//     client push lại cùng batch sau khi server restart giữa chừng.
const _processedIds = new Map();
// Cache prepared statement cho kiểm tra conflict (mỗi bảng 1 statement).
const _conflictStmts = new Map();
const CACHE_TTL = 60000;
const DEDUP_TABLE = 'sync_dedup';

function ensureDedupTable() {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${DEDUP_TABLE} (
        sync_id TEXT PRIMARY KEY,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sync_dedup_created ON ${DEDUP_TABLE}(created_at)`);
    return true;
  } catch (e) {
    logger.warn('sync_dedup table not ready', { error: e.message });
    return false;
  }
}

// B6.1-D: dedup theo KEY ĐẦY ĐỦ (sync_id|entity|entity_id|action), không chỉ
// `sync_id`. Trả { exact:Set, syncIds:Set } để caller vừa biết key đã xử lý,
// vừa phát hiện `sync_id` bị DÙNG LẠI cho thao tác khác (collision).
//
// Tương thích dữ liệu cũ: trước B6.1-D cột chỉ lưu `sync_id` trần. Các dòng
// cũ này vẫn được coi là "đã xử lý" cho MỌI key cùng sync_id (giữ hành vi cũ)
// nhưng KHÔNG sinh conflict (vì không biết entity/action gốc).
function loadPersistedDedup(dedupKeys) {
  const keys = dedupKeys.filter(Boolean);
  if (!keys.length) return { exact: new Set(), syncIds: new Set() };
  try {
    if (!ensureDedupTable()) return { exact: new Set(), syncIds: new Set() };
    const bareIds = [...new Set(keys.map(k => k.split('|')[0]))];
    // Dòng lưu dưới dạng KEY ĐẦY ĐỦ 'syncId|entity|entityId|action' → khớp
    // theo tiền tố. Dòng cũ chỉ lưu 'syncId' → khớp trực tiếp.
    const params = [...keys];
    const clauses = keys.map(() => 'sync_id = ?');
    for (const id of bareIds) {
      const escaped = id.replace(/[\\%_]/g, m => '\\' + m);
      clauses.push("sync_id LIKE ? ESCAPE '\\'");
      params.push(escaped + '|%');
      clauses.push('sync_id = ?');
      params.push(id);
    }
    const rows = db
      .prepare(`SELECT sync_id FROM ${DEDUP_TABLE} WHERE ${clauses.join(' OR ')}`)
      .all(...params);
    const stored = new Set(rows.map(r => r.sync_id));
    // exact: key đầy đủ đã lưu, HOẶC dòng cũ chỉ lưu sync_id trần.
    const exact = new Set(keys.filter(k => stored.has(k) || stored.has(k.split('|')[0])));
    // syncIds: chỉ các sync_id đã lưu dưới dạng KEY ĐẦY ĐỦ → dùng để báo
    // conflict khi bị tái sử dụng cho thao tác khác.
    const syncIds = new Set(
      [...stored].filter(v => v.includes('|')).map(v => v.split('|')[0])
    );
    return { exact, syncIds };
  } catch (e) {
    logger.warn('load persisted dedup failed', { error: e.message });
    return { exact: new Set(), syncIds: new Set() };
  }
}

// Ghi các dedup KEY (sync_id|entity|entity_id|action) đã xử lý vào DB.
// Cột lưu trữ vẫn là `sync_id` nhưng giá trị là KEY ĐẦY ĐỦ → PRIMARY KEY
// (sync_id) trở thành duy nhất theo key logic, không còn bị "nuốt" khi cùng
// sync_id dùng cho entity khác. Không cần migration schema.
function persistDedup(dedupKeys) {
  const keys = dedupKeys.filter(Boolean);
  if (!keys.length) return;
  try {
    if (!ensureDedupTable()) return;
    const stmt = db.prepare(`INSERT OR IGNORE INTO ${DEDUP_TABLE} (sync_id) VALUES (?)`);
    const tx = db.transaction((list) => { list.forEach(k => stmt.run(k)); });
    tx(keys);
  } catch (e) {
    logger.warn('persist dedup failed', { error: e.message });
  }
}

// B6.1-A: ghi dedup BÊN TRONG transaction đang chạy của caller (không tự mở
// transaction mới → không commit sớm). Dùng savepoint lồng nhau của
// better-sqlite3 (`db.transaction` lồng = SAVEPOINT).
function persistDedupTx(dedupKeys) {
  const keys = dedupKeys.filter(Boolean);
  if (!keys.length) return;
  if (!ensureDedupTable()) return;
  const stmt = db.prepare(`INSERT OR IGNORE INTO ${DEDUP_TABLE} (sync_id) VALUES (?)`);
  keys.forEach(k => stmt.run(k));
}

// Dọn bảng dedup cũ (giữ 7 ngày)
function pruneDedupTable() {
  try {
    if (!ensureDedupTable()) return;
    db.prepare(`DELETE FROM ${DEDUP_TABLE} WHERE created_at < datetime('now', '-7 days')`).run();
  } catch (e) { /* ignore */ }
}

const _dedupCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, timestamp] of _processedIds) {
    if (now - timestamp > CACHE_TTL) {
      _processedIds.delete(key);
    }
  }
  pruneDedupTable();
}, 30000);
// unref() để timer không giữ process sống
if (typeof _dedupCleanupTimer.unref === 'function') {
  _dedupCleanupTimer.unref();
}

// ========== HELPER: Slug utilities ==========
function toSlug(name) {
  if (!name) return '';
  return name.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .trim().replace(/\s+/g, '_');
}

// Entity name → table name mapping
//
// ── BP-SEC-04 (DECISION-01 Phase 1) ────────────────────────────────────────
// Truoc day: `ENTITY_TO_TABLE[entity] || (entity + 's')` → user input duoc
// noi truc tiep vao SQL. Bay gio chi dung whitelist CUNG DIA trong
// `middleware/sync-guard.js`; KHONG co fallback, KHONG noi suy ten bang.
// Map duoi day CHI con dung cho duyet danh sach bang khi pull (khong phai
// noi suy ten bang tu input).
const ENTITY_TO_TABLE = {
  'customer': 'customers', 'product': 'products', 'sale': 'sales',
  'expense': 'expenses', 'payment': 'payments', 'keg_transaction': 'keg_transactions_log',
  'device': 'devices', 'price': 'prices', 'purchase': 'purchases',
  'purchase_item': 'purchase_items'
};

// ============ BATCH SYNC (PRIMARY) ============
// POST /api/sync/batch - Batch sync multiple items in one request
router.post('/batch', async (req, res) => {
  const { items = [] } = req.body;

  if (!Array.isArray(items) || items.length === 0) {
    return res.json({ success: true, results: [], summary: { total: 0, succeeded: 0, failed: 0, duplicates: 0 } });
  }

  // Limit batch size to prevent abuse
  if (items.length > 500) {
    return res.status(400).json({ success: false, error: 'Batch too large (max 500 items)' });
  }

  const results = [];
  let succeeded = 0;
  let failed = 0;
  let duplicates = 0;
  const startTime = Date.now();

  // Dedup đã lưu trong DB (sống qua restart server) — key đầy đủ
  // syncId|entity|entityId|action để phát hiện tái sử dụng cho thao tác khác.
  const batchKey = (i) => {
    if (!i || !i.syncId) return null;
    const eid = (i.data && i.data.id != null ? i.data.id : (i.entity_id != null ? i.entity_id : ''));
    return [i.syncId, i.entity, eid, i.action].join('|');
  };
  const persistedDedup = loadPersistedDedup(items.map(batchKey).filter(Boolean));
  const newlyApplied = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const { syncId, entity, action, data, client_updated_at } = item;

    // Validate item structure
    if (!syncId || typeof syncId !== 'string') {
      results.push({ success: false, error: 'Invalid syncId' });
      failed++;
      continue;
    }
    if (!isAllowedSyncEntity(entity)) {
      results.push({ syncId, success: false, error: 'Invalid entity' });
      failed++;
      continue;
    }
    if (!action || !['create', 'update', 'delete'].includes(action)) {
      results.push({ syncId, success: false, error: 'Invalid action' });
      failed++;
      continue;
    }

    const bKey = batchKey(item);
    if ((bKey && persistedDedup.exact.has(bKey)) || _processedIds.has(bKey || syncId)) {
      // Chỉ ack duplicate khi đúng key đầy đủ (hoặc RAM còn key đầy đủ). RAM
      // cũ lưu trần syncId vẫn được tôn trọng qua exact ở loadPersistedDedup;
      // kiểm tra _processedIds theo syncId trần ở đây sẽ nuốt conflict khác entity.
      if (!bKey || persistedDedup.exact.has(bKey) || _processedIds.has(bKey)) {
        duplicates++;
        results.push({ syncId, success: true, duplicate: true });
        continue;
      }
    }
    if (syncId && persistedDedup.syncIds.has(syncId)) {
      results.push({ syncId, success: false, conflict: true, reason: 'sync_id_reused_for_other_operation' });
      failed++;
      continue;
    }

    try {
      // Whitelist cung dia — tra null neu entity khong hop le (khong bao gio
      // noi suy ten bang tu input).
      const tableName = resolveSyncTable(entity);
      if (!tableName) {
        results.push({ syncId, success: false, error: 'Invalid entity' });
        failed++;
        continue;
      }

      // Ổn định 2026-12-22: chặn ghi lõi trước mọi transaction/DB write.
      // Sale phải có item hợp lệ; nếu thiếu thì báo lỗi rõ ràng, không ghi
      // nửa đơn và không đánh dấu dedup.
      assertSyncWriteAllowed(req, entity, action, data);
      if (entity === 'sale' && ['create', 'update'].includes(action)) {
        assertSalePayloadComplete(data);
      }

      // Conflict check
      if (data?.id && client_updated_at) {
        // Cache theo tên bảng để không prepare lại cho từng bản ghi trong batch.
        if (!_conflictStmts.has(tableName)) {
          _conflictStmts.set(tableName, db.prepare(`SELECT updated_at FROM ${tableName} WHERE id = ?`));
        }
        const serverRow = _conflictStmts.get(tableName).get(data.id);
        if (serverRow?.updated_at && new Date(serverRow.updated_at) > new Date(client_updated_at)) {
          results.push({ syncId, success: false, conflict: true, reason: 'server_newer' });
          failed++;
          continue;
        }
      }

      // NEW-01: entity nằm trong whitelist nhưng chưa có handler → báo lỗi
      // thay vì `break` (trước đây bị tính là "applied" và ghi vào dedup →
      // change mất vĩnh viễn mà client tưởng đã đồng bộ).
      switch (entity) {
        case 'sale': applySaleChange(action, data?.id, data); break;
        case 'customer': applyCustomerChange(req, action, data?.id, data); break;
        case 'product': applyProductChange(req, action, data?.id, data); break;
        case 'expense': applyExpenseChange(action, data?.id, data); break;
        case 'payment': applyPaymentChange(req, action, data?.id, data); break;
        case 'keg_transaction': applyKegTransactionChange(req, action, data?.id, data); break;
        default:
          results.push({ syncId, success: false, error: 'Unsupported entity handler' });
          failed++;
          continue;
      }

      _processedIds.set(bKey || syncId, Date.now());
      newlyApplied.push(bKey || syncId);
      results.push({ syncId, success: true });
      succeeded++;

    } catch (err) {
      logger.error(`[SYNC/BATCH] Error: ${entity}/${action}`, { syncId, error: err.message });
      results.push({ syncId, success: false, error: err.message });
      failed++;
    }
  }

  const elapsed = Date.now() - startTime;
  logger.info(`[SYNC/BATCH] ${items.length} items in ${elapsed}ms`, { succeeded, failed, duplicates });

  // Ghi dedup xuống DB để chống ghi trùng nếu server restart giữa chừng
  persistDedup(newlyApplied);

  res.json({
    success: true,
    results,
    summary: { total: items.length, succeeded, failed, duplicates, elapsed }
  });
});

// ============ DELTA SYNC ============
// GET /api/sync/delta?since=timestamp - Get changes since timestamp
router.get('/delta', (req, res) => {
  const sinceTimestamp = parseInt(req.query.since) || 0;

  try {
    const changes = {};

    // Orders since timestamp
    changes.orders = db.prepare(`
      SELECT s.id, s.uuid, s.customer_id, s.date, s.total, s.profit,
             s.deliver_kegs, s.return_kegs, s.type, s.status, s.note,
             s.created_at, s.updated_at, s.deleted,
             c.name as customer_name
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      WHERE s.updated_at > datetime(?, 'unixepoch') OR s.created_at > datetime(?, 'unixepoch')
      ORDER BY s.updated_at DESC
      LIMIT 500
    `).all(sinceTimestamp / 1000, sinceTimestamp / 1000);

    // Customers since timestamp
    changes.customers = db.prepare(`
      SELECT id, uuid, name, phone, address, deposit, keg_balance, debt, lat, lng,
             horizontal_fridge, vertical_fridge, archived,
             created_at, updated_at, deleted
      FROM customers
      WHERE updated_at > datetime(?, 'unixepoch') OR created_at > datetime(?, 'unixepoch')
      ORDER BY updated_at DESC
      LIMIT 200
    `).all(sinceTimestamp / 1000, sinceTimestamp / 1000);

    // Products since timestamp
    changes.products = db.prepare(`
      SELECT id, slug, name, stock, damaged_stock, cost_price, sell_price, type,
             created_at, updated_at
      FROM products
      WHERE updated_at > datetime(?, 'unixepoch') OR created_at > datetime(?, 'unixepoch')
      ORDER BY updated_at DESC
      LIMIT 200
    `).all(sinceTimestamp / 1000, sinceTimestamp / 1000);

    // Expenses since timestamp
    changes.expenses = db.prepare(`
      SELECT id, uuid, category, type, amount, description, date, time, km,
             created_at, updated_at, deleted
      FROM expenses
      WHERE updated_at > datetime(?, 'unixepoch') OR created_at > datetime(?, 'unixepoch')
      ORDER BY updated_at DESC
      LIMIT 200
    `).all(sinceTimestamp / 1000, sinceTimestamp / 1000);

    res.json(syncReadPayload(req, {
      success: true,
      changes,
      meta: {
        serverTime: Date.now(),
        since: sinceTimestamp,
        counts: {
          orders: changes.orders.length,
          customers: changes.customers.length,
          products: changes.products.length,
          expenses: changes.expenses.length,
        }
      }
    }));
  } catch (err) {
    logger.error('[SYNC/DELTA] Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============ PUSH / PULL (Legacy) ============
// POST /api/sync/push - Push local changes to server
router.post('/push', (req, res) => {
  try {
    const { changes = [] } = req.body;
    let synced = 0;
    const conflicts = [];
    // Danh sách item đã được server áp dụng thành công.
    // Client (Service Worker / sync.js) dùng danh sách này để chỉ xóa
    // NHỮNG item đã đồng bộ — không xóa toàn bộ queue (tránh mất dữ liệu
    // khi có conflict hoặc item lỗi).
    const applied = [];
    const failed = [];
    const duplicates = [];

    /**
     * SSOT (DECISION-01 BP-SYNC-01): `/push` phai DEDUP nhu `/batch`.
     *
     * Key dedup = `sync_id` + `entity` + `entity_id` + `action`, noi bang
     * `|` — de cung mot `sync_id` cho hai entity khac nhau khong bi anh huong.
     *
     * Client CU (khong gui `sync_id`) → key = null → KHONG dedup, van xu ly
     * binh thuong (backward compatible).
     */
    const dedupKey = (change) => {
      if (!change || !change.sync_id) return null;
      return [change.sync_id, change.entity, change.entity_id, change.action].join('|');
    };

    const persistedDedup = loadPersistedDedup(changes.map(dedupKey).filter(Boolean));
    const newlyApplied = [];

    changes.forEach((change, idx) => {
      const { entity, entity_id, action, data, client_updated_at } = change;
      if (!entity || !action) {
        failed.push({ index: idx, entity, entity_id, reason: 'missing_entity_or_action' });
        return;
      }

      // ── BP-SEC-04: whitelist cung dia, KHONG fallback `entity + 's'` ──────
      const tableName = resolveSyncTable(entity);
      if (!tableName) {
        failed.push({ index: idx, entity, entity_id, reason: 'invalid_entity' });
        return;
      }

      // ── B6.1-D: idempotency TRƯỚC guard ghi lõi ─────────────────────────
      // 2027-01-01: replay đúng thao tác đã xử lý phải được ack duplicate
      // kể cả khi phiên hiện tại không còn; sync_id tái dùng cho thao tác
      // khác phải là conflict. Thao tác MỚI vẫn bị guard chặn như cũ.
      const key = dedupKey(change);
      if (key && persistedDedup.exact.has(key)) {
        duplicates.push({ index: idx, entity, entity_id, sync_id: change.sync_id });
        return;
      }
      if (change.sync_id && persistedDedup.syncIds.has(change.sync_id)) {
        conflicts.push({ index: idx, entity, entity_id, reason: 'sync_id_reused_for_other_operation' });
        return;
      }

      // Ổn định 2026-12-22: chặn ghi lõi và sale thiếu dòng hàng TRƯỚC khi
      // mở transaction/ghi DB. Entity vẫn nằm trong whitelist SQL để test
      // injection cũ không bị làm sai, nhưng write bị từ chối rõ ràng.
      try {
        assertSyncWriteAllowed(req, entity, action, data);
        if (entity === 'sale' && ['create', 'update'].includes(action)) {
          assertSalePayloadComplete(data);
        }
      } catch (guardErr) {
        failed.push({ index: idx, entity, entity_id, reason: guardErr.code || guardErr.message });
        return;
      }

      if (entity_id && client_updated_at) {
        const serverRow = db.prepare(`SELECT updated_at FROM ${tableName} WHERE id = ?`).get(entity_id);
        if (serverRow && serverRow.updated_at && new Date(serverRow.updated_at) > new Date(client_updated_at)) {
          conflicts.push({ index: idx, entity, entity_id, reason: 'server_newer' });
          return;
        }
      }

      try {
        // NEW-01: entity whitelist nhưng chưa có handler → `failed`, không
        // đánh dấu applied/dedup (tránh mất change vĩnh viễn).
        // B6.1-A: mọi thay đổi của một change (sale + sale_items + keg +
        // dedup) nằm trong CÙNG một transaction → crash giữa chừng không thể
        // để lại trạng thái "đã ghi sale nhưng chưa ghi dedup" (retry sẽ tạo
        // trùng). Handler con dùng transaction lồng nhau = savepoint.
        const applyChangeTx = db.transaction(() => {
          switch (entity) {
            case 'sale': applySaleChange(action, entity_id, data); break;
            case 'customer': applyCustomerChange(req, action, entity_id, data); break;
            case 'product': applyProductChange(req, action, entity_id, data); break;
            case 'expense': applyExpenseChange(action, entity_id, data); break;
            case 'payment': applyPaymentChange(req, action, entity_id, data); break;
            case 'keg_transaction': applyKegTransactionChange(req, action, entity_id, data); break;
            default: {
              const e = new Error('unsupported_entity_handler');
              e.code = 'UNSUPPORTED_ENTITY_HANDLER';
              throw e;
            }
          }
          if (key) persistDedupTx([key]);
        });

        try {
          applyChangeTx();
        } catch (txErr) {
          if (txErr.code === 'UNSUPPORTED_ENTITY_HANDLER') {
            failed.push({ index: idx, entity, entity_id, reason: 'unsupported_entity_handler' });
            return;
          }
          throw txErr;
        }
        applied.push({ index: idx, entity, entity_id: (data && data.__appliedEntityId) || entity_id });
        if (key) newlyApplied.push(key);
        synced++;
      } catch (itemErr) {
        // Lỗi cục bộ 1 item → không chặn các item còn lại
        failed.push({ index: idx, entity, entity_id, reason: itemErr.message });
      }
    });

    // Các key đã ghi trong transaction ở trên; giữ lời gọi này để đồng bộ
    // với `/batch` (idempotent INSERT OR IGNORE, không ghi trùng).
    persistDedup(newlyApplied);

    res.json({
      success: true,
      synced,
      conflicts,
      duplicates,
      applied,
      failed,
      synced_at: new Date().toISOString(),
    });
  } catch (err) {
    logger.error('Sync push error', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// POST /api/sync/pull - Pull changes from server since last sync
router.post('/pull', (req, res) => {
  try {
    const { lastSync = '1970-01-01T00:00:00.000Z' } = req.body;
    const tablesToQuery = new Set(Object.values(ENTITY_TO_TABLE));
    const changes = {};

    tablesToQuery.forEach(table => {
      try {
        const tableInfo = db.prepare(`PRAGMA table_info(${table})`).all();
        const columnNames = tableInfo.map(col => col.name);
        const hasUpdatedAt = columnNames.includes('updated_at');
        const hasCreatedAt = columnNames.includes('created_at');

        if (!hasUpdatedAt && !hasCreatedAt) return;

        const rows = db.prepare(`
          SELECT * FROM ${table}
          WHERE (updated_at > ? AND updated_at IS NOT NULL) OR created_at > ?
          ORDER BY updated_at ASC
          LIMIT 1000
        `).all(lastSync, lastSync);

        if (rows.length > 0) changes[table] = rows;
      } catch (tableErr) {
        logger.warn(`Skipping sync for non-existent table: ${table}`);
      }
    });

    let pendingQueue = [];
    try {
      pendingQueue = db.prepare(`
        SELECT * FROM sync_queue
        WHERE synced_at IS NULL AND status IN ('pending', 'failed', 'processing')
        ORDER BY created_at ASC LIMIT 100
      `).all();
    } catch (e) {
      logger.warn('sync_queue table not found, skipping');
    }

    res.json(syncReadPayload(req, { success: true, changes, pendingQueue, serverTime: new Date().toISOString(), lastSync }));
  } catch (err) {
    logger.error('Sync pull error', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// GET /api/sync/export - Lightweight export for local DB sync
router.get('/export', (req, res) => {
  try {
    const since = req.query.since || '1970-01-01T00:00:00.000Z';
    const result = {};
    const tablesToQuery = ['customers', 'products', 'sales'];

    tablesToQuery.forEach(table => {
      try {
        const rows = db.prepare(`
          SELECT * FROM ${table}
          WHERE (updated_at > ? AND updated_at IS NOT NULL) OR created_at > ?
          ORDER BY updated_at ASC
          LIMIT 2000
        `).all(since, since);

        if (rows.length > 0) result[table] = rows;
      } catch (tableErr) {}
    });

    res.json(syncReadPayload(req, result));
  } catch (err) {
    logger.error('Sync export error', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// GET /api/sync/status - Check sync status
router.get('/status', (req, res) => {
  try {
    const pending = db.prepare(
      "SELECT COUNT(*) as count FROM sync_queue WHERE synced_at IS NULL AND status IN ('pending', 'failed', 'processing')"
    ).get();
    const lastSyncMeta = db.prepare("SELECT value FROM sync_meta WHERE key = 'last_sync'").get();
    const syncedTotal = db.prepare('SELECT COUNT(*) as count FROM sync_queue WHERE synced_at IS NOT NULL').get();

    res.json({
      pending: pending.count,
      lastSync: lastSyncMeta?.value || null,
      syncedTotal: syncedTotal.count,
      serverTime: new Date().toISOString(),
      version: '2.0',
      processedCache: _processedIds.size
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/sync/mark - Mark items as synced
router.post('/mark', (req, res) => {
  try {
    const { ids = [] } = req.body;
    if (ids.length === 0) return res.json({ success: true });

    const placeholders = ids.map(() => '?').join(',');
    const result = db.prepare(
      `UPDATE sync_queue SET synced_at = ?, status = 'synced' WHERE id IN (${placeholders})`
    ).run(new Date().toISOString(), ...ids);

    db.prepare(`INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('last_sync', ?)`).run(new Date().toISOString());

    res.json({ success: true, marked: result.changes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ APPLY CHANGE HELPERS ============

function applySaleChange(action, entity_id, data) {
  if (action === 'create' || action === 'update') {
    // ── B6.1-A: validate TRƯỚC khi ghi bất kỳ dòng nào ────────────────────
    const check = validateSalePayload({
      data, action, db,
      warn: (msg) => logger.warn('[SYNC/SALE] payload warning', { msg, entity_id })
    });
    if (!check.ok) {
      const err = new Error(check.reason);
      err.code = 'INVALID_SALE_PAYLOAD';
      throw err;
    }

    // ── B6.1-A: sale + sale_items + keg khách trong MỘT transaction ───────
    // Trước đây: INSERT sales rồi mới INSERT sale_items ngoài transaction →
    // lỗi ở bước sau để lại đơn mồ côi. Nay mọi lỗi đều rollback toàn bộ.
    //
    // B6.1-F: server là SSOT cho thưởng. `normalizeSaleRewards` dùng lại
    // `RewardEngine` (cùng công thức với routes/api/sales.js) để tính
    // paid_quantity / reward_quantity / reward_source / delivered_quantity,
    // và trả về sản lượng tháng để cộng ĐÚNG MỘT LẦN trong cùng transaction.
    const applyTx = db.transaction(() => {
      // Sale id thực tế: ưu tiên entity_id; đơn offline có thể chỉ gửi data.id.
      // Nếu CẢ HAI đều thiếu (offline tạo đơn qua /api/sales → SW chặn và không
      // có id), để AUTOINCREMENT cấp id và trả về qua `data.__appliedEntityId`.
      let saleId = entity_id || data?.id || null;
      const normalized = normalizeSaleRewards({
        customerId: data?.customer_id || null,
        items: Array.isArray(data?.items) ? data.items : [],
      });
      // Server-authoritative total/profit khi đơn có thưởng (không tin client).
      const total = normalized.total !== null ? normalized.total : data?.total;
      const profit = normalized.profit !== null ? normalized.profit : data?.profit;

      const previous = saleId
        ? db.prepare('SELECT customer_id, date, deliver_kegs, return_kegs FROM sales WHERE id = ?').get(saleId)
        : null;
      const exists = Boolean(previous);
      const movement = resolveKegMovement(data, normalized);
      const deliverKegsToWrite = movement && movement.fromItems ? movement.deliver : data?.deliver_kegs;
      const returnKegsToWrite = data?.return_kegs;
      if (exists) {
        const { customer_id, date, keg_balance_after, type, note, status } = data || {};
        db.prepare(`
          UPDATE sales SET
            customer_id = COALESCE(?, customer_id),
            date = COALESCE(?, date),
            total = COALESCE(?, total),
            profit = COALESCE(?, profit),
            deliver_kegs = COALESCE(?, deliver_kegs),
            return_kegs = COALESCE(?, return_kegs),
            keg_balance_after = COALESCE(?, keg_balance_after),
            type = COALESCE(?, type),
            note = COALESCE(?, note),
            status = COALESCE(?, status),
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(customer_id, date, total, profit, deliverKegsToWrite, returnKegsToWrite, keg_balance_after, type, note, status, saleId);
      } else {
        const { customer_id, date, keg_balance_after, type = 'sale', note = '', status = 'completed' } = data || {};
        const deliverKegs = deliverKegsToWrite == null ? 0 : deliverKegsToWrite;
        const returnKegs = returnKegsToWrite == null ? 0 : returnKegsToWrite;
        // `date` do client gửi lên (đã là ngày nghiệp vụ của client).
        // `created_on` = ngày lịch thực server nhận đơn.
        // ⚠️ Biến `date` trong scope che global `Date` → không dùng `date(date)`.
        //    Dùng `db.getVietnamDateStr()` cho ngày lịch thực và giữ `date` gốc
        //    của client cho cột `date` (ngày nghiệp vụ).
        const info = db.prepare(`
          INSERT INTO sales (id, customer_id, date, created_on, total, profit, deliver_kegs, return_kegs, keg_balance_after, type, note, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(saleId, customer_id, date, db.getVietnamDateStr(), total, profit, deliverKegs, returnKegs, keg_balance_after, type, note, status);
        // Không có id từ client → dùng id AUTOINCREMENT vừa cấp cho các bước sau.
        if (!saleId) saleId = Number(info.lastInsertRowid);
        // Trả id thật về cho client (dùng khi ack `applied`).
        if (data && typeof data === 'object') data.__appliedEntityId = saleId;
      }

      if (data?.items && Array.isArray(data.items)) {
        db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(saleId);
        const insertItem = db.prepare(`
          INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, price_at_time,
                                  paid_quantity, reward_quantity, reward_source, reward_month, reward_year, delivered_quantity)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        normalized.items.forEach(item => {
          insertItem.run(
            saleId, item.product_id, item.product_slug, item.quantity, item.price,
            item.cost_price, item.profit, item.price || item.price_at_time,
            item.paid_quantity, item.reward_quantity, item.reward_source,
            item.reward_month, item.reward_year, item.delivered_quantity
          );
        });

        // ── B6.1-F: sản lượng tháng ─────────────────────────────────────
        // ⚠️ TÍNH LẠI cả tháng từ các đơn còn hiệu lực thay vì cộng delta:
        //    delta chỉ đúng khi số liệu cũ không lệch (đơn trước đó chưa được
        //    cộng, sửa đơn lỗi...). Tính lại thì luôn khớp với đơn.
        //    Sửa đơn có thể đổi khách hoặc đổi ngày → tính lại cả tháng CŨ
        //    của khách cũ và tháng MỚI của khách mới.
        const newCustomerId = data?.customer_id || previous?.customer_id || null;
        const newDate = String(data?.date || previous?.date || '').slice(0, 10);
        const oldDate = String(previous?.date || '').slice(0, 10);
        const targets = [];
        if (newCustomerId && newDate) {
          const [y, m] = newDate.split('-').map(Number);
          if (y && m) targets.push([newCustomerId, y, m]);
        }
        if (previous?.customer_id && oldDate) {
          const [y, m] = oldDate.split('-').map(Number);
          if (y && m) targets.push([previous.customer_id, y, m]);
        }
        const seen = new Set();
        for (const [cid, y, m] of targets) {
          const key = `${cid}:${y}:${m}`;
          if (seen.has(key)) continue;
          seen.add(key);
          PromotionService.rebuildCustomerMonthStats(cid, y, m);
        }
      }

      // ── B6.1-E: cập nhật số vỏ khách bằng DELTA, không ghi đè tuyệt đối ──
      // Số vỏ giao lấy từ dòng bình keg khi đơn có dòng hàng. Số máy khách
      // gửi chỉ dùng khi đơn không kèm dòng hàng (đơn thu vỏ cũ).
      // Sửa đơn thì cộng phần chênh lệch so với số đã ghi trên đơn.
      // Đổi khách thì hoàn vỏ cho khách cũ rồi cộng cho khách mới.
      const customerForKegs = data?.customer_id || previous?.customer_id;
      if (movement && customerForKegs && (!exists || movement.fromItems)) {
        const newReturn = returnKegsToWrite == null
          ? Number(previous?.return_kegs) || 0
          : Number(returnKegsToWrite) || 0;
        const newNet = movement.deliver - newReturn;
        if (!exists) {
          applyKegDelta(customerForKegs, newNet);
        } else {
          const prevNet = (Number(previous.deliver_kegs) || 0) - (Number(previous.return_kegs) || 0);
          const prevCustomer = previous.customer_id;
          if (prevCustomer && prevCustomer !== customerForKegs) {
            applyKegDelta(prevCustomer, -prevNet);
            applyKegDelta(customerForKegs, newNet);
          } else {
            applyKegDelta(customerForKegs, newNet - prevNet);
          }
        }
      }
    });

    applyTx();

    // ── Ngoài transaction: điều phố theo khu vực (fail-open, không ảnh hưởng
    //    tính toàn vẹn sale/items — applyAutoDispatch tự bọc try/catch) ─────
    const finalSaleId = entity_id || data?.id || data?.__appliedEntityId;
    if (finalSaleId) {
      const saleRow = db.prepare('SELECT customer_id FROM sales WHERE id = ?').get(finalSaleId);
      applyAutoDispatch(finalSaleId, saleRow?.customer_id);
    }
  } else if (action === 'delete') {
    const saleId = entity_id || data?.id;
    if (!saleId) return;
    const del = deleteSaleRestoringInventory(saleId);
    if (!del.ok) {
      if (del.code === 'returned') {
        logger.warn('Sync delete sale: skipped (đơn đã trả hàng)', { saleId });
      }
      return;
    }
    const debtResult = DebtService.reverseDebtForSale(parseInt(saleId, 10));
    if (!debtResult.success) {
      throw new Error(debtResult.error || 'Không đảo được công nợ khi xóa đơn');
    }
  }
}

function applyCustomerChange(req, action, entity_id, data) {
  assertSyncWriteAllowed(req, 'customer', action, data);
  if (action === 'create' || action === 'update') {
    const exists = db.prepare('SELECT id FROM customers WHERE id = ?').get(entity_id);
    // Ghi nhớ khu vực CŨ trước khi cập nhật (để biết có cần tái điều phố).
    const previous = exists
      ? db.prepare('SELECT region_id FROM customers WHERE id = ?').get(entity_id)
      : null;
    if (exists) {
      // ── B6.1-E2: KHÔNG ghi đè `keg_balance` ────────────────────────────
      // Số vỏ là số liệu GIAO DỊCH (cộng/trừ delta khi bán, thu vỏ, xoá đơn).
      // Ghi tuyệt đối từ snapshot offline sẽ đè mất số vỏ thiết bị khác vừa
      // ghi (last-writer-wins). Chỉnh tay vỏ dùng
      // `POST /api/payments/keg/update-balance` (có audit log).
      const _dc = data || {};
      const _isAdmin = isAdminSyncRequest(req);
      // Non-ADMIN (kể cả kèm giá trị 0 của client cũ) không được ghi đè
      // trường lõi công nợ/cọc — null ở đây = COALESCE giữ nguyên giá trị DB.
      const { name, phone, address, lat, lng, note, horizontal_fridge, vertical_fridge, archived, region_id } = _dc;
      const deposit = _isAdmin ? _dc.deposit : undefined;
      const debt = _isAdmin ? _dc.debt : undefined;
      db.prepare(`
        UPDATE customers SET
          name = COALESCE(?, name),
          phone = COALESCE(?, phone),
          deposit = COALESCE(?, deposit),
          debt = COALESCE(?, debt),
          address = COALESCE(?, address),
          lat = COALESCE(?, lat),
          lng = COALESCE(?, lng),
          note = COALESCE(?, note),
          horizontal_fridge = COALESCE(?, horizontal_fridge),
          vertical_fridge = COALESCE(?, vertical_fridge),
          archived = COALESCE(?, archived),
          region_id = COALESCE(?, region_id),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(name, phone, deposit, debt, address, lat, lng, note, horizontal_fridge, vertical_fridge, archived, region_id ?? null, entity_id);
      // Giữ `keg_stats.customer_holding` khớp tổng số vỏ khách.
      syncCustomerHolding();
    } else {
      const { name = 'Unknown', phone = '', deposit = 0, keg_balance = 0, debt = 0, address = '', lat, lng, note = '', horizontal_fridge = 0, vertical_fridge = 0, archived = 0, region_id = null } = data || {};
      db.prepare(`
        INSERT INTO customers (id, name, phone, deposit, keg_balance, debt, address, lat, lng, note, horizontal_fridge, vertical_fridge, archived, region_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(entity_id, name, phone, deposit, keg_balance, debt, address, lat, lng, note, horizontal_fridge, vertical_fridge, archived, region_id);
    }

    // ── TÁI ĐIỀU PHỐ ĐƠN KHI KHÁCH ĐỔI KHU VỰC (qua LAN sync) ────────────
    // Khách chuyển khu vực → đơn CHƯA hoàn tất của khách phải chuyển sang
    // tài xế phụ trách khu vực mới (hoặc về hàng đợi chờ điều phố nếu khu vực
    // mới chưa có tài xế). Đơn đã hoàn tất giữ nguyên lịch sử.
    //
    // ⚠️ `region_id = COALESCE(?, region_id)` nghĩa là `null` KHÔNG xoá được
    //    khu vực → chỉ xét khi client gửi khu vực KHÁC NULL.
    const effectiveRegionId =
      data && Object.prototype.hasOwnProperty.call(data, 'region_id') && data.region_id != null
        ? parseInt(data.region_id, 10)
        : previous
          ? previous.region_id
          : null;
    const previousRegionId = previous ? previous.region_id : null;

    if (effectiveRegionId !== previousRegionId) {
      try {
        RegionService.redispatchCustomerSales(entity_id, effectiveRegionId, {
          note: 'Tái điều phố: khách hàng đổi khu vực (LAN sync)',
        });
      } catch (e) {
        logger.error('[api/sync] redispatch customer sales error', { error: e.message });
      }
    }
  } else if (action === 'delete') {
    db.prepare('DELETE FROM customers WHERE id = ?').run(entity_id);
  }
}

function applyProductChange(req, action, entity_id, data) {
  assertSyncWriteAllowed(req, 'product');
  if (action === 'create' || action === 'update') {
    const exists = db.prepare('SELECT id FROM products WHERE id = ?').get(entity_id);
    if (exists) {
      const { name, slug, stock, damaged_stock, cost_price, sell_price, type } = data || {};
      const finalSlug = slug || (name ? toSlug(name) : null);
      db.prepare(`
        UPDATE products SET
          slug = COALESCE(?, slug),
          name = COALESCE(?, name),
          stock = COALESCE(?, stock),
          damaged_stock = COALESCE(?, damaged_stock),
          cost_price = COALESCE(?, cost_price),
          sell_price = COALESCE(?, sell_price),
          type = COALESCE(?, type),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(finalSlug, name, stock, damaged_stock, cost_price, sell_price, type, entity_id);
      if (finalSlug) db.prepare('UPDATE prices SET product_slug = ? WHERE product_id = ?').run(finalSlug, entity_id);
    } else {
      const { name, slug, stock = 0, damaged_stock = 0, cost_price, sell_price, type = 'keg' } = data || {};
      const finalSlug = slug || (name ? toSlug(name) : null);
      db.prepare(`
        INSERT INTO products (id, slug, name, stock, damaged_stock, cost_price, sell_price, type)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(entity_id, finalSlug, name, stock, damaged_stock, cost_price, sell_price, type);
    }
  } else if (action === 'delete') {
    db.prepare('DELETE FROM products WHERE id = ?').run(entity_id);
  }
}

function applyExpenseChange(action, entity_id, data) {
  if (action === 'create' || action === 'update') {
    const exists = db.prepare('SELECT id FROM expenses WHERE id = ?').get(entity_id);
    if (exists) {
      const { category, type, amount, description, date, time, km, order_id, is_auto } = data || {};
      db.prepare(`
        UPDATE expenses SET
          category = COALESCE(?, category),
          type = COALESCE(?, type),
          amount = COALESCE(?, amount),
          description = COALESCE(?, description),
          date = COALESCE(?, date),
          time = COALESCE(?, time),
          km = COALESCE(?, km),
          order_id = COALESCE(?, order_id),
          is_auto = COALESCE(?, is_auto),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(category, type, amount, description, date, time, km, order_id, is_auto, entity_id);
    } else {
      const { category = 'other', type = '', amount, description = '', date, time, km, order_id, is_auto = 0 } = data || {};
      db.prepare(`
        INSERT INTO expenses (id, category, type, amount, description, date, time, km, order_id, is_auto)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(entity_id, category, type, amount, description, date, time, km, order_id, is_auto);
    }
  } else if (action === 'delete') {
    db.prepare('DELETE FROM expenses WHERE id = ?').run(entity_id);
  }
}

function applyPaymentChange(req, action, entity_id, data) {
  assertSyncWriteAllowed(req, 'payment');
  if (action === 'create' || action === 'update') {
    const exists = db.prepare('SELECT id FROM payments WHERE id = ?').get(entity_id);
    if (exists) {
      const { customer_id, amount, date, note } = data || {};
      db.prepare(`
        UPDATE payments SET
          customer_id = COALESCE(?, customer_id),
          amount = COALESCE(?, amount),
          date = COALESCE(?, date),
          note = COALESCE(?, note),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(customer_id, amount, date, note, entity_id);
    } else {
      const { customer_id, amount, date, note = '' } = data || {};
      db.prepare(`
        INSERT INTO payments (id, customer_id, amount, date, note)
        VALUES (?, ?, ?, ?, ?)
      `).run(entity_id, customer_id, amount, date, note);
    }
  } else if (action === 'delete') {
    db.prepare('DELETE FROM payments WHERE id = ?').run(entity_id);
  }
}

function applyKegTransactionChange(req, action, entity_id, data) {
  assertSyncWriteAllowed(req, 'keg_transaction');
  if (action === 'create' || action === 'update') {
    const exists = db.prepare('SELECT id FROM keg_transactions_log WHERE id = ?').get(entity_id);
    if (exists) {
      const { customer_id, type, quantity, note, date } = data || {};
      db.prepare(`
        UPDATE keg_transactions_log SET
          customer_id = COALESCE(?, customer_id),
          type = COALESCE(?, type),
          quantity = COALESCE(?, quantity),
          note = COALESCE(?, note),
          date = COALESCE(?, date),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(customer_id, type, quantity, note, date, entity_id);
    } else {
      const { customer_id, type, quantity, note = '', date } = data || {};
      db.prepare(`
        INSERT INTO keg_transactions_log (id, customer_id, type, quantity, note, date)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(entity_id, customer_id, type, quantity, note, date);
    }
  } else if (action === 'delete') {
    db.prepare('DELETE FROM keg_transactions_log WHERE id = ?').run(entity_id);
  }
}

module.exports = router;
