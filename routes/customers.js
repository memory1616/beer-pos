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

  // ── Tháng trước (để so sánh sản lượng tháng này vs tháng trước) ──
  // Tháng 1 → tháng 12 năm trước.
  let prevYear = currentYear;
  let prevMonth = Number(currentMonthStr) - 1;
  if (prevMonth === 0) {
    prevMonth = 12;
    prevYear = Number(currentYear) - 1;
  }
  prevYear = String(prevYear);
  const prevMonthStr = String(prevMonth).padStart(2, '0');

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
    SELECT c.id, c.name, c.phone, c.deposit, c.keg_balance, c.created_at, c.debt,
      c.address, c.lat, c.lng, c.last_order_date, c.horizontal_fridge, c.vertical_fridge,
      c.note, c.archived, c.exclude_expected, c.monthly_expected, c.first_order_date,
      c.monthly_purchased_liters, c.reward_tier, c.reward_claimed, c.reward_claimed_at,
      c.promotion_enabled, c.new_shop_enabled, c.reward_enabled, c.tier, c.segment_id,
      c.region_id, c.debt_code,
      r.name AS region_name,
      r.code AS region_code,
      (SELECT GROUP_CONCAT(p.name || ': ' || pr.price) FROM prices pr JOIN products p ON pr.product_id = p.id WHERE pr.customer_id = c.id) as prices,
      c.last_order_date as last_sale_date,
      COALESCE(cm.monthly_kegs, 0) as monthly_liters,
      COALESCE(cm.monthly_revenue, 0) as monthly_revenue,
      COALESCE(cs.total_revenue, 0) as total_revenue,
      COALESCE(av.avg_liters_3m, 0) as avg_liters_3m,
      mom.liters_this_month,
      mom.liters_last_month,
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
    LEFT JOIN (
      -- Sản lượng trung bình 3 tháng gần nhất (chỉ tính tháng có phát sinh).
      -- Dùng làm chuẩn 100% cho thanh kỳ vọng → mốc co giãn theo thực tế
      -- từng khách, không ai bị "vượt 1000%" như khi dùng mốc chung 200 bình.
      SELECT customer_id,
        ROUND(SUM(purchased_liters) / COUNT(*), 1) as avg_liters_3m
      FROM (
        SELECT customer_id, year, month, purchased_liters,
          ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY year DESC, month DESC) as rn
        FROM customer_monthly_stats
        WHERE purchased_liters > 0
      ) ranked
      WHERE rn <= 3
      GROUP BY customer_id
    ) av ON av.customer_id = c.id
    LEFT JOIN (
      -- Sản lượng THÁNG NÀY vs THÁNG TRƯỚC (đơn vị: bình).
      -- Nguồn: customer_monthly_stats.purchased_liters — cùng nguồn mà
      -- RewardEngine / customers.monthly_purchased_liters dùng, nên đã bao gồm
      -- cả phần mua thật và phần thưởng, và được cập nhật khi sửa/xoá đơn.
      -- ⚠️ Chỉ so THÁNG NGHIỆP VỤ (theo year/month của stats), không suy ra
      --    từ cột sales.date — cutoff 19:00 khiến 2 nguồn lệch nhau.
      SELECT customer_id,
        MAX(CASE WHEN year = ? AND month = ? THEN purchased_liters END) AS liters_this_month,
        MAX(CASE WHEN year = ? AND month = ? THEN purchased_liters END) AS liters_last_month
      FROM customer_monthly_stats
      GROUP BY customer_id
    ) mom ON mom.customer_id = c.id
    WHERE ${whereClause}${searchClause}${regionClause}
    ORDER BY c.name
  `;

  const queryParams = [
    currentYear.toString(), currentMonthStr, todayStr,        // cm (sản lượng/doanh thu tháng này)
    currentYear.toString(), currentMonthStr,                   // mom: tháng này
    prevYear.toString(), prevMonthStr,                         // mom: tháng trước
    ...searchParams
  ];

  // ── Mốc kỳ vọng doanh số (KPI) ──
  // customers.monthly_expected = mốc riêng của từng khách (NULL = dùng mốc chung).
  // settings.monthly_expected = mốc chung cho cả hệ thống (mặc định 200 bình/tháng).
  // Trả cả 2 về client để thẻ khách vẽ được thanh kỳ vọng.
  let sharedExpected = null;
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'monthly_expected'").get();
    if (row && row.value !== null && row.value !== undefined && Number(row.value) > 0) {
      sharedExpected = Number(row.value);
    }
  } catch (e) {
    // settings chưa có bảng → bỏ qua, client tự fallback
  }

  if (tab === 'archived') {
    const countQuery = `SELECT COUNT(*) as total FROM customers c WHERE c.archived = 1${searchClause}${regionClause}`;
    const totalResult = db.prepare(countQuery).get(...searchParams);
    const total = totalResult.total;
    const totalPages = Math.ceil(total / limit);
    const archived = db.prepare(baseQuery + ' LIMIT ? OFFSET ?').all(...queryParams, limit, offset);
    return res.json({ customers: [], archived, total, page, totalPages, limit, archivedTotal: total, monthlyExpected: sharedExpected });
  } else {
    const countQuery = `SELECT COUNT(*) as total FROM customers c WHERE c.archived = 0${searchClause}${regionClause}`;
    const totalResult = db.prepare(countQuery).get(...searchParams);
    const total = totalResult.total;
    const totalPages = Math.ceil(total / limit);
    const customers = db.prepare(baseQuery + ' LIMIT ? OFFSET ?').all(...queryParams, limit, offset);
    return res.json({ customers, archived: [], total, page, totalPages, limit, activeTotal: total, monthlyExpected: sharedExpected });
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
