/**
 * DriverCollectionReportService — Báo cáo "Vỏ thu - Tiền mặt thu" của từng tài xế
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC ĐÍCH:
 *  Admin cần 1 bảng tổng hợp theo ngày (mặc định hôm nay) cho biết:
 *   • Vỏ thu về      — số vỏ rỗng tài xế thu được từ khách trong ngày.
 *   • Tiền mặt thu   — số tiền mặt tài xế thu hộ trong ngày.
 *   • Giao hôm nay   — CHI TIẾT từng phiếu giao: khách + sản phẩm + số lít
 *                      giao thực tế → dùng để XUẤT KHO.
 *
 * NGUỒN DỮ LIỆU (giống hệt logic Driver Portal để số liệu khớp):
 *  • VỎ THU — 3 nguồn, DEDUPE theo đơn (MAX) để không đếm trùng:
 *      A) `sales.return_kegs`            — vỏ thu trên đơn của chính tài xế.
 *      B) `delivery_records.collected_kegs` — vỏ thu trên phiếu giao.
 *      C) `driver_keg_receipts.kegs`     — phiếu thu vỏ độc lập (không gắn đơn).
 *  • TIỀN MẶT — `driver_cash_collections` (ngày NGHIỆP VỤ, status != 'reversed').
 *
 * AN TOÀN:
 *  - READ-ONLY — không ghi/xoá gì.
 *  - Ngày mặc định = NGÀY NGHIỆP VỤ (cutoff 19:00) → khớp KPI dashboard.
 */

const db = require('../../database');
const logger = require('../utils/logger');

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
 * Vỏ thu theo tài xế trong ngày — DEDUPE theo đơn.
 *
 * Chiến lược: lấy 3 nguồn riêng, gộp theo (driver_username, order_key),
 * lấy MAX để 1 đơn chỉ tính 1 lần (khớp logic Driver Portal).
 *
 * @param {string} date - YYYY-MM-DD
 * @returns {Map<string, number>} username → số vỏ thu
 */
function getCollectedKegsByDriver(date) {
  // order_key: sale_id (>0) cho đơn, -id cho phiếu giao không gắn đơn,
  //            -1000000000-id cho phiếu thu vỏ độc lập (không trùng nhau).
  const perDriverOrder = new Map(); // key: username + '|' + order_key → số vỏ

  const put = (username, orderKey, kegs) => {
    if (!username) return;
    const k = username + '|' + orderKey;
    const prev = perDriverOrder.get(k);
    if (prev === undefined || kegs > prev) perDriverOrder.set(k, kegs);
  };

  // ── A) Vỏ thu trên đơn của chính tài xế ────────────────────────────────
  const salesRows = db
    .prepare(
      `SELECT s.id AS sale_id,
              s.driver_username AS username,
              COALESCE(s.return_kegs, 0) AS kegs
       FROM sales s
       WHERE s.type IN ('sale', 'replacement')
         AND s.archived = 0
         AND s.deleted = 0
         AND COALESCE(s.driver_username, '') != ''
         AND COALESCE(DATE(s.created_on), DATE(s.date)) = ?
         AND COALESCE(s.preorder_status, '') != 'SCHEDULED'`
    )
    .all(date);
  salesRows.forEach((r) => put(r.username, r.sale_id, Number(r.kegs) || 0));

  // ── B) Vỏ thu trên phiếu giao của tài xế ───────────────────────────────
  const deliveryRows = db
    .prepare(
      `SELECT dr.id AS delivery_id,
              dr.sale_id AS sale_id,
              dr.driver_username AS username,
              COALESCE(dr.collected_kegs, 0) AS kegs
       FROM delivery_records dr
       WHERE COALESCE(dr.collected_kegs, 0) > 0
         AND COALESCE(dr.driver_username, '') != ''
         AND DATE(COALESCE(NULLIF(dr.completed_at, ''), dr.updated_at, dr.scheduled_date)) = ?`
    )
    .all(date);
  deliveryRows.forEach((r) => {
    const key = r.sale_id ? r.sale_id : -r.delivery_id;
    put(r.username, key, Number(r.kegs) || 0);
  });

  // ── C) Phiếu thu vỏ độc lập (không gắn đơn) ────────────────────────────
  const receiptRows = db
    .prepare(
      `SELECT r.id AS receipt_id,
              r.driver_username AS username,
              COALESCE(r.kegs, 0) AS kegs
       FROM driver_keg_receipts r
       WHERE COALESCE(r.kegs, 0) > 0
         AND COALESCE(r.driver_username, '') != ''
         AND DATE(r.created_at) = ?`
    )
    .all(date);
  receiptRows.forEach((r) => put(r.username, -1000000000 - r.receipt_id, Number(r.kegs) || 0));

  // ── Tổng theo tài xế ───────────────────────────────────────────────────
  const map = new Map();
  perDriverOrder.forEach((kegs, compositeKey) => {
    const username = compositeKey.split('|')[0];
    map.set(username, (map.get(username) || 0) + kegs);
  });
  return map;
}

