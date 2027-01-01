const express = require('express');
const router = express.Router();
const db = require('../database');
const path = require('path');
const logger = require('../src/utils/logger');
const PreOrderSQL = require('../src/services/PreOrderSQL');



// GET /sale - Serve HTML file
router.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, '../views/sales.html'));
});

// API: Get sales page data
router.get('/data', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  const customers = db.prepare(`
    SELECT c.id, c.name, c.phone, c.deposit, c.keg_balance, c.address, c.lat, c.lng,
           c.note, c.archived, c.region_id, c.debt_code, c.debt, c.monthly_expected,
           c.monthly_purchased_liters, c.first_order_date, c.last_order_date,
           c.promotion_enabled, c.new_shop_enabled, c.reward_enabled, c.reward_tier,
           c.horizontal_fridge, c.vertical_fridge, c.exclude_expected, c.created_at,
           r.name AS region_name, r.code AS region_code,
           a.driver_username AS region_driver_username,
           a.driver_id AS region_driver_id
    FROM customers c
    LEFT JOIN business_regions r ON r.id = c.region_id
    LEFT JOIN region_driver_assignments a
           ON a.region_id = c.region_id AND a.active = 1
    WHERE c.archived = 0
    ORDER BY c.name
  `).all();
  const products = db.prepare('SELECT id, slug, name, stock, sell_price, type, damaged_stock FROM products WHERE archived = 0 ORDER BY name').all();

  // Get prices for each customer-product combination
  const prices = db.prepare('SELECT customer_id, product_id, product_slug, price FROM prices').all();
  const priceMap = {};
  prices.forEach(p => {
    if (!priceMap[p.customer_id]) priceMap[p.customer_id] = {};
    priceMap[p.customer_id][p.product_id] = p.price;
    if (p.product_slug) {
      if (!priceMap[p.customer_id]._bySlug) priceMap[p.customer_id]._bySlug = {};
      priceMap[p.customer_id]._bySlug[p.product_slug] = p.price;
    }
  });

  res.json({ customers, products, priceMap });
});

