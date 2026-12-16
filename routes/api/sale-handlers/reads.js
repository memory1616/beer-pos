'use strict';
const {
  db,
  logger,
  PreOrderSQL
} = require('./shared');

function register_get_(router) {
// GET /api/sales - Lấy danh sách hóa đơn (phân trang, mặc định tháng hiện tại)
router.get('/', (req, res) => {
  // PERFORMANCE: ?fields=id,date,total,profit reduces payload for list views
  const { fields, month, status } = req.query;
  // Phân trang: PHẢI ép về số nguyên — req.query trả string, và giá trị
  // undefined/rỗng làm SQLite ném "datatype mismatch" khi bind vào LIMIT ?.
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 50));
  let saleFields = 's.*';
  if (fields) {
    const requestedFields = fields.split(',').map(f => f.trim()).filter(Boolean);
    const allowed = ['id','date','total','profit','customer_id','deliver_kegs','return_kegs','keg_balance_after','type','status','note','payment_status','distance_km','duration_min','route_index','route_polyline','returned_amount','returned_quantity','returned_profit','preorder_status','preorder_date','preorder_released_at','driver_username'];
    const valid = requestedFields.filter(f => allowed.includes(f));
    if (valid.length > 0) saleFields = 's.' + valid.join(', s.');
  }
  
  let whereClause = "WHERE s.type IN ('sale', 'replacement', 'damage_return') AND s.archived = 0";
  const params = [];
  
  if (month) {
    whereClause += " AND strftime('%Y-%m', s.date) = ?";
    params.push(month);
  }
  
  // Filter theo status (mặc định chỉ lấy completed)
  if (status && status !== 'all') {
    whereClause += " AND s.status = ?";
    params.push(status);
  } else if (!status) {
    // Mặc định hiển thị hóa đơn chưa trả + đơn đổi bia lỗi
    whereClause += " AND (s.status IS NULL OR s.status != 'returned' OR s.type IN ('replacement', 'damage_return'))";
  }
  
  // Get total count
  const totalCount = db.prepare(`SELECT COUNT(*) as count FROM sales s ${whereClause}`).get(...params);
  
  // Get paginated sales
  const offset = (page - 1) * limit;
  const sales = db.prepare(`
    SELECT ${saleFields}, COALESCE(c.name, 'Khách lẻ') as customer_name,
      (SELECT COALESCE(SUM(si.quantity), 0) FROM sale_items si WHERE si.sale_id = s.id) as items_qty
    FROM sales s
    LEFT JOIN customers c ON s.customer_id = c.id
    ${whereClause}
    ORDER BY datetime(s.date) DESC, s.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);
  
  res.json({ 
    sales, 
    total: totalCount.count,
    page,
    limit,
    totalPages: Math.ceil(totalCount.count / limit)
  });
});

}

function register_get_walkin_kegs(router) {
// GET /api/sales/walkin-kegs - Lấy đơn bán cho khách lẻ (không có customer_id)
router.get('/walkin-kegs', (req, res) => {
  try {
    const { month } = req.query;
    // Ép số nguyên — chuỗi rỗng/undefined làm LIMIT ? ném "datatype mismatch".
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 50));

    let whereClause = `
      WHERE s.type = 'sale'
        AND s.archived = 0
        AND (s.customer_id IS NULL OR s.customer_id = 0)
    `;
    const params = [];

    if (month) {
      whereClause += " AND strftime('%Y-%m', s.date) = ?";
      params.push(month);
    }

    const totalCount = db.prepare(`
      SELECT COUNT(*) as count FROM sales s ${whereClause}
    `).get(...params);

    const offset = (page - 1) * limit;
    const sales = db.prepare(`
      SELECT
        s.id,
        s.date,
        s.total,
        s.profit,
        s.deliver_kegs,
        s.return_kegs,
        s.type,
        s.note,
        s.archived,
        s.customer_id,
        s.keg_balance_after,
        (SELECT GROUP_CONCAT(si.quantity || 'x ' || COALESCE(p.name, si.product_slug, 'SP'), ' | ')
         FROM sale_items si
         LEFT JOIN products p ON si.product_id = p.id
         WHERE si.sale_id = s.id) as items_summary,
        (SELECT SUM(si.quantity) FROM sale_items si WHERE si.sale_id = s.id) as items_qty
      FROM sales s
      ${whereClause}
      ORDER BY datetime(s.date) DESC
      LIMIT ? OFFSET ?
    `).all(...params, parseInt(limit), parseInt(offset));

    res.json({
      sales,
      total: totalCount.count,
      page: parseInt(page),
      limit: parseInt(limit),
      totalPages: Math.ceil(totalCount.count / limit)
    });
  } catch (err) {
    logger.error('Walkin kegs error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy danh sách: ' + err.message });
  }
});

}

function register_get_walkin_kegs_summary(router) {
// GET /api/sales/walkin-kegs/summary - Tổng hợp số vỏ keg của khách lẻ
router.get('/walkin-kegs/summary', (req, res) => {
  try {
    const totalDelivered = db.prepare(`
      SELECT COALESCE(SUM(deliver_kegs), 0) as total FROM sales
      WHERE type = 'sale' AND archived = 0 AND (customer_id IS NULL OR customer_id = 0)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
    `).get();

    const totalReturned = db.prepare(`
      SELECT COALESCE(SUM(return_kegs), 0) as total FROM sales
      WHERE type = 'sale' AND archived = 0 AND (customer_id IS NULL OR customer_id = 0)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
    `).get();

    const notCollected = totalDelivered.total - totalReturned.total;

    const monthly = db.prepare(`
      SELECT
        strftime('%Y-%m', date) as month,
        COALESCE(SUM(deliver_kegs), 0) as delivered,
        COALESCE(SUM(return_kegs), 0) as returned
      FROM sales
      WHERE type = 'sale' AND archived = 0 AND (customer_id IS NULL OR customer_id = 0)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
      GROUP BY strftime('%Y-%m', date)
      ORDER BY month DESC
      LIMIT 12
    `).all();

    res.json({
      totalDelivered: totalDelivered.total,
      totalReturned: totalReturned.total,
      notCollected,
      monthly
    });
  } catch (err) {
    logger.error('Walkin kegs summary error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy tổng hợp: ' + err.message });
  }
});

}

function register_get_export(router) {
// GET /api/sales/export - Xuất toàn bộ dữ liệu bán hàng (đặt TRƯỚC /:id để tránh bị shadow)
router.get('/export', (req, res) => {
  try {
    const sales = db.prepare('SELECT * FROM sales ORDER BY datetime(date) DESC').all();
    const saleItems = db.prepare('SELECT * FROM sale_items').all();
    res.json({ sales, sale_items: saleItems });
  } catch (err) {
    logger.error('[EXPORT ERROR]', err);
    res.status(500).json({ error: 'Export failed: ' + err.message });
  }
});

}

function register_get_id(router) {
// GET /api/sales/:id - Lấy chi tiết hóa đơn
router.get('/:id', (req, res) => {
  const sale = db.prepare(`SELECT s.*, COALESCE(c.name, 'Khách lẻ') as customer_name, c.debt_code as customer_debt_code FROM sales s LEFT JOIN customers c ON s.customer_id = c.id WHERE s.id = ?`).get(req.params.id);
  if (!sale) return res.status(404).json({ error: 'Not found' });
  const items = db.prepare(`
    SELECT si.*, p.name, p.slug as product_slug, p.type
    FROM sale_items si
    JOIN products p ON p.id = si.product_id AND p.archived = 0
    WHERE si.sale_id = ?
  `).all(req.params.id);
  res.json({ ...sale, items });
});

}

function register_get_archived_list(router) {
// GET /api/sales/archived - Get archived sales
router.get('/archived/list', (req, res) => {
  try {
    const sales = db.prepare(`
      SELECT s.*, COALESCE(c.name, 'Khách lẻ') as customer_name
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      WHERE s.archived = 1
      ORDER BY datetime(s.date) DESC
    `).all();
    res.json(sales);
  } catch (err) {
    logger.error('Error fetching archived sales', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy danh sách hóa đơn đã xóa' });
  }
});

}

module.exports = {
  register_get_,
  register_get_walkin_kegs,
  register_get_walkin_kegs_summary,
  register_get_export,
  register_get_id,
  register_get_archived_list
};
