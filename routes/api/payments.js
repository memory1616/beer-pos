const express = require('express');
const router = express.Router();
const db = require('../../database');
const logger = require('../../src/utils/logger');
const AuditService = require('../../src/services/AuditService');
const DebtLedgerService = require('../../src/services/debt/DebtLedgerService');
const DebtPaymentService = require('../../src/services/debt/DebtPaymentService');
const { SOURCES } = require('../../src/services/debt/constants');

// Helper: log keg balance adjustment to keg_transactions_log
function logKegBalanceChange(customerId, change, note, req) {
  const state = AuditService.kegState({ raw: true });

  AuditService.logKeg({
    type: 'adjust',
    quantity: change,
    exchanged: 0,
    purchased: 0,
    customerId,
    inventoryAfter: state.inventory,
    emptyAfter: state.emptyCollected,
    holdingAfter: state.customerHolding,
    note: note || 'Điều chỉnh số bình',
    req,
  });
}

// ========== HELPER: Update customer keg_balance & sync keg_stats.customer_holding ==========
// Wrapped in explicit transaction to prevent race conditions when concurrent requests
// modify the same customer's keg balance
function updateCustomerKegBalance(customerId, deliverKegs = 0, returnKegs = 0) {
  const custId = parseInt(customerId);
  if (!custId) return false;

  const updateBalance = db.transaction(() => {
    const oldCustomer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(custId);
    if (!oldCustomer) return null;

    const oldBalance = oldCustomer.keg_balance || 0;
    const newBalance = Math.max(0, oldBalance + deliverKegs - returnKegs);

    // Update customer
    db.prepare('UPDATE customers SET keg_balance = ? WHERE id = ?').run(newBalance, custId);

    // Sync keg_stats.customer_holding = sum of all customer keg_balance
    const totalHolding = db.prepare('SELECT COALESCE(SUM(keg_balance), 0) as total FROM customers').get();
    db.prepare('UPDATE keg_stats SET customer_holding = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(totalHolding.total);

    return { oldBalance, newBalance, change: newBalance - oldBalance };
  });

  return updateBalance();
}

// Validate ID parameter
function validateId(id) {
  const parsed = parseInt(id);
  if (isNaN(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

// Validate payment input
function validatePaymentInput(body) {
  const errors = [];

  if (!body) {
    errors.push('Dữ liệu yêu cầu trống');
    return { valid: false, errors };
  }

  const { customerId, amount } = body;

  const custId = validateId(customerId);
  if (!custId) {
    errors.push('ID khách hàng không hợp lệ');
  }

  const amountValue = parseFloat(amount);
  if (isNaN(amountValue) || amountValue <= 0) {
    errors.push('Số tiền phải lớn hơn 0');
  }

  return { valid: errors.length === 0, errors };
}

// GET /api/payments/debt - Lấy danh sách công nợ
router.get('/debt', (req, res) => {
  try {
// PERFORMANCE: Replaced 3 correlated subqueries with LEFT JOINs
    // Old: O(n*3) subqueries per customer
    // New: O(1) single query with indexed lookups
    const customers = db.prepare(`
      SELECT
        c.id,
        c.name,
        c.phone,
        c.debt,
        c.deposit,
        c.keg_balance,
        COALESCE(pay.total_paid, 0) as total_paid,
        pay.last_payment_date,
        COALESCE(s.last_order_date, s.max_date) as last_order_date
      FROM customers c
      LEFT JOIN (
        SELECT customer_id,
               SUM(amount) as total_paid,
               MAX(date) as last_payment_date
        FROM payments GROUP BY customer_id
      ) pay ON pay.customer_id = c.id
      LEFT JOIN (
        SELECT customer_id,
               MAX(date) as last_order_date
        FROM sales WHERE type = 'sale' GROUP BY customer_id
      ) s ON s.customer_id = c.id
      WHERE (c.debt > 0 OR c.deposit > 0) AND c.archived = 0
      ORDER BY c.debt DESC
    `).all();

    // Công nợ theo SỔ CÔNG NỢ (ledger) — nguồn sự thật duy nhất.
    // `customers.debt` chỉ là MIRROR → có thể lệch với ledger.
    const debtBalances = DebtLedgerService.computeBalances(customers.map((c) => c.id));
    for (const c of customers) {
      c.debt = debtBalances.get(c.id) || 0;
    }

    res.json(customers);
  } catch (err) {
    logger.error('Error fetching debt', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy danh sách công nợ' });
  }
});

// GET /api/payments/history - Lịch sử thanh toán
router.get('/history', (req, res) => {
  try {
    const customerId = req.query.customerId;
    const limit = parseInt(req.query.limit) || 20;

    if (customerId) {
      const custId = validateId(customerId);
      if (!custId) {
        return res.status(400).json({ error: 'ID khách hàng không hợp lệ' });
      }

      const payments = db.prepare(`
        SELECT * FROM payments
        WHERE customer_id = ?
        ORDER BY date DESC
        LIMIT ?
      `).all(custId, limit);

      return res.json(payments);
    }

    res.json([]);
  } catch (err) {
    logger.error('Error fetching payment history', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy lịch sử thanh toán' });
  }
});

// POST /api/payments - Thanh toán công nợ
router.post('/', (req, res) => {
  const validation = validatePaymentInput(req.body);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.errors.join(', ') });
  }

  try {
    const { customerId, amount, note, saleId } = req.body;
    const custId = validateId(customerId);
    const amountValue = parseFloat(amount);

    // Check if customer exists
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    if (!customer) {
      return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    }

    /**
     * SSOT (DECISION-01 BP-BIZ-01): mọi thay đổi số dư công nợ PHẢI đi qua
     * `DebtPaymentService.recordPayment()`.
     *
     * Handler cũ ghi `payments` + `UPDATE customers.debt` trực tiếp và KHÔNG
     * ghi `debt_transactions` → `debt_transactions` là SSOT nhưng bị bỏ qua,
     * nên `computeBalance()` trả về 0 trong khi `customers.debt` khác 0.
     * Hệ quả: mọi thay toán tay trên UI không sinh job thông báo Zalo, và
     * thanh toán vượt số dư nợ vẫn được chấp nhận.
     *
     * `recordPayment()` xử lý TẤT CẢ: kiểm tra quyền, chặn thanh toán vượt,
     * ghi bút toán append-only, đồng bộ mirror `customers.debt`, cập nhật
     * `order_debts`, ghi audit log và tạo job thông báo TRONG CÙNG transaction.
     */
    const result = DebtPaymentService.recordPayment({
      customerId: custId,
      amount: amountValue,
      user: req.user,
      note: note || undefined,
      saleId: saleId || undefined,
      source: SOURCES.MANUAL_UI,
    });

    if (!result.success) {
      const isPermission = result.code === 'NO_PERMISSION';
      return res.status(isPermission ? 403 : 400).json({
        error: result.error,
        code: result.code || undefined,
        balanceBefore: result.balanceBefore,
      });
    }

    res.json({
      success: true,
      newDebt: result.balanceAfter,
      transactionId: result.transactionId,
      balanceBefore: result.balanceBefore,
      balanceAfter: result.balanceAfter,
      message: `Đã thanh toán ${amountValue.toLocaleString('vi-VN')} đ`
    });
  } catch (err) {
    logger.error('Payment error', { error: err.message });
    res.status(500).json({ error: 'Thanh toán thất bại: ' + err.message });
  }
});

// POST /api/payments/customer/location - Cập nhật vị trí khách hàng
router.post('/customer/location', (req, res) => {
  const { id, lat, lng, address } = req.body;

  const custId = validateId(id);
  if (!custId) {
    return res.status(400).json({ error: 'ID khách hàng không hợp lệ' });
  }

  if (!lat || !lng) {
    return res.status(400).json({ error: 'Thiếu tọa độ' });
  }

  try {
    // Check if customer exists
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    if (!customer) {
      return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    }

    if (address) {
      db.prepare('UPDATE customers SET lat = ?, lng = ?, address = ? WHERE id = ?').run(lat, lng, address, custId);
    } else {
      db.prepare('UPDATE customers SET lat = ?, lng = ? WHERE id = ?').run(lat, lng, custId);
    }
    res.json({ success: true });
  } catch (err) {
    logger.error('Error updating location', { error: err.message });
    res.status(500).json({ error: 'Cập nhật vị trí thất bại' });
  }
});

// POST /api/payments/keg/update-balance - Cập nhật số bình
router.post('/keg/update-balance', (req, res) => {
  const { customerId, balance, note } = req.body;

  const custId = validateId(customerId);
  if (!custId) {
    return res.status(400).json({ error: 'ID khách hàng không hợp lệ' });
  }

  if (balance === undefined || balance === null || isNaN(parseInt(balance))) {
    return res.status(400).json({ error: 'Số bình không hợp lệ' });
  }

  try {
    // Wrap in transaction to prevent race conditions
    const updateBalance = db.transaction(() => {
      // Check if customer exists
      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
      if (!customer) return { error: 'not_found' };

      const oldBalance = customer.keg_balance || 0;
      const newBalance = parseInt(balance);
      const change = newBalance - oldBalance;

      // Update customer keg_balance
      db.prepare('UPDATE customers SET keg_balance = ? WHERE id = ?').run(newBalance, custId);

      // Update keg_stats.customer_holding (sum of all customer keg_balance)
      const totalHolding = db.prepare('SELECT COALESCE(SUM(keg_balance), 0) as total FROM customers').get();
      db.prepare('UPDATE keg_stats SET customer_holding = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(totalHolding.total);

      return { success: true, newBalance, change, oldBalance };
    });

    const result = updateBalance();
    if (result.error === 'not_found') {
      return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    }

    // Log the change to unified keg_transactions_log
    if (result.change !== 0) {
      logKegBalanceChange(custId, result.change, note || 'Điều chỉnh số bình', req);
    } else if (note) {
      logKegBalanceChange(custId, 0, note, req);
    }

    res.json({ success: true, newBalance: result.newBalance, change: result.change });
  } catch (err) {
    logger.error('Error updating keg balance', { error: err.message });
    res.status(500).json({ error: 'Cập nhật thất bại' });
  }
});

module.exports = router;
module.exports.updateCustomerKegBalance = updateCustomerKegBalance;