/**
 * Tiền mặt thu theo tài xế trong ngày (ngày nghiệp vụ).
 * @param {string} date - YYYY-MM-DD
 * @returns {Map<string, {amount:number, count:number}>}
 */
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
 * CHI TIẾT PHIẾU GIAO TRONG NGÀY của từng tài xế — "giao đi những gì".
 *
 * Mỗi phiếu giao = 1 dòng: tên khách + danh sách sản phẩm đã giao (số lít)
 * + số vỏ thu về. Đây là thông tin admin dùng để XUẤT KHO.
 *
 * Số lít: ưu tiên `delivery_record_items.delivered_quantity` (tài xế đã xác
 * nhận giao thực tế). Nếu tài xế CHƯA xác nhận số lít (= 0) → dùng
 * `expected_quantity` (số lít dự kiến trên đơn) và đánh dấu
 * `litersEstimated = true` để admin biết đây là số liệu ước tính.
 *
 * @param {string} date - YYYY-MM-DD
 * @returns {Map<string, Array<{customer, products:Array, kegs:number, status:string}>>}
 */
function getDeliveryDetailsByDriver(date) {
  // 1. Phiếu giao trong ngày
  const deliveries = db
    .prepare(
      `SELECT dr.id, dr.driver_username, dr.status, dr.collected_kegs, dr.delivered_liters,
              COALESCE(c.name, 'Khách lẻ') AS customer_name
       FROM delivery_records dr
       LEFT JOIN customers c ON c.id = dr.customer_id
       WHERE COALESCE(dr.driver_username, '') != ''
         AND DATE(COALESCE(NULLIF(dr.completed_at, ''), dr.updated_at, dr.scheduled_date)) = ?
       ORDER BY dr.id`
    )
    .all(date);

  if (!deliveries.length) return new Map();

  // 2. Chi tiết sản phẩm từng phiếu
  const ids = deliveries.map((d) => d.id);
  const placeholders = ids.map(() => '?').join(',');
  let items = [];
  try {
    items = db
      .prepare(
        `SELECT delivery_id, product_name, expected_quantity, delivered_quantity
         FROM delivery_record_items
         WHERE delivery_id IN (${placeholders})`
      )
      .all(...ids);
  } catch (_) {
    items = [];
  }

  const itemsByDelivery = new Map();
  items.forEach((it) => {
    if (!itemsByDelivery.has(it.delivery_id)) itemsByDelivery.set(it.delivery_id, []);
    const delivered = Number(it.delivered_quantity) || 0;
    const expected = Number(it.expected_quantity) || 0;
    itemsByDelivery.get(it.delivery_id).push({
      name: it.product_name || 'Sản phẩm',
      // Tài xế chưa xác nhận số lít → dùng số dự kiến (để xuất kho).
      liters: delivered > 0 ? delivered : expected,
      confirmed: delivered > 0,
    });
  });

  // 3. Gom theo tài xế
  const map = new Map();
  deliveries.forEach((d) => {
    if (!d.driver_username) return;
    if (!map.has(d.driver_username)) map.set(d.driver_username, []);

    let products = itemsByDelivery.get(d.id) || [];
    let estimated = false;

    // Không có item → dùng tổng lít của phiếu (không rõ sản phẩm)
    if (!products.length && Number(d.delivered_liters) > 0) {
      products = [{ name: 'Tổng lít giao', liters: Number(d.delivered_liters) || 0, confirmed: true }];
    }

    // Có item nhưng tất cả đều chưa xác nhận → tổng lít phiếu = 0 → dùng
    // tổng số lít dự kiến của các item.
    const hasConfirmed = products.some((p) => p.confirmed);
    if (products.length && !hasConfirmed) estimated = true;

    const totalLiters = hasConfirmed
      ? products.filter((p) => p.confirmed).reduce((s, p) => s + p.liters, 0)
      : products.reduce((s, p) => s + p.liters, 0);

    map.get(d.driver_username).push({
      customer: d.customer_name,
      status: d.status,
      kegs: Number(d.collected_kegs) || 0,
      liters: totalLiters,
      litersEstimated: estimated,
      products,
    });
  });

  return map;
}

