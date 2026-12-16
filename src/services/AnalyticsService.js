/**
 * AnalyticsService
 * Tách từ src/services/index.js. index.js vẫn khởi tạo và export instance.
 */
const db = require('../../database');
const PreOrderSQL = require('./PreOrderSQL');

// ============================================================
// ANALYTICS SERVICE - Business logic cho báo cáo
// ============================================================
class AnalyticsService {
  /**
   * Dashboard summary - tất cả KPIs trong 1 query
   */
  getDashboardSummary(period = 'today') {
    const dates = this._getDateRange(period);
    const { startDate, endDate } = dates;

    // Batch query - lấy tất cả trong 1 transaction
    const getData = db.transaction(() => {
      // Revenue & Profit
      const revenue = db.prepare(`
        SELECT
          COALESCE(SUM(total), 0) as total,
          COALESCE(SUM(profit), 0) as profit,
          COUNT(*) as order_count
        FROM sales
        WHERE type = 'sale'
          AND (status IS NULL OR status != 'returned')
          AND archived = 0
          AND date(date) >= date(?)
          AND date(date) <= date(?)
          AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
          AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
      `).get(startDate, endDate, endDate);

      // Expenses
      const expenses = db.prepare(`
        SELECT COALESCE(SUM(amount), 0) as total
        FROM expenses
        WHERE date >= ? AND date <= ?
      `).get(startDate, endDate);

      // Top products
      const topProducts = db.prepare(`
        SELECT p.name, SUM(si.quantity) as qty, SUM(si.profit) as profit
        FROM sale_items si
        JOIN sales s ON s.id = si.sale_id
        JOIN products p ON p.id = si.product_id
        WHERE s.type = 'sale'
          AND (s.status IS NULL OR s.status != 'returned')
          AND date(s.date) >= date(?)
          AND date(s.date) <= date(?)
          AND ${PreOrderSQL.COUNTED_FILTER}
          AND ${PreOrderSQL.NOT_FUTURE_FILTER}
        GROUP BY p.id
        ORDER BY qty DESC
        LIMIT 5
      `).all(startDate, endDate, endDate);

      // Recent sales
      const recentSales = db.prepare(`
        SELECT s.*, COALESCE(c.name, 'Khách lẻ') as customer_name
        FROM sales s
        LEFT JOIN customers c ON c.id = s.customer_id
        WHERE s.type = 'sale'
          AND (s.status IS NULL OR s.status != 'returned')
          AND s.archived = 0
        ORDER BY datetime(s.date) DESC
        LIMIT 10
      `).all();

      // Low stock
      const lowStock = db.prepare(`
        SELECT * FROM products
        WHERE archived = 0 AND stock < 10
        ORDER BY stock ASC
        LIMIT 10
      `).all();

      return { revenue, expenses, topProducts, recentSales, lowStock };
    });

    const data = getData();

    return {
      period,
      startDate,
      endDate,
      revenue: data.revenue.total,
      profit: data.revenue.profit,
      orders: data.revenue.order_count,
      expenses: data.expenses.total,
      netProfit: data.revenue.profit - data.expenses.total,
      topProducts: data.topProducts,
      recentSales: data.recentSales,
      lowStock: data.lowStock
    };
  }

  /**
   * Get date range từ period
   */
  _getDateRange(period) {
    // Ngày NGHIỆP VỤ (cutoff 19:00): `sales.date` đã lưu ngày nghiệp vụ →
    // lọc theo ngày nghiệp vụ là đúng (đơn sau 19:00 không tính vào hôm nay).
    const businessToday = db.getBusinessDateStr();
    let startDate;
    const endDate = businessToday;

    switch (period) {
      case 'today':
        startDate = businessToday;
        break;
      case 'week': {
        const d = new Date(`${businessToday}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() - 7);
        startDate = d.toISOString().slice(0, 10);
        break;
      }
      case 'month':
        startDate = `${businessToday.slice(0, 7)}-01`;
        break;
      case 'year':
        startDate = `${businessToday.slice(0, 4)}-01-01`;
        break;
      default:
        startDate = businessToday;
    }

    return { startDate, endDate };
  }
}

module.exports = AnalyticsService;
