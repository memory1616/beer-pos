const express = require('express');
const router = express.Router();
const db = require('../database');
const path = require('path');
const PreOrderSQL = require('../src/services/PreOrderSQL');

// GET /customers - Serve HTML file
router.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, '../views/customers.html'));
});

// GET /customers/data - Get customers page data
router.get('/data', (req, res) => {
  // ⚠️ Tháng/năm theo GIỜ VIỆT NAM (không dùng `new Date()` — giờ máy).
  const todayStr = db.getVietnamDateStr();
  const currentYear = todayStr.slice(0, 4);
  const currentMonthStr = todayStr.slice(5, 7);

  // Pagination: page=1&limit=100 (default 100 per page for client-side search)
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit) || 100));
  const offset = (page - 1) * limit;
  const tab = req.query.tab || 'active';
  const search = req.query.search || '';

  const whereClause = tab === 'archived' ? 'c.archived = 1' : 'c.archived = 0';

  // Search filter - search in name and phone
  let searchClause = '';
  let searchParams = [];
  if (search) {
    searchClause = ` AND (c.name LIKE ? OR c.phone LIKE ?)`;
    const searchPattern = `%${search}%`;
    searchParams = [searchPattern, searchPattern];
  }

  // Filter theo khu vực kinh doanh
  let regionClause = '';
  const regionId = parseInt(req.query.regionId, 10);
  if (regionId) {
    regionClause = ' AND c.region_id = ?';
    searchParams.push(regionId);
  }

  const baseQuery = `
    SELECT c.*,
      r.name AS region_name,
      r.code AS region_code,
      (SELECT GROUP_CONCAT(p.name || ': ' || pr.price) FROM prices pr JOIN products p ON pr.product_id = p.id WHERE pr.customer_id = c.id) as prices,
      c.last_order_date as last_sale_date,
      COALESCE(cm.monthly_kegs, 0) as monthly_liters,
      COALESCE(cm.monthly_revenue, 0) as monthly_revenue,
      COALESCE(cs.total_revenue, 0) as total_revenue,
      CASE
        WHEN c.last_order_date IS NULL THEN NULL
        ELSE CAST(julianday(date('now','localtime')) - julianday(date(c.last_order_date)) AS INTEGER)
      END as days_since_last_order
    FROM customers c
    LEFT JOIN business_regions r ON r.id = c.region_id
      LEFT JOIN (
      SELECT customer_id,
        COALESCE(SUM(si.quantity), 0) as monthly_kegs,
        SUM(s.total) as monthly_revenue
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      JOIN products p ON p.id = si.product_id
      WHERE s.type = 'sale' AND s.archived = 0
        AND strftime('%Y', s.date) = ? AND strftime('%m', s.date) = ?
        AND si.price > 0 AND p.type = 'keg'
        AND ${PreOrderSQL.COUNTED_FILTER}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER}
      GROUP BY customer_id
    ) cm ON cm.customer_id = c.id
    LEFT JOIN (
      SELECT customer_id, COALESCE(SUM(total), 0) as total_revenue
      FROM sales WHERE type = 'sale' AND archived = 0
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
      GROUP BY customer_id
    ) cs ON cs.customer_id = c.id
    WHERE ${whereClause}${searchClause}${regionClause}
    ORDER BY c.name
  `;

  const queryParams = [currentYear.toString(), currentMonthStr, todayStr, ...searchParams];

  if (tab === 'archived') {
    const countQuery = `SELECT COUNT(*) as total FROM customers c WHERE c.archived = 1${searchClause}${regionClause}`;
    const totalResult = db.prepare(countQuery).get(...searchParams);
    const total = totalResult.total;
    const totalPages = Math.ceil(total / limit);
    const archived = db.prepare(baseQuery + ' LIMIT ? OFFSET ?').all(...queryParams, limit, offset);
    return res.json({ customers: [], archived, total, page, totalPages, limit, archivedTotal: total });
  } else {
    const countQuery = `SELECT COUNT(*) as total FROM customers c WHERE c.archived = 0${searchClause}${regionClause}`;
    const totalResult = db.prepare(countQuery).get(...searchParams);
    const total = totalResult.total;
    const totalPages = Math.ceil(total / limit);
    const customers = db.prepare(baseQuery + ' LIMIT ? OFFSET ?').all(...queryParams, limit, offset);
    return res.json({ customers, archived: [], total, page, totalPages, limit, activeTotal: total });
  }
});

// GET /customers/:id - Customer detail page
router.get('/:id', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, '../views/customer-detail.html'));
});

module.exports = router;
