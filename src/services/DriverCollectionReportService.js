/**
 * DriverCollectionReportService — Báo cáo vỏ thu / tiền mặt / hàng cần giao
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC ĐÍCH:
 *  Admin cần 1 bảng tổng hợp theo ngày (mặc định hôm nay) cho biết:
 *   • VỎ THU VỀ      — số vỏ rỗng khách trả lại cho tài xế trong ngày.
 *   • TIỀN MẶT THU   — số tiền mặt tài xế thu hộ trong ngày.
 *   • HÀNG CẦN GIAO  — tổng số lít từng loại sản phẩm của các đơn đã bán
 *                      + được phân công cho tài xế → dùng để XUẤT KHO.
 *
 * NGUỒN DỮ LIỆU:
 *  • VỎ THU VỀ — `sales.return_kegs` của các đơn CÓ NGÀY GIAO trong ngày
 *                của tài xế
 *                + `driver_keg_receipts.kegs` (phiếu thu vỏ độc lập).
 *                ⚠ KHÔNG cộng `delivery_records.collected_kegs` — phiếu giao
 *                của đơn hôm qua giao xong hôm nay làm số liệu gộp đôi.
 *  • TIỀN MẶT — `driver_cash_collections` (ngày NGHIỆP VỤ, status != 'reversed').
 *  • HÀNG CẦN GIAO — `sale_items.quantity` của các đơn có ngày giao trong ngày
 *                (kể cả đơn đặt trước đã release), gom theo sản phẩm.
 *
 * AN TOÀN:
 *  - READ-ONLY — không ghi/xoá gì.
 *  - Ngày mặc định = NGÀY NGHIỆP VỤ (cutoff 19:00) → khớp KPI dashboard.
 */

const db = require('../../database');
const logger = require('../utils/logger');
const PreOrderSQL = require('./PreOrderSQL');

