const express = require('express');
const router = express.Router();
const db = require('../../database');
const logger = require('../../src/utils/logger');
const { syncKegInventory } = require('./products');
const socketServer = require('../../src/socket/socketServer');
const AuditService = require('../../src/services/AuditService');
const KegBalanceService = require('../../src/services/KegBalanceService');

// ========== KEG STATE: SINGLE SOURCE OF TRUTH ==========
// inventory  -> SUM(stock>0) keg (hiển thị ô Kho)
// total      -> SUM(stock) keg + empty + customer (đại số kho, có âm)
// empty      -> keg_stats.empty_collected
// customer   -> SUM(customers.keg_balance)

/**
 * Get REAL-time keg state from source tables
 * This is the ONLY source of truth for keg counts
 */
function getKegState() {
  const inventoryPositive = db.prepare(db.SQL_KEG_WAREHOUSE_POSITIVE_STOCK).get();
  const inventoryRaw = db.prepare(db.SQL_KEG_WAREHOUSE_RAW_STOCK).get();
  const customerResult = db.prepare(
    "SELECT COALESCE(SUM(keg_balance), 0) as total FROM customers"
  ).get();
  const stats = db.prepare('SELECT empty_collected, lost FROM keg_stats WHERE id = 1').get();
  const emptyCollected = stats?.empty_collected || 0;
  const lost = stats?.lost || 0;
  const customerHolding = customerResult.total;
  const inventory = inventoryPositive.total;
  return {
    inventory,
    emptyCollected,
    lost,
    customerHolding,
    total: inventoryRaw.total + emptyCollected + customerHolding
  };
}

/**
 * Sync keg_stats.empty_collected (only value we store)
 * Call this when user manually adjusts empty kegs
 *
 * ⚠️ CHO PHÉP ÂM: số vỏ rỗng âm = đang "tạm ứng" vỏ trước nhà máy
 *    (đã lấy vỏ đầy về nhưng chưa thu được vỏ rỗng từ khách).
 *    Xem KegBalanceService để hiểu đầy đủ nghiệp vụ.
 */
function updateEmptyCollected(newValue) {
  return KegBalanceService.setEmptyCollected(newValue);
}

/**
 * Get actual inventory from products (for validation)
 */
function getActualInventory() {
  const result = db.prepare(db.SQL_KEG_WAREHOUSE_RAW_STOCK).get();
  return result.total;
}

// ========== API ENDPOINTS ==========