// API: Get recent sales history (for POS page)
router.get('/history', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');

  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = 5;
  const offset = (page - 1) * limit;

  const year = req.query.year ? parseInt(req.query.year) : null;
  const month = req.query.month ? parseInt(req.query.month) : null;

  // ── BỘ LỌC "HÔM NAY" (2026-11-29) ────────────────────────────────────
  // Lọc theo NGÀY GIAO của đơn:
  //   - Đơn đặt trước đã RELEASED → `preorder_date` (ngày giao mong muốn).
  //   - Đơn thường → `created_on` (ngày lập đơn, giờ VN).
  // KHÔNG dùng `sales.date` — vì `date` của đơn ĐẶT TRƯỚC là ngày GIAO
  // (tương lai), còn `created_on` mới là ngày lập đơn.
  // ⚠️ Đơn đặt trước lập HÔM QUA cho giao HÔM NAY (`created_on` = hôm qua,
  //    `preorder_date` = hôm nay) → lọc cứng theo `created_on` sẽ làm mất
  //    đơn khỏi danh sách "ĐƠN GẦN ĐÂY" của ngày giao.
  const today = db.getVietnamDateStr();
  const onlyToday =
    req.query.today === '1' || req.query.today === 'true' || req.query.today === 'today';

  let whereClause = "WHERE s.type IN ('sale', 'replacement', 'damage_return') AND s.archived = 0";
  const params = [];

  if (year && month) {
    const yStr = String(year);
    const mStr = String(month).padStart(2, '0');
    whereClause += " AND strftime('%Y-%m', s.date) = ?";
    params.push(yStr + '-' + mStr);
  }

  if (onlyToday) {
    whereClause += ` AND ${PreOrderSQL.DELIVERY_DATE_EXPR} = ?`;
    params.push(today);
  }

  const countRow = db.prepare(`SELECT COUNT(*) as count FROM sales s ${whereClause}`).get(...params);
  const total = countRow.count;
  const totalPages = Math.ceil(total / limit);

  const sales = db.prepare(`
    SELECT s.id, s.date, s.sale_time, s.total, s.type, s.status,
      COALESCE(c.name, 'Khách lẻ') as customer_name,
      s.deliver_kegs, s.return_kegs,
      s.preorder_status, s.preorder_date, s.preorder_released_at
    FROM sales s
    LEFT JOIN customers c ON s.customer_id = c.id
    ${whereClause}
    ORDER BY
      CASE WHEN ${PreOrderSQL.DELIVERY_DATE_EXPR} = ? THEN 0 ELSE 1 END,
      datetime(COALESCE(s.created_on, s.date) || ' ' || COALESCE(s.sale_time, '00:00:00')) DESC,
      s.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, today, limit, offset);

  const salesWithItems = sales.map(s => {
    const items = db.prepare(`
      SELECT si.quantity, si.price, si.paid_quantity, si.reward_quantity, si.delivered_quantity,
             p.name as product_name, p.type
      FROM sale_items si
      JOIN products p ON p.id = si.product_id AND p.archived = 0
      WHERE si.sale_id = ?
    `).all(s.id);
    return { ...s, items };
  });

  res.json({ sales: salesWithItems, total, page, totalPages });
});

// API: Get single sale detail
router.get('/:id', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const sale = db.prepare(`
    SELECT s.id, s.customer_id, s.date, s.total, s.profit, s.deliver_kegs, s.return_kegs,
      s.keg_balance_after, s.type, s.note, s.status, s.returned_amount, s.returned_quantity,
      s.distance_km, s.duration_min, s.route_index, s.route_polyline, s.payment_status,
      s.archived, s.promo_free_liters, s.promo_type, s.reward_liters_used, s.sales_id,
      s.sale_time, s.driver_username, s.delivery_status, s.is_credit, s.created_on,
      s.region_id, s.region_name, s.region_driver_username, s.dispatch_status,
      s.preorder_status, s.preorder_date, s.preorder_released_at, s.returned_profit,
      s.created_at, s.updated_at,
      COALESCE(c.name, 'Khách lẻ') as customer_name,
      c.keg_balance as customer_keg_balance,
      c.debt_code as customer_debt_code
    FROM sales s
    LEFT JOIN customers c ON s.customer_id = c.id
    WHERE s.id = ?
  `).get(req.params.id);
  if (!sale) return res.status(404).json({ error: 'Not found' });

  const items = db.prepare(`
    SELECT si.id, si.product_id, si.quantity, si.price, si.cost_price, si.profit, si.product_slug,
      si.paid_quantity, si.reward_quantity, si.delivered_quantity, si.reward_source,
      p.name as product_name, p.slug, p.type
    FROM sale_items si
    JOIN products p ON p.id = si.product_id
    WHERE si.sale_id = ?
  `).all(req.params.id);

  res.json({ sale: { ...sale, items } });
});

// POST /sale/create → forward to /api/sales
router.post('/create', (req, res) => {
  logger.info(`[sales-route] POST /create → forwarding to /api/sales`);
  req.url = '/';  // root of api/sales router
  require('./api/sales')(req, res, () => {
    logger.warn(`[sales-route] api/sales POST / returned 404`);
    res.status(404).json({ error: 'Not found in api/sales' });
  });
});

// PUT /sale/update/:id → forward to /api/sales/:id
router.put('/update/:id', (req, res) => {
  logger.info(`[sales-route] PUT /update/${req.params.id} → forwarding to /api/sales`);
  req.url = req.params.id;   // strip leading slash: Express strips mount prefix anyway
  require('./api/sales')(req, res, () => {
    logger.warn(`[sales-route] api/sales returned 404 for id=${req.params.id}`);
    res.status(404).json({ error: 'Not found in api/sales' });
  });
});

module.exports = router;