/** Chuẩn hoá ngày YYYY-MM-DD. Trả null nếu sai định dạng. */
function normalizeDate(value) {
  if (!value) return null;
  const raw = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(raw + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return null;
  return raw;
}

/** Ngày nghiệp vụ (cutoff 19:00) — dùng làm mặc định. */
function getBusinessDate() {
  try {
    if (typeof db.getBusinessDateStr === 'function') return db.getBusinessDateStr();
  } catch (_) {
    /* ignore */
  }
  const now = new Date();
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return (
    vn.getUTCFullYear() +
    '-' +
    String(vn.getUTCMonth() + 1).padStart(2, '0') +
    '-' +
    String(vn.getUTCDate()).padStart(2, '0')
  );
}

/**
 * Danh sách tài xế (hồ sơ + tài khoản đăng nhập), gồm cả tài xế đã khoá
 * để báo cáo vẫn hiển thị lịch sử thu vỏ / tiền mặt của họ.
 *
 * GHI CHÚ: dữ liệu cũ có thể có NHIỀU hồ sơ `driver_staff` cùng username
 * → phải gom theo username, không hiện trùng dòng.
 */
function listDrivers() {
  const rows = db
    .prepare(
      `SELECT ds.username AS username,
              MAX(COALESCE(ds.full_name, '')) AS full_name,
              MIN(COALESCE(ds.active, 1)) AS staff_active,
              MAX(COALESCE(au.active, 1)) AS account_active
       FROM driver_staff ds
       LEFT JOIN app_users au ON au.id = ds.app_user_id
       WHERE COALESCE(ds.username, '') != ''
       GROUP BY ds.username
       UNION
       SELECT au.username, au.full_name, 1, au.active
       FROM app_users au
       WHERE au.role = 'DRIVER' AND COALESCE(au.username, '') != ''`
    )
    .all();

  // Gom lần nữa theo username (UNION đã loại trùng, nhưng driver_staff có thể
  // trùng với app_users nếu tài khoản chưa gắn app_user_id).
  const byUsername = new Map();
  rows.forEach((r) => {
    const existing = byUsername.get(r.username);
    if (!existing) {
      byUsername.set(r.username, {
        username: r.username,
        fullName: r.full_name || r.username,
        staffActive: r.staff_active,
        accountActive: r.account_active,
      });
      return;
    }
    // Ưu tiên hồ sơ có tên đầy đủ + gộp trạng thái khoá.
    if (!existing.fullName || existing.fullName === existing.username) {
      if (r.full_name) existing.fullName = r.full_name;
    }
    existing.staffActive = Math.min(existing.staffActive, r.staff_active);
    existing.accountActive = Math.min(existing.accountActive, r.account_active);
  });

  return Array.from(byUsername.values()).map((d) => ({
    username: d.username,
    fullName: d.fullName || d.username,
    locked: !d.staffActive || !d.accountActive,
  }));
}

/**
 * VỎ THU VỀ theo tài xế trong ngày.
 *
 * ⚠ ĐỔI NGHIỆP VỤ (2026-11-29): chỉ tính VỎ THU VỀ (khách trả lại vỏ rỗng)
 * trên CÁC ĐƠN TẠO HÔM NAY của tài xế → `sales.return_kegs`.
 * KHÔNG cộng `delivery_records.collected_kegs` nữa vì:
 *   - phiếu giao của đơn HÔM QUA giao xong HÔM NAY cũng được tính → gộp đôi,
 *   - và số vỏ thu đã có trong `sales.return_kegs` của chính đơn đó.
 * (Trước đây dùng 3 nguồn + dedupe MAX → ra 471 thay vì 392.)
 *
 * @param {string} date - YYYY-MM-DD
 * @returns {Map<string, number>} username → số vỏ thu
 */
function getCollectedKegsByDriver(date) {
  const rows = db
    .prepare(
      `SELECT s.driver_username AS username,
              COALESCE(SUM(s.return_kegs), 0) AS kegs
       FROM sales s
       WHERE s.type IN ('sale', 'replacement')
         AND s.archived = 0
         AND s.deleted = 0
         AND COALESCE(s.driver_username, '') != ''
         AND ${PreOrderSQL.DELIVERY_DATE_EXPR} = ?
         AND COALESCE(s.preorder_status, '') != 'SCHEDULED'
       GROUP BY s.driver_username`
    )
    .all(date);

  const map = new Map();
  rows.forEach((r) => {
    if (!r.username) return;
    map.set(r.username, Number(r.kegs) || 0);
  });
  return map;
}

/**
 * VỎ THU VỀ riêng từ PHIẾU THU VỎ độc lập (`driver_keg_receipts`)
 * — tài xế thu vỏ rỗng ngoài chuyến giao (không gắn đơn).
 * @param {string} date - YYYY-MM-DD
 * @returns {Map<string, number>}
 */
function getKegReceiptsByDriver(date) {
  const rows = db
    .prepare(
      `SELECT driver_username, COALESCE(SUM(kegs), 0) AS kegs
       FROM driver_keg_receipts
       WHERE COALESCE(kegs, 0) > 0
         AND COALESCE(driver_username, '') != ''
         AND DATE(created_at) = ?
       GROUP BY driver_username`
    )
    .all(date);

  const map = new Map();
  rows.forEach((r) => {
    if (!r.driver_username) return;
    map.set(r.driver_username, Number(r.kegs) || 0);
  });
  return map;
}

/**
 * HÀNG CẦN GIAO HÔM NAY của tài xế — TỔNG theo TỪNG LOẠI SẢN PHẨM.
 *
 * Phạm vi: CÁC ĐƠN ĐÃ BÁN + được phân công cho tài xế, tạo hôm nay.
 *   - Bao gồm đơn ĐẶT TRƯỚC đã release (preorder_status = 'RELEASED').
 *   - Loại đơn đặt trước còn chờ ('SCHEDULED') — chưa giao.
 *   - Loại đơn đã huỷ / lưu trữ.
 *
 * Số lít lấy từ `sale_items.quantity` (số lít bán trên đơn) — dùng để
 * xuất kho. Gom theo sản phẩm (product slug/name) cho từng tài xế.
 *
 * @param {string} date - YYYY-MM-DD
 * @returns {Map<string, Array<{name:string, slug:string, type:string, qty:number}>>}
 */
function getGoodsToDeliverByDriver(date) {
  const rows = db
    .prepare(
      `SELECT s.driver_username AS username,
              COALESCE(p.slug, '') AS slug,
              COALESCE(p.name, si.product_slug, 'Sản phẩm') AS name,
              COALESCE(p.type, 'keg') AS ptype,
              SUM(COALESCE(si.quantity, 0)) AS qty
       FROM sales s
       JOIN sale_items si ON si.sale_id = s.id
       LEFT JOIN products p ON p.id = si.product_id
       WHERE s.type IN ('sale', 'replacement')
         AND s.archived = 0
         AND s.deleted = 0
         AND COALESCE(s.driver_username, '') != ''
         AND ${PreOrderSQL.DELIVERY_DATE_EXPR} = ?
         AND COALESCE(s.preorder_status, '') != 'SCHEDULED'
       GROUP BY s.driver_username, slug, name, ptype`
    )
    .all(date);

  const map = new Map();
  rows.forEach((r) => {
    if (!r.username) return;
    if (!map.has(r.username)) map.set(r.username, []);
    map.get(r.username).push({
      name: r.name,
      slug: r.slug || '',
      type: r.ptype || 'keg',
      qty: Number(r.qty) || 0,
    });
  });

  // Sắp xếp: sản phẩm giao nhiều nhất trước.
  map.forEach((list) => list.sort((a, b) => b.qty - a.qty));
  return map;
}

/**
 * Tiền mặt thu theo tài xế trong ngày (ngày nghiệp vụ).
 * @param {string} date - YYYY-MM-DD
 * @returns {Map<string, {amount:number, count:number}>}
 */
function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Các lần thu tiền mặt trong ngày, gom theo tài xế.
 * Cùng khách thu hai lần thì hai dòng. Phiếu đảo và số tiền 0 không vào danh sách.
 * @param {string} date - YYYY-MM-DD
 * @returns {Array<{username:string, fullName:string, total:number, lines:Array<{customerName:string, amount:number}>}>}
 */
function listCashCollectedFromCustomers(date) {
  const businessDate = normalizeDate(date) || getBusinessDate();
  const rows = db
    .prepare(
      `SELECT id, driver_username, customer_name, amount
         FROM driver_cash_collections
        WHERE business_date = ? AND status != 'reversed'
        ORDER BY id ASC`
    )
    .all(businessDate);

  const nameByUser = new Map();
  listDrivers().forEach((d) => {
    nameByUser.set(d.username, d.fullName || d.username);
  });

  const groups = new Map();
  rows.forEach((row) => {
    const amount = Number(row.amount) || 0;
    if (!row.driver_username || amount === 0) return;
    if (!groups.has(row.driver_username)) {
      groups.set(row.driver_username, {
        username: row.driver_username,
        fullName: nameByUser.get(row.driver_username) || row.driver_username,
        total: 0,
        lines: [],
      });
    }
    const group = groups.get(row.driver_username);
    const customerName = String(row.customer_name == null ? '' : row.customer_name).trim();
    group.lines.push({
      customerName: customerName || 'Khách không tên',
      amount: roundMoney(amount),
    });
    group.total = roundMoney(group.total + amount);
  });

  return Array.from(groups.values()).sort((a, b) => {
    if (a.total !== b.total) return b.total - a.total;
    return String(a.fullName).localeCompare(String(b.fullName), 'vi');
  });
}

function getCashByDriver(date) {
  const rows = db
    .prepare(
      `SELECT driver_username,
              COALESCE(SUM(amount), 0) AS total_amount,
              COUNT(*) AS collection_count
       FROM driver_cash_collections
       WHERE business_date = ? AND status != 'reversed'
       GROUP BY driver_username`
    )
    .all(date);

  const map = new Map();
  rows.forEach((r) => {
    if (!r.driver_username) return;
    map.set(r.driver_username, {
      amount: Number(r.total_amount) || 0,
      count: r.collection_count || 0,
    });
  });
  return map;
}

/**
 * Số phiếu giao trong ngày / đã giao xong, theo tài xế.
 * @param {string} date - YYYY-MM-DD
 * @returns {Map<string, {delivered:number, total:number}>}
 */
function getDeliveriesByDriver(date) {
  const rows = db
    .prepare(
      `SELECT driver_username,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'DELIVERED' THEN 1 ELSE 0 END) AS delivered
       FROM delivery_records
       WHERE COALESCE(driver_username, '') != ''
         AND DATE(COALESCE(NULLIF(completed_at, ''), updated_at, scheduled_date)) = ?
       GROUP BY driver_username`
    )
    .all(date);

  const map = new Map();
  rows.forEach((r) => {
    if (!r.driver_username) return;
    map.set(r.driver_username, {
      delivered: r.delivered || 0,
      total: r.total || 0,
    });
  });
  return map;
}

/**
 * Báo cáo tổng hợp theo tài xế (ngày mặc định = ngày nghiệp vụ hôm nay).
 *
 * Mỗi tài xế có:
 *   • `kegsCollected` — VỎ THU VỀ hôm nay (khách trả lại vỏ rỗng).
 *   • `cashCollected` — TIỀN MẶT thu hộ hôm nay.
 *   • `goods`        — HÀNG CẦN GIAO hôm nay, TỔNG theo từng loại sản phẩm
 *                      (số lít) — dùng để xuất kho.
 *
 * @param {object} [opts]
 * @param {string} [opts.date] - YYYY-MM-DD (mặc định ngày nghiệp vụ hôm nay)
 * @returns {{success:boolean, error?:string, date:string, drivers:Array, totals:object}}
 */
function getReport(opts = {}) {
  const date = normalizeDate(opts.date) || getBusinessDate();

  try {
    const drivers = listDrivers();
    const kegMap = getCollectedKegsByDriver(date);
    const receiptMap = getKegReceiptsByDriver(date);
    const cashMap = getCashByDriver(date);
    const goodsMap = getGoodsToDeliverByDriver(date);

    const rows = drivers.map((d) => {
      const kegs = kegMap.get(d.username) || 0;
      const receiptKegs = receiptMap.get(d.username) || 0;
      const cash = cashMap.get(d.username) || { amount: 0, count: 0 };
      const goods = goodsMap.get(d.username) || [];
      return {
        username: d.username,
        fullName: d.fullName,
        locked: d.locked,
        // Vỏ thu = vỏ trên đơn + phiếu thu vỏ độc lập (không gắn đơn).
        kegsCollected: kegs + receiptKegs,
        cashCollected: Math.round((cash.amount || 0) * 100) / 100,
        cashCount: cash.count || 0,
        // Hàng cần giao hôm nay (tổng theo từng loại).
        goods,
        goodsLiters: goods.reduce((s, g) => s + g.qty, 0),
      };
    });

    // Tài xế có phát sinh nhưng không có hồ sơ (dữ liệu cũ) → vẫn phải hiện.
    const known = new Set(rows.map((r) => r.username));
    const addOrphan = (username) => {
      if (known.has(username)) return;
      known.add(username);
      const cash = cashMap.get(username) || { amount: 0, count: 0 };
      const goods = goodsMap.get(username) || [];
      rows.push({
        username,
        fullName: username,
        locked: false,
        kegsCollected: (kegMap.get(username) || 0) + (receiptMap.get(username) || 0),
        cashCollected: Math.round((cash.amount || 0) * 100) / 100,
        cashCount: cash.count || 0,
        goods,
        goodsLiters: goods.reduce((s, g) => s + g.qty, 0),
      });
    };
    kegMap.forEach((_v, username) => addOrphan(username));
    receiptMap.forEach((_v, username) => addOrphan(username));
    cashMap.forEach((_v, username) => addOrphan(username));
    goodsMap.forEach((_v, username) => addOrphan(username));

    // Sắp xếp: tài xế có phát sinh trước (vỏ + tiền mặt + hàng), rồi theo tên.
    rows.sort((a, b) => {
      const aAct = a.kegsCollected + a.cashCollected + a.goodsLiters;
      const bAct = b.kegsCollected + b.cashCollected + b.goodsLiters;
      if (aAct !== bAct) return bAct - aAct;
      return String(a.fullName).localeCompare(String(b.fullName), 'vi');
    });

    const totals = rows.reduce(
      (acc, r) => {
        acc.kegsCollected += r.kegsCollected;
        acc.cashCollected = Math.round((acc.cashCollected + r.cashCollected) * 100) / 100;
        acc.cashCount += r.cashCount;
        acc.litersToDeliver += r.goodsLiters;
        return acc;
      },
      {
        kegsCollected: 0,
        cashCollected: 0,
        cashCount: 0,
        litersToDeliver: 0,
      }
    );

    return {
      success: true,
      date,
      drivers: rows,
      totals,
      cashFromCustomers: listCashCollectedFromCustomers(date),
    };
  } catch (err) {
    logger.error('[DriverCollectionReport] getReport error', { error: err.message });
    return {
      success: false,
      error: err.message,
      date,
      drivers: [],
      totals: {},
      cashFromCustomers: [],
    };
  }
}

module.exports = {
  normalizeDate,
  getBusinessDate,
  listDrivers,
  getCollectedKegsByDriver,
  getKegReceiptsByDriver,
  getCashByDriver,
  listCashCollectedFromCustomers,
  getGoodsToDeliverByDriver,
  getDeliveriesByDriver,
  getReport,
};
