const express = require('express');
const router = express.Router();
const db = require('../database');
const PreOrderSQL = require('../src/services/PreOrderSQL');
const { PAID_QUANTITY_SQL } = require('../src/services/rewardDeduction');

// GET /analytics - Serve analytics page
router.get('/', (req, res) => {
  res.sendFile(require('path').join(__dirname, '../views', 'analytics.html'));
});

// GET /analytics/summary - Get analytics summary data (used by analytics.html page)
router.get('/summary', (req, res) => {
  try {
    // ⚠️ Ngày phải theo GIỜ VIỆT NAM — trước đây dùng `toISOString()` (giờ UTC)
    //    → lệch 1 ngày trong khoảng 00:00–07:00 giờ VN.
    const today = db.getVietnamDateStr();

    const todayStats = db.prepare(`
      SELECT
        COALESCE(SUM(total), 0) as revenue,
        COALESCE(SUM(profit), 0) as profit
      FROM sales WHERE archived = 0 AND type = 'sale' AND (status IS NULL OR status != 'returned') AND date LIKE ?
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
    `).get(today + '%', today);

    const startOfMonthStr = today.slice(0, 7) + '-01';

    const monthStats = db.prepare(`
      SELECT
        COALESCE(SUM(total), 0) as revenue,
        COALESCE(SUM(profit), 0) as profit
      FROM sales WHERE archived = 0 AND type = 'sale' AND (status IS NULL OR status != 'returned') AND date >= ? AND date <= ?
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
    `).get(startOfMonthStr, today, today);

    const topProducts = db.prepare(`
      SELECT p.name, SUM(${PAID_QUANTITY_SQL}) as qty
      FROM sale_items si
      JOIN products p ON p.id = si.product_id
      JOIN sales s ON s.id = si.sale_id
      WHERE s.archived = 0 AND s.type = 'sale' AND (s.status IS NULL OR s.status != 'returned') AND si.price > 0 AND s.date >= ? AND s.date <= ?
        AND ${PreOrderSQL.COUNTED_FILTER}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER}
      GROUP BY p.id
      ORDER BY qty DESC
      LIMIT 5
    `).all(startOfMonthStr, today, today);

    // ⚠️ `topCustomers` lấy TOÀN BỘ thời gian (không lọc kỳ) → chỉ thêm
    //    `COUNTED_FILTER` (loại đơn chờ), KHÔNG thêm `NOT_FUTURE_FILTER`.
    const topCustomers = db.prepare(`
      SELECT c.name, SUM(s.total) as revenue
      FROM sales s
      JOIN customers c ON c.id = s.customer_id
      WHERE s.archived = 0 AND s.type = 'sale' AND (s.status IS NULL OR s.status != 'returned') AND c.archived = 0
        AND ${PreOrderSQL.COUNTED_FILTER}
      GROUP BY c.id
      ORDER BY revenue DESC
      LIMIT 5
    `).all();

    // 6 tháng gần nhất — tính từ ngày VIỆT NAM (`today`), không dùng
    // `date('now', ...)` (giờ UTC) để tránh lệch 1 ngày ở ranh giới tháng.
    const sixMonthsAgoStr = (() => {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() - 6);
      return d.toISOString().slice(0, 7) + '-01';
    })();

    const monthlyRaw = db.prepare(`
      SELECT
        strftime('%Y-%m', date) as month,
        SUM(total) as revenue,
        SUM(profit) as profit
      FROM sales
      WHERE archived = 0 AND type = 'sale' AND (status IS NULL OR status != 'returned') AND date >= ?
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
      GROUP BY month
      ORDER BY month ASC
    `).all(sixMonthsAgoStr, today);

    const monthly = monthlyRaw.map(m => ({
      month: new Date(m.month + '-01').toLocaleDateString('vi-VN', { month: 'short', year: 'numeric' }),
      revenue: m.revenue || 0,
      profit: m.profit || 0
    }));

    res.json({
      today: todayStats,
      month: monthStats,
      topProducts,
      topCustomers,
      monthly
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;