// GET /api/kegs/state - Get real-time keg state
router.get('/state', (req, res) => {
  try {
    const state = getKegState();
    res.json(state);
  } catch (err) {
    logger.error('Get keg state error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

// POST /api/kegs/state - Update keg state
// Only allow updating emptyCollected (inventory comes from products, customer from customers)
router.post('/state', (req, res) => {
  const { emptyCollected, inventory, note } = req.body;

  try {
    let didAdjust = false;

    // Update empty_collected if provided
    if (emptyCollected !== undefined) {
      updateEmptyCollected(emptyCollected);
      didAdjust = true;
    }

    // If inventory is manually set, update products.stock
    if (inventory !== undefined && inventory >= 0) {
      const currentInventory = getActualInventory();
      const diff = inventory - currentInventory;

      if (diff !== 0) {
        const kegProduct = db.prepare(
          "SELECT id, stock FROM products WHERE type = 'keg' LIMIT 1"
        ).get();

        if (kegProduct) {
          const newStock = Math.max(0, kegProduct.stock + diff);
          db.prepare('UPDATE products SET stock = ? WHERE id = ?').run(newStock, kegProduct.id);
        }
      }
    }

    const newState = getKegState();

    // Log adjust transaction
    if (didAdjust) {
      logKegTransaction('adjust', newState.emptyCollected, newState, { note, req });
    }

    socketServer.emitKegUpdated(newState);

    res.json({
      success: true,
      message: 'Đã cập nhật trạng thái vỏ',
      state: newState
    });
  } catch (err) {
    logger.error('Update keg state error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

// GET /api/kegs/sync - Force sync all keg data
router.get('/sync', (req, res) => {
  try {
    const beforeState = getKegState();

    // Verify and fix keg_stats.empty_collected
    const stats = db.prepare('SELECT empty_collected, lost FROM keg_stats WHERE id = 1').get();
    if (!stats) {
      db.prepare('INSERT INTO keg_stats (id, inventory, empty_collected, customer_holding, lost) VALUES (1, 0, 0, 0, 0)').run();
    }

    const afterState = getKegState();

    res.json({
      success: true,
      message: 'Đã đồng bộ dữ liệu vỏ',
      before: beforeState,
      after: afterState,
      sources: {
        inventoryFrom: 'products.stock WHERE type=keg',
        emptyFrom: 'keg_stats.empty_collected',
        lostFrom: 'keg_stats.lost',
        customerFrom: 'SUM(customers.keg_balance)'
      }
    });
  } catch (err) {
    logger.error('Sync keg error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

/**
 * Log a keg transaction to the history log (keg_transactions_log)
 *
 * Dùng `AuditService.logKeg` (lõi ghi log thống nhất) → tự động có
 * `actor_username` + `ip_address` + ngày nghiệp vụ VN.
 */
function logKegTransaction(type, quantity, state, opts = {}) {
  return AuditService.logKeg({
    type,
    quantity,
    exchanged: opts.exchanged,
    purchased: opts.purchased,
    customerId: opts.customerId,
    customerName: opts.customerName,
    inventoryAfter: state.inventory,
    emptyAfter: state.emptyCollected,
    holdingAfter: state.customerHolding,
    note: opts.note,
    req: opts.req,
    actor: opts.actor,
  });
}

// 1. DELIVER KEGS - Giao bia cho khách
router.post('/deliver', (req, res) => {
  const { customerId, quantity, note } = req.body;
  
  if (!quantity || quantity < 1) {
    return res.status(400).json({ error: 'Số lượng phải lớn hơn 0' });
  }
  
  try {
    const state = getKegState();
    
    // Check if enough inventory
    if (state.inventory < quantity) {
      return res.status(400).json({
        error: `Không đủ vỏ trong kho. Hiện có: ${state.inventory} vỏ`
      });
    }
    
    // Get keg product
    const kegProduct = db.prepare(
      "SELECT id, stock FROM products WHERE type = 'keg' LIMIT 1"
    ).get();
    
    if (!kegProduct) {
      return res.status(400).json({ error: 'Không tìm thấy sản phẩm vỏ' });
    }
    
    const customer = customerId
      ? db.prepare('SELECT id, name, keg_balance FROM customers WHERE id = ?').get(customerId)
      : null;

    const deliver = db.transaction(() => {
      db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?')
        .run(quantity, kegProduct.id);

      if (customerId && customer) {
        const newBalance = (customer.keg_balance || 0) + quantity;
        db.prepare('UPDATE customers SET keg_balance = ? WHERE id = ?').run(newBalance, customerId);
        // (logKegTransaction already called below after transaction)
      }

      // Sync inventory vì products.stock vừa thay đổi
      syncKegInventory();
    });

    deliver();

    const newState = getKegState();
    logKegTransaction('deliver', quantity, newState, {
      customerId, customerName: customer?.name, note, req
    });

    socketServer.emitKegUpdated(newState);

    res.json({
      success: true,
      message: `Đã giao ${quantity} vỏ cho khách`,
      state: newState
    });
  } catch (err) {
    logger.error('Deliver keg error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

// 2. COLLECT EMPTY KEGS - Thu vỏ rỗng từ khách
router.post('/collect', (req, res) => {
  const { customerId, quantity, note } = req.body;
  
  if (!quantity || quantity < 1) {
    return res.status(400).json({ error: 'Số lượng phải lớn hơn 0' });
  }
  
  try {
    const state = getKegState();
    
    // Check if customer has enough kegs
    if (customerId) {
      const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
      if ((customer?.keg_balance || 0) < quantity) {
        return res.status(400).json({
          error: `Khách không có đủ vỏ. Khách có: ${customer?.keg_balance || 0} vỏ`
        });
      }
    }
    
    const customer = customerId
      ? db.prepare('SELECT id, name, keg_balance FROM customers WHERE id = ?').get(customerId)
      : null;

    const collect = db.transaction(() => {
      if (customerId && customer) {
        const newBalance = Math.max(0, (customer.keg_balance || 0) - quantity);
        db.prepare('UPDATE customers SET keg_balance = ? WHERE id = ?').run(newBalance, customerId);
        // (logKegTransaction already called below after transaction)
      }

      updateEmptyCollected(state.emptyCollected + quantity);
    });

    collect();

    const newState = getKegState();
    logKegTransaction('collect', quantity, newState, {
      customerId, customerName: customer?.name, note, req
    });

    socketServer.emitKegUpdated(newState);

    res.json({
      success: true,
      message: `Đã thu ${quantity} vỏ rỗng`,
      state: newState
    });
  } catch (err) {
    logger.error('Collect keg error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

// 3. IMPORT KEGS - Nhập vỏ từ nhà máy
router.post('/import', (req, res) => {
  const { exchanged = 0, purchased = 0, note } = req.body;
  
  const totalImported = exchanged + purchased;
  
  if (totalImported < 1) {
    return res.status(400).json({ error: 'Phải nhập ít nhất 1 vỏ' });
  }
  
  try {
    const state = getKegState();
    
    // Số vỏ rỗng DÙNG ĐỂ ĐỔI:
    //   • `exchanged` = số vỏ rỗng đưa đi đổi lấy vỏ đầy → làm số rỗng GIẢM.
    //     Nếu trong kho không đủ vỏ rỗng → số rỗng xuống ÂM (tạm ứng trước nhà máy).
    //   • `purchased` = vỏ MUA MỚI (đã trả tiền) → không ảnh hưởng số vỏ rỗng.
    // Xem src/services/KegBalanceService.js.
    const usedFromEmpty = Math.min(Math.max(0, state.emptyCollected), exchanged);
    const newEmptyCollected = KegBalanceService.peekEmptyCollected(-exchanged);
    
    // Get keg product
    const kegProduct = db.prepare(
      "SELECT id, stock FROM products WHERE type = 'keg' LIMIT 1"
    ).get();
    
    if (!kegProduct) {
      return res.status(400).json({ error: 'Không tìm thấy sản phẩm vỏ' });
    }
    
    const importKegs = db.transaction(() => {
      updateEmptyCollected(newEmptyCollected);
      db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?')
        .run(totalImported, kegProduct.id);
      syncKegInventory();
    });

    importKegs();

    const newState = getKegState();
    logKegTransaction('import', totalImported, newState, {
      exchanged: usedFromEmpty, purchased, note
    });

    socketServer.emitKegUpdated(newState);
    socketServer.emitInventoryUpdated();

    res.json({
      success: true,
      message: `Đã nhập ${totalImported} vỏ (đổi: ${usedFromEmpty}, mua mới: ${purchased})`,
      state: newState
    });
  } catch (err) {
    logger.error('Import keg error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

// 3.5. KEG RETURN - Thu vỏ từ khách (CHỈ cập nhật keg, KHÔNG đụng đến sale)
// Đảm bảo: customer, total, items của sale luôn được bảo toàn
router.post('/return', (req, res) => {
  const { sale_id, returned_kegs } = req.body;

  if (!sale_id || returned_kegs === undefined) {
    return res.status(400).json({ error: 'Thiếu thông tin cần thiết' });
  }

  const returnedQty = parseInt(returned_kegs);
  if (isNaN(returnedQty) || returnedQty < 0) {
    return res.status(400).json({ error: 'Số vỏ trả không hợp lệ' });
  }

  try {
    // Lấy thông tin sale (chỉ đọc, KHÔNG cập nhật)
    const sale = db.prepare('SELECT customer_id, deliver_kegs, return_kegs FROM sales WHERE id = ?').get(sale_id);
    if (!sale) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });

    // ── KHOÁ THEO NGÀY GIAO (2026-11-27) ────────────────────────────────
    // Đơn đã giao/đã thu vỏ qua nhiều ngày → KHÔNG được sửa số liệu vỏ.
    const DeliveryService = require('../../src/services/DeliveryService');
    const linked = db
      .prepare('SELECT * FROM delivery_records WHERE sale_id = ? ORDER BY id DESC LIMIT 1')
      .get(sale_id);
    if (linked) {
      const force = req.body && req.body.force === true;
      const editCheck = DeliveryService.canEditConfirmed(linked, req.user, { force });
      if (!editCheck.allowed) {
        return res.status(403).json({
          error: editCheck.error,
          code: editCheck.code,
          deliveryDate: editCheck.deliveryDate,
          daysPassed: editCheck.daysPassed,
        });
      }
    }

    const customerId = sale.customer_id;
    if (!customerId) {
      return res.status(400).json({ error: 'Đơn này không có khách hàng' });
    }

    const prevReturnKegs = sale.return_kegs || 0;
    const deltaReturn = returnedQty - prevReturnKegs;

    // Validation: cannot return more than customer holds
    const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    if (!customer) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });

    const currentKegBalance = customer.keg_balance || 0;
    // maxAllowed = what customer currently holds + any new deliver delta
    // Since this endpoint only handles returns, deltaDeliver = 0
    const maxAllowedReturn = currentKegBalance;
    if (returnedQty > maxAllowedReturn) {
      return res.status(400).json({
        error: `Không thể thu ${returnedQty} vỏ. Khách chỉ giữ tối đa ${maxAllowedReturn} vỏ.`
      });
    }

    const newKegBalance = currentKegBalance - deltaReturn;
    const newlyCollected = Math.max(0, deltaReturn);
    const newlyReturnedToCustomer = Math.max(0, -deltaReturn);

    const processReturn = db.transaction(() => {
      // 1. Cập nhật số vỏ đã thu trong sale (chỉ cập nhật return_kegs, KHÔNG đụng đến total/customer/items)
      db.prepare('UPDATE sales SET return_kegs = ?, keg_balance_after = ? WHERE id = ?')
        .run(returnedQty, newKegBalance, sale_id);

      // 2. Cập nhật balance khách (deltaReturn > 0 → thu thêm; deltaReturn < 0 → trả lại)
      if (deltaReturn !== 0) {
        const { updateCustomerKegBalance } = require('./payments');
        updateCustomerKegBalance(customerId, 0, deltaReturn);
      }

      // 3. Cập nhật empty_collected (thu thêm → +; trả lại → -)
      //    ⚠️ CHO PHÉP ÂM: thu vỏ rỗng từ khách bù được vào số âm.
      if (newlyCollected > 0 || newlyReturnedToCustomer > 0) {
        const newEmpty = KegBalanceService.peekEmptyCollected(
          newlyCollected - newlyReturnedToCustomer
        );
        db.prepare('UPDATE keg_stats SET empty_collected = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1')
          .run(newEmpty);
      }

      // 4. Ghi log thu vỏ (chỉ khi thu thêm)
      if (newlyCollected > 0) {
        const updatedStats = db.prepare('SELECT inventory, empty_collected, customer_holding FROM keg_stats WHERE id = 1').get();
        const customer2 = db.prepare('SELECT name FROM customers WHERE id = ?').get(customerId);
        AuditService.logKeg({
          type: 'collect',
          quantity: newlyCollected,
          customerId,
          customerName: customer2?.name || '',
          inventoryAfter: updatedStats?.inventory || 0,
          emptyAfter: updatedStats?.empty_collected || 0,
          holdingAfter: updatedStats?.customer_holding || 0,
          note: `Thu vỏ qua đơn #${sale_id}`,
          req,
        });
      }
    });

    processReturn();

    /**
     * FIX (DECISION-01 BP-BIZ-04): `newState` CHUA BAO GIO duoc khai bao trong
     * handler nay → `ReferenceError` SAU khi `processReturn()` da commit →
     * HTTP 500 DU DB DA CAP NHAT.
     *
     * Cac handler sibling (`/deliver`, `/collect`, `/import`, `/sell-empty`)
     * deu lay `const newState = getKegState();` ngay sau `processX()`.
     */
    const newState = getKegState();

    socketServer.emitKegUpdated(newState);
    socketServer.emitCustomerUpdated({ id: customerId });

    res.json({
      success: true,
      message: 'Đã cập nhật vỏ trả',
      returned_kegs: returnedQty,
      new_balance: newKegBalance
    });
  } catch (err) {
    logger.error('Keg return error', { error: err.message });
    res.status(500).json({ error: 'Cập nhật thất bại: ' + err.message });
  }
});

// 4. SELL EMPTY KEGS - Bán vỏ rỗng (bán đi, ra khỏi hệ thống)
router.post('/sell-empty', (req, res) => {
  const { quantity, note } = req.body;

  if (!quantity || quantity < 1) {
    return res.status(400).json({ error: 'Số lượng phải lớn hơn 0' });
  }

  try {
    const state = getKegState();

    // ⚠️ KHÔNG chặn khi số vỏ rỗng đang âm (theo yêu cầu nghiệp vụ):
    //    bán vỏ rỗng khi đang âm sẽ làm số âm sâu hơn — hợp lý vì
    //    "đã bán vỏ rỗng" nghĩa là mất vỏ khỏi hệ thống.
    const sellEmpty = db.transaction(() => {
      updateEmptyCollected(state.emptyCollected - quantity);
      // Sync inventory để dashboard hiển thị đúng (inventory luôn = products.stock)
      syncKegInventory();
    });

    sellEmpty();

    const newState = getKegState();
    logKegTransaction('sell_empty', quantity, newState, { note });

    socketServer.emitKegUpdated(newState);

    res.json({
      success: true,
      message: `Đã bán ${quantity} vỏ rỗng`,
      state: newState
    });
  } catch (err) {
    logger.error('Sell empty keg error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

// ========== LEGACY SUPPORT ==========

// POST /api/kegs - Legacy endpoint
router.post('/', (req, res) => {
  const { customerId, quantity, note } = req.body;
  if (!customerId || !quantity || quantity < 1) {
    return res.status(400).json({ error: 'Invalid data' });
  }
  // Redirect to collect
  req.body.note = note || 'Thu vỏ';
  return router.stack.find(r => r.path === '/collect' && r.methods?.post)?.handle(req, res);
});

// GET /api/kegs/stats - Legacy endpoint
router.get('/stats', (req, res) => {
  const state = getKegState();
  res.json(state);
});

// GET /api/kegs/history - Transaction history from log table
router.get('/history', (req, res) => {
  const { type, customer_id, from, to } = req.query;
  // Ép số nguyên — req.query trả string; giá trị rỗng/undefined gây lỗi SQL.
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 50));
  const offset = (page - 1) * limit;

  try {
    const where = [];
    const params = [];

    if (type) { where.push('type = ?'); params.push(type); }
    if (customer_id) { where.push('customer_id = ?'); params.push(parseInt(customer_id)); }
    if (from) { where.push('date >= ?'); params.push(from); }
    if (to) { where.push('date <= ?'); params.push(to); }

    const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const history = db.prepare(`
      SELECT * FROM keg_transactions_log
      ${whereClause}
      ORDER BY date DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const countRow = db.prepare(`
      SELECT COUNT(*) as total FROM keg_transactions_log ${whereClause}
    `).get(...params);

    res.json({
      data: history,
      total: countRow.total,
      page,
      limit,
      pages: Math.ceil(countRow.total / limit)
    });
  } catch (err) {
    logger.error('Get keg history error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

// GET /api/kegs/history-summary - Daily/weekly/monthly summary
router.get('/history-summary', (req, res) => {
  const { period = 'week' } = req.query; // day | week | month

  try {
    let dateGroup;
    if (period === 'day') {
      dateGroup = "strftime('%Y-%m-%d', date)";
    } else if (period === 'month') {
      dateGroup = "strftime('%Y-%m', date)";
    } else {
      dateGroup = "strftime('%Y-W%W', date)";
    }

    const summary = db.prepare(`
      SELECT
        ${dateGroup} as period,
        type,
        SUM(quantity) as total_quantity,
        COUNT(*) as tx_count,
        SUM(CASE WHEN type = 'deliver' THEN quantity ELSE 0 END) as delivered,
        SUM(CASE WHEN type = 'collect' THEN quantity ELSE 0 END) as collected,
        SUM(CASE WHEN type = 'import' THEN quantity ELSE 0 END) as imported,
        SUM(CASE WHEN type = 'adjust' THEN quantity ELSE 0 END) as adjusted
      FROM keg_transactions_log
      GROUP BY ${dateGroup}, type
      ORDER BY period DESC
      LIMIT 30
    `).all();

    res.json({ data: summary, period });
  } catch (err) {
    logger.error('Get keg summary error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

module.exports = router;