/**
 * Báo cáo tổng hợp "Vỏ thu - Tiền mặt thu" của từng tài xế.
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
    const cashMap = getCashByDriver(date);
    const deliveryMap = getDeliveriesByDriver(date);
    const detailMap = getDeliveryDetailsByDriver(date);

    const rows = drivers.map((d) => {
      const kegs = kegMap.get(d.username) || 0;
      const cash = cashMap.get(d.username) || { amount: 0, count: 0 };
      const deliveries = deliveryMap.get(d.username) || { delivered: 0, total: 0 };
      return {
        username: d.username,
        fullName: d.fullName,
        locked: d.locked,
        kegsCollected: kegs,
        cashCollected: Math.round((cash.amount || 0) * 100) / 100,
        cashCount: cash.count || 0,
        deliveriesCompleted: deliveries.delivered || 0,
        deliveriesTotal: deliveries.total || 0,
        deliveries: detailMap.get(d.username) || [],
      };
    });

    // Tài xế có phát sinh nhưng không có hồ sơ (dữ liệu cũ) → vẫn phải hiện.
    const known = new Set(rows.map((r) => r.username));
    kegMap.forEach((kegs, username) => {
      if (known.has(username)) return;
      known.add(username);
      const cash = cashMap.get(username) || { amount: 0, count: 0 };
      const deliveries = deliveryMap.get(username) || { delivered: 0, total: 0 };
      rows.push({
        username,
        fullName: username,
        locked: false,
        kegsCollected: kegs,
        cashCollected: Math.round((cash.amount || 0) * 100) / 100,
        cashCount: cash.count || 0,
        deliveriesCompleted: deliveries.delivered || 0,
        deliveriesTotal: deliveries.total || 0,
        deliveries: detailMap.get(username) || [],
      });
    });
    cashMap.forEach((_cash, username) => {
      if (known.has(username)) return;
      known.add(username);
      const deliveries = deliveryMap.get(username) || { delivered: 0, total: 0 };
      rows.push({
        username,
        fullName: username,
        locked: false,
        kegsCollected: 0,
        cashCollected: Math.round((cashMap.get(username).amount || 0) * 100) / 100,
        cashCount: cashMap.get(username).count || 0,
        deliveriesCompleted: deliveries.delivered || 0,
        deliveriesTotal: deliveries.total || 0,
        deliveries: detailMap.get(username) || [],
      });
    });
    // Tài xế chỉ có phiếu giao (không có vỏ thu / tiền mặt) → vẫn phải hiện.
    detailMap.forEach((list, username) => {
      if (known.has(username)) return;
      known.add(username);
      const deliveries = deliveryMap.get(username) || { delivered: 0, total: 0 };
      rows.push({
        username,
        fullName: username,
        locked: false,
        kegsCollected: 0,
        cashCollected: 0,
        cashCount: 0,
        deliveriesCompleted: deliveries.delivered || 0,
        deliveriesTotal: deliveries.total || 0,
        deliveries: list,
      });
    });

    // Sắp xếp: tài xế có phát sinh trước, theo tiền mặt giảm dần.
    rows.sort((a, b) => {
      const aAct = a.kegsCollected + a.cashCollected + a.deliveriesTotal;
      const bAct = b.kegsCollected + b.cashCollected + b.deliveriesTotal;
      if (aAct !== bAct) return bAct - aAct;
      return String(a.fullName).localeCompare(String(b.fullName), 'vi');
    });

    const totals = rows.reduce(
      (acc, r) => {
        acc.kegsCollected += r.kegsCollected;
        acc.cashCollected = Math.round((acc.cashCollected + r.cashCollected) * 100) / 100;
        acc.cashCount += r.cashCount;
        acc.deliveriesCompleted += r.deliveriesCompleted;
        (r.deliveries || []).forEach((dl) => {
          acc.litersDelivered += dl.liters || 0;
        });
        return acc;
      },
      {
        kegsCollected: 0,
        cashCollected: 0,
        cashCount: 0,
        deliveriesCompleted: 0,
        litersDelivered: 0,
      }
    );

    return { success: true, date, drivers: rows, totals };
  } catch (err) {
    logger.error('[DriverCollectionReport] getReport error', { error: err.message });
    return { success: false, error: err.message, date, drivers: [], totals: {} };
  }
}

module.exports = {
  normalizeDate,
  getBusinessDate,
  listDrivers,
  getCollectedKegsByDriver,
  getCashByDriver,
  getDeliveriesByDriver,
  getDeliveryDetailsByDriver,
  getReport,
};
