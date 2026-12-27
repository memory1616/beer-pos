/**
 * Sổ Công nợ Gia Huy — API (module quản lý công nợ)
 * ─────────────────────────────────────────────────────────────────────────────
 * Mount tại `/api/debt-ledger`.
 *
 * Phân quyền (theo yêu cầu):
 *  ADMIN  : toàn quyền (xem/ghi/điều chỉnh/đảo/quản lý nhóm/phân quyền/lịch sử)
 *  STAFF  : chỉ ghi nhận thanh toán & ghi nợ tay cho khách hàng được phân công;
 *           xem sổ công nợ của các khách được phân công.
 *           KHÔNG điều chỉnh / KHÔNG đảo / KHÔNG quản lý nhóm.
 *  CUSTOMER: không có quyền ghi giao dịch.
 *
 * Endpoint:
 *  GET  /api/debt-ledger/overview           — Tổng quan
 *  GET  /api/debt-ledger/customers          — Danh sách khách + số dư
 *  GET  /api/debt-ledger/customers/:id      — Chi tiết công nợ 1 khách
 *  GET  /api/debt-ledger/customers/:id/transactions — Lịch sử giao dịch
 *  POST /api/debt-ledger/payment            — Nhập thanh toán thủ công
 *  POST /api/debt-ledger/manual-debt        — Ghi nợ tay (lệnh `-`)
 *  POST /api/debt-ledger/adjust             — Điều chỉnh công nợ (ADMIN)
 *  POST /api/debt-ledger/reverse            — Đảo giao dịch (ADMIN)
 *  GET  /api/debt-ledger/groups             — Danh sách nhóm Zalo
 *  POST /api/debt-ledger/groups             — Liên kết nhóm ↔ khách (ADMIN)
 *  DELETE /api/debt-ledger/groups/:id       — Gỡ liên kết (ADMIN)
 *  GET  /api/debt-ledger/permissions        — Danh sách phân quyền
 *  POST /api/debt-ledger/permissions        — Phân quyền (ADMIN)
 *  DELETE /api/debt-ledger/permissions      — Thu hồi quyền (ADMIN)
 *  GET  /api/debt-ledger/bridge             — Trạng thái Zalo Bridge
 *  POST /api/debt-ledger/quick-entry        — Quick Entry `+`/`-` (thay thế Zalo)
 *  GET  /api/debt-ledger/audit              — Nhật ký (ADMIN)
 */

const express = require('express');
const router = express.Router();

const db = require('../../database');
const logger = require('../../src/utils/logger');
const DebtLedgerService = require('../../src/services/debt/DebtLedgerService');
const DebtPermissionService = require('../../src/services/debt/DebtPermissionService');
const DebtPaymentService = require('../../src/services/debt/DebtPaymentService');
const DebtManualService = require('../../src/services/debt/DebtManualService');
const DebtCommandService = require('../../src/services/debt/DebtCommandService');
const DebtZaloBridge = require('../../src/services/debt/DebtZaloBridge');
const DebtAuditService = require('../../src/services/debt/DebtAuditService');
const DebtReconciliationService = require('../../src/services/debt/DebtReconciliationService');
const DebtNotifyService = require('../../src/services/debt/DebtNotifyService');
const Phase2KWiring = require('../../src/services/debt/Phase2KEventWiring');
const OmiCallService = require('../../src/services/OmiCallService');
const NotificationJobService = require('../../src/services/notify/NotificationJobService');
const NotificationSettings = require('../../src/services/notify/NotificationSettings');
const CustomerGroupService = require('../../src/services/notify/CustomerGroupService');
const ProviderFactory = require('../../src/services/notify/provider');
const ProviderNotifyService = require('../../src/services/notify/ProviderNotifyService');
const GatewayClient = require('../../src/services/notify/GatewayClient');
const BeerZaloHubClient = require('../../src/services/notify/provider/BeerZaloHubClient');
const MappingClient = require('../../src/services/notify/provider/BeerZaloHubMappingClient');
const KegLossNotifyService = require('../../src/services/keg/KegLossNotifyService');
const { PLATFORMS, GROUP_STATUS, SOURCES } = require('../../src/services/debt/constants');

// ── Helpers ─────────────────────────────────────────────────────────────────
function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized', loginRequired: true });
  }
  next();
}

function requireAdmin(req, res, next) {
  const u = DebtPermissionService.normalizeUser(req.user);
  if (!u.isAdmin) {
    return res.status(403).json({
      error: 'Chỉ quản trị viên mới được thực hiện thao tác này',
      code: 'ADMIN_ONLY',
    });
  }
  next();
}

/** Nhân viên (STAFF) hoặc ADMIN. */
function requireStaff(req, res, next) {
  const u = DebtPermissionService.normalizeUser(req.user);
  if (!u.isAdmin && !u.isStaff) {
    return res.status(403).json({
      error: 'Chỉ nhân viên được phân quyền hoặc quản trị viên mới được truy cập',
      code: 'STAFF_ONLY',
    });
  }
  next();
}

/** Xem khách cụ thể: ADMIN xem tất cả, STAFF xem khách được phân công. */
function canAccessCustomer(req, customerId) {
  const u = DebtPermissionService.normalizeUser(req.user);
  if (u.isAdmin) return true;
  if (u.isStaff) return DebtPermissionService.isAssignedToCustomer(u.username, customerId);
  return false;
}

/** Danh sách customerId mà người dùng hiện tại được phép xem (null = tất cả). */
function visibleCustomerIds(req) {
  const u = DebtPermissionService.normalizeUser(req.user);
  if (u.isAdmin) return null; // không giới hạn
  if (u.isStaff) {
    return DebtPermissionService.listAssignedCustomers(u.username).map((c) => c.id);
  }
  return [];
}

// ═══════════════════════════════════════════════════════════════════════════
// A. TỔNG QUAN
// ═══════════════════════════════════════════════════════════════════════════
router.get('/overview', requireAuth, (req, res) => {
  try {
    const u = DebtPermissionService.normalizeUser(req.user);
    const allowedIds = visibleCustomerIds(req);

    const scoped = (sql, params = []) => {
      if (allowedIds === null) return db.prepare(sql).all(...params);
      if (!allowedIds.length) return [];
      const placeholders = allowedIds.map(() => '?').join(',');
      return db.prepare(`${sql} AND dt.customer_id IN (${placeholders})`).all(...params, ...allowedIds);
    };

    // Ngày NGHIỆP VỤ của hôm nay (cutoff 19:00 → sau 19:00 thuộc ngày mai).
    // KPI "hôm nay" dùng ngày này, KHÔNG dùng ngày lịch thực.
    const today = db.getBusinessDateStr();

    // Nợ phát sinh trong ngày (NET)
    //   + ORDER_DEBT / MANUAL_DEBT / ADJUSTMENT (INCREASE)
    //   − ORDER_DEBT / MANUAL_DEBT / ADJUSTMENT (DECREASE)
    //   − REVERSAL (DECREASE)  = đảo 1 bút toàn TĂNG nợ  → huỷ đơn / huỷ nợ tay
    //   (REVERSAL INCREASE = đảo 1 bút toán thanh toán → KHÔNG phát sinh nợ)
    //
    // ⚠️ Phải phân biệt REVERSAL theo `direction`, KHÔNG gộp chung với
    //    nhóm tăng nợ — nếu không, "huỷ đơn" sẽ bị tính nhầm là nợ mới.
    const todayDebt = scoped(
      `SELECT COALESCE(SUM(
                CASE
                  WHEN dt.transaction_type = 'REVERSAL' AND dt.direction = 'DECREASE' THEN -dt.amount
                  WHEN dt.transaction_type = 'REVERSAL' THEN 0
                  WHEN dt.direction = 'INCREASE' THEN dt.amount
                  ELSE -dt.amount
                END), 0) AS total
         FROM debt_transactions dt
        WHERE dt.transaction_type IN ('ORDER_DEBT','MANUAL_DEBT','ADJUSTMENT','REVERSAL')
          AND COALESCE(dt.business_date, date(dt.created_at, '+7 hours')) = date(?)`,
      [today]
    )[0];

    // Tiền khách trả trong ngày (NET)
    //   + PAYMENT (DECREASE)              = khách thực sự trả tiền
    //   − REVERSAL (INCREASE)             = đảo 1 bút toán thanh toán (trả lại tiền khách)
    //
    // ⚠️ KHÔNG được cộng REVERSAL (DECREASE): đó là đảo bút toán TĂNG nợ
    //    (huỷ đơn hàng), KHÔNG phải tiền khách trả. Nếu cộng nhầm thì xoá
    //    đơn sẽ làm KPI "Tiền thu hôm nay" tăng lên (sai hoàn toàn).
    const todayPayment = scoped(
      `SELECT COALESCE(SUM(
                CASE
                  WHEN dt.transaction_type = 'PAYMENT' AND dt.direction = 'DECREASE' THEN dt.amount
                  WHEN dt.transaction_type = 'REVERSAL' AND dt.direction = 'INCREASE' THEN -dt.amount
                  ELSE 0
                END), 0) AS total
         FROM debt_transactions dt
        WHERE dt.transaction_type IN ('PAYMENT','REVERSAL')
          AND COALESCE(dt.business_date, date(dt.created_at, '+7 hours')) = date(?)`,
      [today]
    )[0];

    // Số khách còn nợ + danh sách khách nợ.
    // ⚠️ KHÔNG cắt bớt ở đây: trước đây chỉ lấy 10 khách đầu nên bảng
    //    "Khách nợ cao nhất" thiếu khách dù KPI "Số khách còn nợ" đếm đủ.
    //    Không giới hạn vì mỗi khách có nợ đều phải hiển thị được.
    const debtCustomers = scoped(
      `SELECT dt.customer_id,
              c.name,
              c.phone,
              COALESCE(SUM(CASE WHEN dt.direction='INCREASE' THEN dt.amount ELSE -dt.amount END),0) AS balance
         FROM debt_transactions dt
         JOIN customers c ON c.id = dt.customer_id
        GROUP BY dt.customer_id, c.name, c.phone
       HAVING balance > 0
        ORDER BY balance DESC`
    );

    const topDebtors = debtCustomers.map((row) => ({
      customerId: row.customer_id,
      name: row.name || '(không rõ)',
      phone: row.phone || '',
      balance: DebtLedgerService.roundMoney(row.balance),
    }));

    const totalBalance = debtCustomers.reduce(
      (s, r) => s + r.balance,
      0
    );
    const txCount = db.prepare('SELECT COUNT(*) AS c FROM debt_transactions').get()?.c || 0;
    const customersWithLedger = db
      .prepare('SELECT COUNT(DISTINCT customer_id) AS c FROM debt_transactions')
      .get()?.c || 0;

    res.json({
      success: true,
      data: {
        totalDebt: DebtLedgerService.roundMoney(totalBalance),
        todayDebtAdded: DebtLedgerService.roundMoney(todayDebt?.total || 0),
        todayPayment: DebtLedgerService.roundMoney(todayPayment?.total || 0),
        debtCustomerCount: debtCustomers.length,
        topDebtors,
        transactionCount: txCount,
        customersWithLedger,
        scope: allowedIds === null ? 'ALL' : 'ASSIGNED',
        role: u.role,
      },
    });
  } catch (e) {
    logger.error('[DEBT_LEDGER] overview error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// B. DANH SÁCH KHÁCH HÀNG
// ═══════════════════════════════════════════════════════════════════════════
router.get('/customers', requireAuth, (req, res) => {
  try {
    const allowedIds = visibleCustomerIds(req);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 200));
    const offset = Math.max(0, parseInt(req.query.offset) || 0);

    let rows;
    if (allowedIds === null) {
      rows = DebtLedgerService.listAccounts({ limit, offset });
    } else if (!allowedIds.length) {
      rows = [];
    } else {
      const placeholders = allowedIds.map(() => '?').join(',');
      rows = db
        .prepare(
          `SELECT c.id, c.name, c.phone,
                  c.debt AS mirror_debt,
                  COALESCE(SUM(CASE WHEN dt.direction = 'INCREASE'
                                   THEN dt.amount ELSE -dt.amount END), 0) AS ledger_balance,
                  COUNT(dt.id) AS tx_count
             FROM customers c
             LEFT JOIN debt_transactions dt ON dt.customer_id = c.id
            WHERE c.archived = 0 AND c.id IN (${placeholders})
            GROUP BY c.id
            ORDER BY ledger_balance DESC, c.name ASC
            LIMIT ? OFFSET ?`
        )
        .all(...allowedIds, limit, offset)
        .map((r) => ({
          id: r.id,
          name: r.name,
          phone: r.phone,
          balance: DebtLedgerService.roundMoney(r.ledger_balance),
          mirrorDebt: DebtLedgerService.roundMoney(r.mirror_debt || 0),
          transactionCount: r.tx_count,
          hasLedger: r.tx_count > 0,
        }));
    }

    // Nhóm Zalo liên kết + trạng thái tài khoản
    // CHỈ lấy nhóm đang active (nhóm đã gỡ không được gửi tin nữa)
    const groups = db.prepare("SELECT customer_id, platform, group_id, group_name, status FROM debt_customer_groups WHERE status = 'active'").all();
    const groupMap = new Map();
    for (const g of groups) {
      if (!groupMap.has(g.customer_id)) groupMap.set(g.customer_id, []);
      groupMap.get(g.customer_id).push(g);
    }

    const accounts = db.prepare('SELECT customer_id, status, opening_balance FROM debt_accounts').all();
    const accountMap = new Map(accounts.map((a) => [a.customer_id, a]));

    const data = rows.map((r) => {
      const bd = r.hasLedger ? DebtLedgerService.getBalanceBreakdown(r.id) : null;
      return {
        ...r,
        totalDebt: r.balance,
        paid: bd ? Math.abs(bd.payment) : 0,
        breakdown: bd,
        groups: groupMap.get(r.id) || [],
        accountStatus: accountMap.get(r.id)?.status || 'none',
      };
    });

    res.json({ success: true, data, count: data.length });
  } catch (e) {
    logger.error('[DEBT_LEDGER] customers error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// C. CHI TIẾT CÔNG NỢ 1 KHÁCH
// ═══════════════════════════════════════════════════════════════════════════
router.get('/customers/:id', requireAuth, (req, res) => {
  try {
    const customerId = parseInt(req.params.id, 10);
    if (!customerId || Number.isNaN(customerId)) {
      return res.status(400).json({ success: false, error: 'customerId không hợp lệ' });
    }
    if (!canAccessCustomer(req, customerId)) {
      return res.status(403).json({
        success: false,
        error: 'Bạn không có quyền xem công nợ của khách hàng này',
        code: 'NO_PERMISSION',
      });
    }

    const customer = db
      .prepare(
        'SELECT id, name, phone, address, debt, archived, debt_code FROM customers WHERE id = ?'
      )
      .get(customerId);
    if (!customer) {
      return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng' });
    }

    const breakdown = DebtLedgerService.getBalanceBreakdown(customerId);
    const transactions = DebtLedgerService.listTransactions(customerId, 200);
    // Số dư theo SỔ CÔNG NỢ (ledger) — nguồn sự thật duy nhất.
    // `customers.debt` chỉ là MIRROR → có thể lệch với ledger.
    customer.debt = breakdown.balance;
    const account = db
      .prepare('SELECT * FROM debt_accounts WHERE customer_id = ?')
      .get(customerId);
    const groups = db
      .prepare("SELECT * FROM debt_customer_groups WHERE customer_id = ? AND status = 'active'")
      .all(customerId);
    const orderDebts = db
      .prepare(
        `SELECT od.*, s.total AS sale_total, s.date AS sale_date
           FROM order_debts od
           LEFT JOIN sales s ON s.id = od.sale_id
          WHERE od.customer_id = ?
          ORDER BY od.created_at DESC`
      )
      .all(customerId);

    res.json({
      success: true,
      data: {
        customer,
        account: account || null,
        openingBalance: breakdown.openingBalance,
        breakdown,
        balance: breakdown.balance,
        transactions,
        groups,
        orderDebts,
      },
    });
  } catch (e) {
    logger.error('[DEBT_LEDGER] customer detail error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.get('/customers/:id/transactions', requireAuth, (req, res) => {
  try {
    const customerId = parseInt(req.params.id, 10);
    if (!canAccessCustomer(req, customerId)) {
      return res.status(403).json({ success: false, error: 'Không có quyền', code: 'NO_PERMISSION' });
    }
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100));
    const transactions = DebtLedgerService.listTransactions(customerId, limit);
    res.json({ success: true, data: transactions });
  } catch (e) {
    logger.error('[DEBT_LEDGER] transactions error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// D. NHẬP THANH TOÁN THỦ CÔNG
// ═══════════════════════════════════════════════════════════════════════════
router.post('/payment', requireAuth, requireStaff, (req, res) => {
  try {
    const { customerId, amount, note, saleId } = req.body || {};
    const result = DebtPaymentService.recordPayment({
      customerId,
      amount,
      user: req.user,
      note,
      saleId: saleId ? parseInt(saleId, 10) : null,
      idempotencyKey: req.headers['x-request-id'] || null,
    });

    if (!result.success) {
      const code = result.code === 'NO_PERMISSION' ? 403 : 400;
      return res.status(code).json({ success: false, error: result.error, code: result.code });
    }

    // Realtime
    const io = req.app.get('io');
    if (io) {
      io.to('admin').emit('debt:updated', {
        customerId: parseInt(customerId, 10),
        newDebt: result.balanceAfter,
        action: 'payment',
      });
    }

    res.json({
      success: true,
      data: {
        transactionId: result.transactionId,
        balanceBefore: result.balanceBefore,
        balanceAfter: result.balanceAfter,
        appliedAmount: result.appliedAmount,
      },
    });
  } catch (e) {
    logger.error('[DEBT_LEDGER] payment error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Ghi nợ tay (lệnh `-`) — không tạo đơn hàng, không đổi doanh thu
// ═══════════════════════════════════════════════════════════════════════════
router.post('/manual-debt', requireAuth, requireStaff, (req, res) => {
  try {
    const { customerId, amount, note } = req.body || {};
    const result = DebtManualService.recordManualDebt({
      customerId,
      amount,
      user: req.user,
      note,
      idempotencyKey: req.headers['x-request-id'] || null,
    });

    if (!result.success) {
      const code = result.code === 'NO_PERMISSION' ? 403 : 400;
      return res.status(code).json({ success: false, error: result.error, code: result.code });
    }

    const io = req.app.get('io');
    if (io) {
      io.to('admin').emit('debt:updated', {
        customerId: parseInt(customerId, 10),
        newDebt: result.balanceAfter,
        action: 'manual_debt',
      });
    }

    res.json({
      success: true,
      data: {
        transactionId: result.transactionId,
        balanceBefore: result.balanceBefore,
        balanceAfter: result.balanceAfter,
      },
    });
  } catch (e) {
    logger.error('[DEBT_LEDGER] manual-debt error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// ĐIỀU CHỈNH & ĐẢO (ADMIN)
// ═══════════════════════════════════════════════════════════════════════════
router.post('/adjust', requireAuth, requireAdmin, (req, res) => {
  try {
    const { customerId, amount, reason } = req.body || {};
    const result = DebtManualService.adjustDebt({
      customerId,
      amount,
      user: req.user,
      reason,
      idempotencyKey: req.headers['x-request-id'] || null,
    });
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error, code: result.code });
    }
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_LEDGER] adjust error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/reverse', requireAuth, requireAdmin, (req, res) => {
  try {
    const { transactionId, reason } = req.body || {};
    const result = DebtManualService.reverseTransaction({
      transactionId,
      user: req.user,
      reason,
    });
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error, code: result.code });
    }
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_LEDGER] reverse error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// NHÓM ZALO (mapping khách ↔ nhóm)
// ═══════════════════════════════════════════════════════════════════════════
router.get('/groups', requireAuth, (req, res) => {
  try {
    // ⚠️ Mặc định CHỈ trả nhóm đang liên kết (status='active').
    // Nhóm đã gỡ (status='inactive') vẫn còn trong DB để giữ dấu vết, nhưng
    // không được hiển thị trong danh sách → nếu trả cả, dòng đã "Gỡ" vẫn
    // hiện lại trên UI và user tưởng thao tác thất bại.
    // Dùng ?include_inactive=1 khi cần xem lịch sử (audit).
    const includeInactive = ['1', 'true', 'yes'].includes(
      String(req.query.include_inactive || '').toLowerCase()
    );

    const rows = db
      .prepare(
        `SELECT g.*, c.name AS customer_name
           FROM debt_customer_groups g
           LEFT JOIN customers c ON c.id = g.customer_id
          ${includeInactive ? '' : "WHERE g.status = 'active'"}
          ORDER BY c.name, g.group_name`
      )
      .all();
    res.json({ success: true, data: rows });
  } catch (e) {
    logger.error('[DEBT_LEDGER] groups error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/groups', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { customerId, groupId, groupName, platform } = req.body || {};
    const custId = parseInt(customerId, 10);
    const plat = platform || PLATFORMS.ZALO_PERSONAL;

    if (!custId || Number.isNaN(custId) || !groupId) {
      return res.status(400).json({ success: false, error: 'Thiếu customerId hoặc groupId' });
    }
    if (plat === PLATFORMS.ZALO_OA) {
      return res.status(400).json({
        success: false,
        error: 'Module này KHÔNG dùng Zalo OA. Chỉ hỗ trợ nhóm Zalo cá nhân.',
      });
    }

    const customer = db.prepare('SELECT id, name FROM customers WHERE id = ?').get(custId);
    if (!customer) {
      return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng' });
    }

    // ⚠️ RÀNG BUỘC 1 KHÁCH = 1 NHÓM (bảo toàn tương thích endpoint cũ):
    //    Nếu khách này đang có 1 nhóm KHÁC → từ chối, không tạo nhóm thứ 2.
    //    (Trường hợp hợp lệ: đổi group id của chính nhóm đang active.)
    const ownGroup = db
      .prepare(
        `SELECT id, group_id FROM debt_customer_groups
          WHERE customer_id = ? AND platform = ?`
      )
      .get(custId, plat);
    if (ownGroup && String(ownGroup.group_id) !== String(groupId)) {
      return res.status(400).json({
        success: false,
        error:
          'Khách hàng đang được liên kết với 1 nhóm Zalo khác. ' +
          'Quy tắc 1 khách = 1 nhóm: hãy gỡ liên kết cũ trước khi liên kết nhóm mới.',
        code: 'CUSTOMER_ALREADY_HAS_GROUP',
        data: { existingGroupId: ownGroup.group_id },
      });
    }

    const existing = db
      .prepare('SELECT id, customer_id FROM debt_customer_groups WHERE platform = ? AND group_id = ?')
      .get(plat, String(groupId));

    if (existing) {
      // Chuyển nhóm sang khách mới → khách cũ mất nhóm (vẫn đúng 1:1).
      db.prepare(
        `UPDATE debt_customer_groups
            SET customer_id = ?, group_name = ?, status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`
      ).run(custId, groupName || null, GROUP_STATUS.ACTIVE, existing.id);
      DebtAuditService.record({
        action: DebtAuditService.AUDIT_ACTIONS.GROUP_LINK,
        actorId: req.user?.username || null,
        beforeData: { customerId: existing.customer_id },
        afterData: { customerId: custId, groupId: String(groupId) },
      });
    } else {
      db.prepare(
        `INSERT INTO debt_customer_groups (customer_id, platform, group_id, group_name, status)
         VALUES (?, ?, ?, ?, ?)`
      ).run(custId, plat, String(groupId), groupName || null, GROUP_STATUS.ACTIVE);
      DebtAuditService.record({
        action: DebtAuditService.AUDIT_ACTIONS.GROUP_LINK,
        actorId: req.user?.username || null,
        afterData: { customerId: custId, groupId: String(groupId) },
      });
    }

    /**
     * Tự động gán agent hiện tại vào nhóm Zalo.
     *
     * ⚠️ CP11 — OmniCall ĐÃ BỊ GỠ.
     *
     *    Bước gán agent là khái niệm RIÊNG của OmniCall. Connector Zalo
     *    Personal (BeerZaloHub) không có khái niệm "agent" — nên khi kênh là
     *    `beer_zalo_hub`, bước này bị bỏ qua hoàn toàn. Không gọi OmniCall ở
     *    đây nữa: không còn phụ thuộc nào với nhà cung cấp đã gỡ.
     *
     *    Fail-open: lỗi ở đây KHÔNG được làm hỏng việc liên kết nhóm.
     */
    const providerName = ProviderFactory.getProviderName();
    const needsOmniCallAgent =
      ProviderFactory.DECOMMISSIONED_PROVIDERS.has(providerName);

    let agentAssigned = false;
    let agentAssignNote = '';
    if (needsOmniCallAgent) {
      try {
        const assign = await OmiCallService.assignAgentToGroup(String(groupId));
        agentAssigned = !!assign.assigned;
        agentAssignNote = assign.reason || '';
      } catch (e) {
        agentAssignNote = e.message;
        logger.warn('[DEBT_LEDGER] Không gán được agent vào nhóm Zalo', {
          groupId: String(groupId),
          error: e.message,
        });
      }
    } else {
      agentAssignNote = 'Kênh hiện tại là BeerZaloHub — bỏ qua bước gán agent của OmniCall.';
    }

    res.json({
      success: true,
      data: {
        agentAssigned,
        agentAssignNote: agentAssigned ? '' : agentAssignNote,
      },
    });
  } catch (e) {
    logger.error('[DEBT_LEDGER] link group error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.delete('/groups/:id', requireAuth, requireAdmin, (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT * FROM debt_customer_groups WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Không tìm thấy liên kết' });
    }
    // Không xoá vật lý — chuyển trạng thái inactive (giữ dấu vết)
    db.prepare(
      "UPDATE debt_customer_groups SET status = 'inactive', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(id);
    DebtAuditService.record({
      action: DebtAuditService.AUDIT_ACTIONS.GROUP_UNLINK,
      actorId: req.user?.username || null,
      beforeData: existing,
      afterData: { status: 'inactive' },
    });
    res.json({ success: true });
  } catch (e) {
    logger.error('[DEBT_LEDGER] unlink group error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// PHÂN QUYỀN NHÂN VIÊN
// ═══════════════════════════════════════════════════════════════════════════
router.get('/permissions', requireAuth, (req, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT p.*, c.name AS customer_name, c.phone
           FROM debt_staff_permissions p
           LEFT JOIN customers c ON c.id = p.customer_id
          ORDER BY p.staff_id, c.name`
      )
      .all();
    const staff = DebtPermissionService.listStaffUsers();
    res.json({ success: true, data: { permissions: rows, staff } });
  } catch (e) {
    logger.error('[DEBT_LEDGER] permissions error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/permissions', requireAuth, requireAdmin, (req, res) => {
  try {
    const { staffId, customerId, canRecordPayment, status } = req.body || {};
    const result = DebtPermissionService.setPermission(staffId, customerId, {
      canRecordPayment,
      status,
    });
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    DebtAuditService.record({
      action: DebtAuditService.AUDIT_ACTIONS.PERMISSION_CHANGE,
      actorId: req.user?.username || null,
      afterData: result,
    });
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_LEDGER] set permission error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.delete('/permissions', requireAuth, requireAdmin, (req, res) => {
  try {
    const { staffId, customerId } = req.body || {};
    const result = DebtPermissionService.revokePermission(staffId, customerId);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    DebtAuditService.record({
      action: DebtAuditService.AUDIT_ACTIONS.PERMISSION_CHANGE,
      actorId: req.user?.username || null,
      beforeData: { staffId, customerId },
      afterData: { removed: result.removed },
    });
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_LEDGER] revoke permission error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// TRẠNG THÁI BRIDGE + QUICK ENTRY
// ═══════════════════════════════════════════════════════════════════════════
router.get('/bridge', requireAuth, (req, res) => {
  try {
    const adapter = DebtZaloBridge.getAdapter();
    res.json({
      success: true,
      data: {
        ...adapter.getStatus(),
        settings: {
          commandUnit: DebtCommandService.getCommandUnit(),
          maxCommandAmount: DebtCommandService.getMaxCommandAmount(),
        },
      },
    });
  } catch (e) {
    logger.error('[DEBT_LEDGER] bridge status error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * Quick Entry — thay thế Zalo Personal Bridge.
 * Nhân viên nhập `+1000` / `-1000` (đơn vị nghìn đồng) hoặc nhập trực tiếp.
 */
router.post('/quick-entry', requireAuth, requireStaff, (req, res) => {
  try {
    const { content, customerId, senderId, messageId, groupId, paymentMethod } = req.body || {};

    // Nếu nhập số tiền trực tiếp → chuyển thành lệnh chuẩn hoá
    let text = String(content || '').trim();
    const amountRaw = req.body?.amount;
    if (!text && amountRaw) {
      const sign = req.body?.direction === 'increase' ? '-' : '+';
      const unit = DebtCommandService.getCommandUnit();
      const units = Math.round(Number(amountRaw) / unit);
      text = `${sign}${units}`;
    }

    const result = DebtCommandService.handleMessage({
      messageId: messageId || `manual:${Date.now()}:${Math.random().toString(36).slice(2)}`,
      groupId: groupId || `manual:${customerId || 'unknown'}`,
      senderId: senderId || req.user?.username,
      content: text,
      customerId: customerId ? parseInt(customerId, 10) : null,
      platform: PLATFORMS.MANUAL,
      senderRole: req.user?.role || null,
      source: SOURCES.MANUAL_UI,
      paymentMethod,
    });

    if (!result.success) {
      const code = result.code === 'NO_PERMISSION' ? 403 : 400;
      return res.status(code).json({
        success: false,
        error: result.error,
        code: result.code,
        reply: result.reply,
      });
    }

    const io = req.app.get('io');
    if (io) {
      io.to('admin').emit('debt:updated', {
        customerId: result.data.customerId,
        newDebt: result.data.balanceAfter,
        action: result.data.sign === '+' ? 'payment' : 'manual_debt',
      });
    }

    res.json({ success: true, data: result.data, reply: result.reply });
  } catch (e) {
    logger.error('[DEBT_LEDGER] quick-entry error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// E. ĐỐI SOÁT (ADMIN)
// ═══════════════════════════════════════════════════════════════════════════
router.get('/reconciliation', requireAuth, requireAdmin, (req, res) => {
  try {
    const result = DebtReconciliationService.run({ apply: false });
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_LEDGER] reconciliation error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/reconciliation', requireAuth, requireAdmin, (req, res) => {
  try {
    const result = DebtReconciliationService.run({
      apply: req.body?.apply !== false,
      actor: req.user?.username || 'admin',
    });
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_LEDGER] apply reconciliation error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.get('/reconciliation/customer/:id', requireAuth, requireAdmin, (req, res) => {
  try {
    const result = DebtReconciliationService.reconcileCustomer(req.params.id);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[DEBT_LEDGER] reconcile customer error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// NHẬT KÝ (ADMIN)
// ═══════════════════════════════════════════════════════════════════════════
router.get('/audit', requireAuth, requireAdmin, (req, res) => {
  try {
    const customerId = parseInt(req.query.customerId, 10);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100));
    if (customerId) {
      const rows = DebtAuditService.listByCustomer(customerId, limit);
      return res.json({ success: true, data: rows });
    }
    const rows = db
      .prepare(
        `SELECT * FROM debt_audit_logs ORDER BY id DESC LIMIT ?`
      )
      .all(limit);
    res.json({ success: true, data: rows });
  } catch (e) {
    logger.error('[DEBT_LEDGER] audit error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// THÔNG BÁO ZALO QUA OMICALL
//   GET  /api/debt-ledger/notify/settings  — Cấu hình (mask API key)
//   POST /api/debt-ledger/notify/settings  — Lưu cấu hình (ADMIN)
//   POST /api/debt-ledger/notify/test      — Kiểm tra kết nối (ADMIN)
//   POST /api/debt-ledger/notify/test-send — Gửi tin thử tới 1 group (ADMIN)
//   GET  /api/debt-ledger/notify/history   — Lịch sử gửi
// ═══════════════════════════════════════════════════════════════════════════
router.get('/notify/settings', requireAuth, (req, res) => {
  try {
    res.json({
      success: true,
      data: {
        /**
         * ⚠️ CP11 — cấu hình thông báo đọc từ `NotificationSettings` (bảng
         *    `settings`), KHÔNG phải từ `OmiCallService`. OmniCall đã bị gỡ
         *    nên không còn service nào để đọc cấu hình provider từ đó.
         */
        ...NotificationSettings.getPublicConfig(),
        summary: DebtNotifyService.getSummary(),
        provider: ProviderFactory.getProviderName(),
        gateway: GatewayClient.getPublicConfig(),
        /**
         * PHASE 2K — cấu hình BeerZaloHub.
         * `secretMasked` KHÔNG lộ secret dạng rõ.
         */
        beerzalohub: BeerZaloHubClient.getPublicConfig(),
        beerzalohubEventsEnabled: Phase2KWiring.isPhase2kEventsEnabled(),
        /** Cờ bật/tắt thông báo vỏ thất lạc qua Zalo (`KEG_LOST`). */
        kegLostNotifyEnabled: KegLossNotifyService.isEnabled(),
        /**
         * CHUỖI FALLBACK — KHÔNG CÒN TỒN TẠI (CP11).
         *
         * Hai trường này được giữ lại (luôn rỗng / luôn `false`) để client cũ
         * không gặp `undefined` khi đọc response — chúng chỉ là dữ liệu lịch
         * sử của một khái niệm đã bị gỡ.
         */
        fallbackChain: ProviderFactory.getConfiguredFallbackChain(),
        isFallback: ProviderFactory.isFallback(),
        providerOptions: Object.values(ProviderFactory.PROVIDERS),
      },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] settings error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/notify/settings', requireAuth, requireAdmin, (req, res) => {
  try {
    const body = req.body || {};
    // ⚠️ CP11 — `NotificationSettings.saveConfig` bỏ qua `apiKey` / `baseUrl`
    //    (thuộc OmniCall đã bị gỡ) và trả về `ignored` để admin biết cấu hình
    //    đó không còn tác dụng.
    const result = NotificationSettings.saveConfig({
      enabled: body.enabled,
      channel: body.channel,
      notifyManualDebt: body.notifyManualDebt,
      title: body.title,
    });
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    if (typeof body.kegLostNotifyEnabled === 'boolean') {
      KegLossNotifyService.setEnabled(body.kegLostNotifyEnabled);
    }
    res.json({
      success: true,
      data: {
        ...NotificationSettings.getPublicConfig(),
        kegLostNotifyEnabled: KegLossNotifyService.isEnabled(),
      },
      ignored: result.ignored,
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] save settings error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /notify/keg-lost — Bật/tắt riêng tính năng thông báo vỏ thất lạc (KEG_LOST).
 * Body: { enabled: boolean }
 */
router.post('/notify/keg-lost', requireAuth, requireAdmin, (req, res) => {
  try {
    const enabled = !!(req.body && req.body.enabled);
    const updated = KegLossNotifyService.setEnabled(enabled);
    logger.info('[DEBT_NOTIFY_API] Cập nhật cờ thông báo vỏ thất lạc', {
      enabled: updated,
      user: req.user && req.user.username,
    });
    res.json({
      success: true,
      data: { kegLostNotifyEnabled: updated },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] keg-lost toggle error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

function kegTemplateHttpStatus(result) {
  const code = result && result.code;
  if (code === 'MAPPING_NOT_CONFIGURED' || code === 'NOT_CONFIGURED') return 503;
  if (code === 'TEMPLATE_NOT_FOUND' || code === 'NOT_FOUND') return 404;
  if (code === 'VALIDATION_ERROR') return 400;
  return 502;
}

/**
 * GET /notify/keg-lost-template — Nội dung mẫu "CẢNH BÁO VỎ THIẾU".
 * Mẫu nằm ở BeerZaloHub (`KEG_LOST_NOTICE`). BeerPOS chỉ đọc để chủ quán sửa.
 */
router.get('/notify/keg-lost-template', requireAuth, async (req, res) => {
  try {
    const result = await MappingClient.getKegLostNotice();
    if (!result.ok) {
      return res.status(kegTemplateHttpStatus(result)).json({
        success: false,
        error: result.error || 'Không đọc được mẫu tin cảnh báo vỏ',
        code: result.code,
      });
    }
    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] keg template read error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * PUT /notify/keg-lost-template — Lưu nội dung mẫu "CẢNH BÁO VỎ THIẾU".
 * Body: { body: string }
 */
router.put('/notify/keg-lost-template', requireAuth, requireAdmin, async (req, res) => {
  try {
    const body = req.body && req.body.body;
    const result = await MappingClient.updateKegLostNotice(body);
    if (!result.ok) {
      return res.status(kegTemplateHttpStatus(result)).json({
        success: false,
        error: result.error || 'Không lưu được mẫu tin cảnh báo vỏ',
        code: result.code,
      });
    }
    logger.info('[DEBT_NOTIFY_API] Đã sửa mẫu cảnh báo vỏ thiếu', {
      user: req.user && req.user.username,
    });
    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] keg template write error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// BEERPOS ZALO GATEWAY (dịch vụ độc lập)
//   POST /api/debt-ledger/notify/gateway/settings  — Lưu cấu hình (ADMIN)
//   GET  /api/debt-ledger/notify/gateway/health    — Kiểm tra Gateway (STAFF)
//   POST /api/debt-ledger/notify/gateway/provider  — Đổi provider (ADMIN)
// ⚠️ Rollback: chỉ cần đổi `debt_notify_provider` về 'omicall'.
// ═══════════════════════════════════════════════════════════════════════════

/** POST /notify/gateway/settings — lưu URL / API key của Gateway. */
router.post('/notify/gateway/settings', requireAuth, requireAdmin, (req, res) => {
  try {
    const body = req.body || {};
    const result = GatewayClient.saveConfig({
      apiKey: body.apiKey,
      baseUrl: body.baseUrl,
      timeoutMs: body.timeoutMs,
    });
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, data: GatewayClient.getPublicConfig() });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] save gateway settings error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /notify/gateway/health — kiểm tra Gateway còn sống không. */
router.get('/notify/gateway/health', requireAuth, requireStaff, async (req, res) => {
  try {
    const result = await GatewayClient.health();
    res.json({
      success: true,
      data: {
        ...GatewayClient.getPublicConfig(),
        reachable: !!result.success,
        status: result.status,
        gateway: result.data || null,
        error: result.error || null,
      },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] gateway health error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /notify/gateway/provider — đổi kênh gửi.
 * Body: { provider: 'omicall' | 'gateway' | 'mock' | 'disabled' }
 *
 * ⚠️ CHỈ cho phép một phương thức gửi hoạt động cho cùng một sự kiện.
 * ⚠️ Đổi provider KHÔNG xoá dữ liệu — rollback chỉ là đổi ngược giá trị.
 */
router.post('/notify/gateway/provider', requireAuth, requireAdmin, (req, res) => {
  try {
    const requested = String((req.body || {}).provider || '').trim().toLowerCase();
    const allowed = Object.values(ProviderFactory.PROVIDERS);
    if (!allowed.includes(requested)) {
      return res.status(400).json({
        success: false,
        error: `Provider không hợp lệ. Chọn một trong: ${allowed.join(', ')}`,
      });
    }

    const previous = ProviderFactory.getProviderName();
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('debt_notify_provider', requested);

    // Xoá cache provider để lần gọi sau dùng provider mới.
    ProviderFactory.resetProviders();

    logger.info('[DEBT_NOTIFY_API] Đổi provider thông báo', { previous, current: requested });
    res.json({
      success: true,
      data: { previous, current: requested },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] switch provider error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// CHUOI FALLBACK — ĐÃ BỊ GỠ (CP11)
//   POST /api/debt-ledger/notify/fallback/chain  — KHÔNG còn tồn tại (410)
//   GET  /api/debt-ledger/notify/fallback/status — KHÔNG còn tồn tại (410)
//
// ⚠️ Vì sao trả 410 thay vì 404: endpoint ĐÃ TỪNG tồn tại và client/UI cũ
//    vẫn có thể gọi. 410 nói rõ "có, nhưng đã bị gỡ vĩnh viễn" — giúp phân
//    biệt với "sai URL" (404) và tránh việc client âm thầm coi như OK.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * POST /notify/fallback/chain — chuỗi dự phòng không còn tồn tại (CP11).
 *
 * Khi connector Zalo mất session, việc dự phòng là **Manual Group Relay**
 * ở phía BeerZaloHub (nhân viên chép & xác nhận) — KHÔNG phải một provider
 * khác ở phía BeerPOS. Vì vậy không có chuỗi nào để lưu.
 */
router.post('/notify/fallback/chain', requireAuth, requireAdmin, (_req, res) => {
  logger.warn('[DEBT_NOTIFY_API] Co client go endpoint chuoi fallback da bi go');
  res.status(410).json({
    success: false,
    error:
      'Chuoi fallback da bi go (CP11). He thong dieu phoi duy nhat la "beer_zalo_hub". ' +
      'Khi connector Zalo mat session, dung Manual Group Relay o phia BeerZaloHub.',
  });
});

/**
 * GET /notify/fallback/status — chuỗi dự phòng không còn tồn tại (CP11).
 */
router.get('/notify/fallback/status', requireAuth, requireStaff, (_req, res) => {
  res.status(410).json({
    success: false,
    error:
      'Chuoi fallback da bi go (CP11). He thong dieu phoi duy nhat la "beer_zalo_hub".',
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// BEERZALOHUB — PHASE 2K (dịch vụ độc lập)
//   POST /api/debt-ledger/notify/beerzalohub/settings — Lưu cấu hình (ADMIN)
//   GET  /api/debt-ledger/notify/beerzalohub/health   — Kiểm tra (STAFF)
//   POST /api/debt-ledger/notify/beerzalohub/events   — Bật/tắt đẩy sự kiện (ADMIN)
// ⚠️ Rollback: `debt_notify_provider` về 'omicall' + `beerzalohub_events_enabled` về '0'.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * POST /notify/beerzalohub/settings — lưu URL / secret tích hợp.
 *
 * ⚠️ `secret` chỉ được ghi khi được truyền. Không truyền → giữ nguyên giá
 *    trị cũ (admin không cần nhập lại secret mỗi lần đổi URL).
 */
router.post('/notify/beerzalohub/settings', requireAuth, requireAdmin, (req, res) => {
  try {
    const body = req.body || {};
    const result = BeerZaloHubClient.saveConfig({
      secret: body.secret,
      baseUrl: body.baseUrl,
      timeoutMs: body.timeoutMs,
    });
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, data: BeerZaloHubClient.getPublicConfig() });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] save beerzalohub settings error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /notify/beerzalohub/health — kiểm tra BeerZaloHub còn sống không. */
router.get('/notify/beerzalohub/health', requireAuth, requireStaff, async (req, res) => {
  try {
    const result = await BeerZaloHubClient.health();
    res.json({
      success: true,
      data: {
        ...BeerZaloHubClient.getPublicConfig(),
        reachable: !!result.success,
        status: result.status,
        response: result.data || null,
        error: result.error || null,
      },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] beerzalohub health error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /notify/beerzalohub/events — bật/tắt việc đẩy sự kiện sang BeerZaloHub.
 * Body: { enabled: boolean }
 *
 * ⚠️ Mặc định TẮT. Phase 2K là giai đoạn thử nghiệm — không có quyền tự
 *    bật gửi thật vào nhóm Zalo của khách.
 */
router.post('/notify/beerzalohub/events', requireAuth, requireAdmin, (req, res) => {
  try {
    const body = req.body || {};
    if (typeof body.enabled !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'Thiếu `enabled` (boolean)',
      });
    }

    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('beerzalohub_events_enabled', body.enabled ? '1' : '0');

    logger.info('[DEBT_NOTIFY_API] Đổi cờ đẩy sự kiện BeerZaloHub', {
      enabled: body.enabled,
    });

    res.json({
      success: true,
      data: {
        beerzalohubEventsEnabled: body.enabled,
        provider: ProviderFactory.getProviderName(),
      },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] toggle beerzalohub events error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// TIN THÔNG BÁO CHƯA GỬI
// ─────────────────────────────────────────────────────────────────────────────
// ⚠️ NGUYÊN TẮC: KHÔNG tự động gửi tin vào nhóm Zalo của khách.
//    Endpoint này CHỈ LIỆT KÊ các giao dịch đã gạch nợ nhưng chưa gửi tin.
//    Việc gửi thật → nhân viên bấm nút "Gửi lại" cho từng giao dịch.
// ═══════════════════════════════════════════════════════════════════════════

/** GET /api/debt-ledger/notify/missing — danh sách giao dịch thiếu thông báo. */
router.get('/notify/missing', requireAuth, requireStaff, (req, res) => {
  try {
    const result = DebtNotifyService.listMissingNotifications({
      limit: req.query.limit,
      lookbackDays: req.query.lookbackDays,
    });
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] missing error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/debt-ledger/notify/resend — gửi lại thông báo cho 1 giao dịch.
 * Body: { txId }
 *
 * ⚠️ Gửi thật vào nhóm Zalo của khách → chỉ gọi khi nhân viên xác nhận.
 */
router.post('/notify/resend', requireAuth, requireStaff, async (req, res) => {
  try {
    const { txId } = req.body || {};
    if (!txId) {
      return res.status(400).json({ success: false, error: 'Thiếu txId' });
    }

    const result = await DebtNotifyService.resendNotificationForTx(txId);
    if (!result.success && result.status !== 'sent') {
      return res.status(400).json({
        success: false,
        error: result.error || 'Gửi thông báo thất bại',
      });
    }

    const io = req.app.get('io');
    if (io) {
      io.to('admin').emit('debt:notified', { customerId: result.customerId });
    }

    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] resend error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /notify/test — kiểm tra kết nối của provider ĐANG CHẠY.
 *
 * ⚠️ Provider-aware: khi đang chạy BeerZaloHub thì kiểm tra BeerZaloHub,
 *    không phải OmniCall. Xem `ProviderNotifyService`.
 */
router.post('/notify/test', requireAuth, requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const result = await ProviderNotifyService.testConnection({
      apiKey: body.apiKey !== undefined ? body.apiKey : undefined,
      baseUrl: body.baseUrl !== undefined ? body.baseUrl : undefined,
    });
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, message: result.message || 'Kết nối thành công' });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] test error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /notify/test-send — gửi tin KIỂM TRA vào 1 nhóm Zalo thật.
 *
 * ⚠️ Provider-aware: OmniCall thì gọi OmniCall; BeerZaloHub thì gọi API
 *    test-send của BeerZaloHub (nơi quyết định nội dung tin và chặn gửi
 *    trùng). Xem `ProviderNotifyService`.
 *
 * ⚠️ Ràng buộc "chỉ gửi vào nhóm ĐÃ liên kết" được giữ nguyên cho cả hai
 *    phía. Với BeerZaloHub, `debt_customer_groups.group_id` vẫn là native
 *    group id - cùng định danh với OmniCall - nên kiểm tra này vẫn có
 *    nghĩa và vẫn ngăn gửi nhầm.
 */
router.post('/notify/test-send', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { convId, channelId, text } = req.body || {};
    if (!convId) {
      return res.status(400).json({ success: false, error: 'Thiếu convId (Conversation ID của nhóm Zalo)' });
    }
    const targetConvId = String(convId).trim();

    // Chỉ cho gửi thử vào nhóm ĐÃ liên kết trong tab "Nhóm Zalo" của Sổ công nợ
    // → tránh gửi nhầm vào nhóm không liên quan / chat cá nhân.
    const linked = db
      .prepare(
        `SELECT id FROM debt_customer_groups
          WHERE group_id = ? AND status = 'active'
          LIMIT 1`
      )
      .get(targetConvId);
    if (!linked) {
      return res.status(400).json({
        success: false,
        error: 'Nhóm Zalo này chưa được liên kết trong Sổ công nợ (tab 💬 Nhóm Zalo) — không gửi.',
      });
    }

    const result = await ProviderNotifyService.sendTestMessage({
      convId: targetConvId,
      channelId: channelId ? String(channelId).trim() : '',
      text: String(text || '').trim(),
    });

    if (!result.success) {
      /**
       * `unknown` = KHÔNG xác định được tin đã gửi hay chưa (timeout).
       * KHÔNG cho gửi lại tự động — nguy cơ gửi trùng. Trả 504 để UI biết
       * đây KHÁC với lỗi thường.
       */
      if (result.unknown) {
        return res.status(504).json({
          success: false,
          error: result.error,
          data: { outcome: 'unknown', willNotRetry: true },
        });
      }
      return res.status(400).json({ success: false, error: result.error });
    }

    res.json({
      success: true,
      data: result.data || { messageId: result.messageId || null },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] test-send error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /notify/probe — dò trạng thái đường gửi tin.
 *
 * ⚠️ Provider-aware: với BeerZaloHub chỉ có MỘT provider, nên probe đọc
 *    trạng thái connector (KHÔNG gửi tin thử). Xem `ProviderNotifyService`.
 */
router.get('/notify/probe', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { convId, channelId, text } = req.query || {};
    const result = await ProviderNotifyService.probeSendEndpoints({
      convId: String(convId || '').trim(),
      channelId: String(channelId || '').trim(),
      text: String(text || 'BIA TƯƠI — kiểm tra kết nối OmiCall').trim(),
    });
    res.json({ success: true, data: result.data || result });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] probe error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /notify/conversations — danh sách nhóm Zalo.
 *
 * ⚠️ Provider-aware: nguồn dữ liệu là provider ĐANG CHẠY.
 *    - OmniCall → `OmiCallService.listConversations[Both]`
 *    - BeerZaloHub → catalog của BeerZaloHub (đã đổi sang đúng hình dạng
 *      UI: `convId` / `name` / `convSubType` / `isStale` / `lastActivityAt`)
 *
 *    Xem `ProviderNotifyService`.
 */
router.get('/notify/conversations', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { keyword, page, size, all, groupsOnly } = req.query || {};
    const opts = {
      keyword: keyword ? String(keyword) : '',
      page: Number(page) || 1,
      size: Number(size) || 100,
      allPages: all !== '0',
    };

    const result = await ProviderNotifyService.listConversations(opts);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error, attempts: result.attempts || [] });
    }
    let conversations = result.conversations || [];

    // Chỉ trả về nhóm Zalo (bỏ chat cá nhân) — tránh gửi nhầm cho khách.
    if (groupsOnly === '1') {
      conversations = conversations.filter((c) => c.convSubType === 'group');
    }

    // ── Tự động vá link nhóm Zalo đang trỏ vào conv ĐÃ CHẾT ────────────────
    // Khi agent rời nhóm Zalo rồi vào lại, OmiCall tạo conv MỚI cho cùng
    // nhóm và giữ conv CŨ (đã chết) trong danh sách. Link trong DB vẫn trỏ
    // về conv cũ → mọi tin công nợ đều fail với "error_occurred".
    //
    // → Dùng danh sách conv vừa tải để tự tìm conv sống cùng tên và sửa link.
    //    Nhờ vậy admin không bao giờ phải tự liên kết lại nhóm.
    //
    // ⚠️ CHỈ áp dụng cho OmniCall. Với BeerZaloHub, nhóm Zalo có id TỒN
    //    TẠI ở phía nhận — không có khái niệm "conv đã chết", nên không có
    //    gì để vá. Chạy đoạn này với dữ liệu BeerZaloHub sẽ là SỬA NHẦM
    //    link dựa trên trùng TÊN — mà trùng tên không phải bằng chứng cùng
    //    nhóm. Xem `ProviderNotifyService.listConversations`.
    const healedLinks = [];
    if (!ProviderNotifyService.usesBeerZaloHub()) {
      try {
        const liveByName = new Map();
        for (const c of conversations) {
          if (c.isStale) continue;
          const nameKey = String(c.name || '').trim().toLowerCase();
          if (!nameKey) continue;
          const prev = liveByName.get(nameKey);
          if (!prev || Number(c.lastActivityAt || 0) > Number(prev.lastActivityAt || 0)) {
            liveByName.set(nameKey, c);
          }
        }

        const links = db
          .prepare(
            `SELECT g.id, g.customer_id, g.group_id, g.group_name
             FROM debt_customer_groups g
            WHERE g.platform = ? AND g.status = 'active'`
          )
          .all(PLATFORMS.ZALO_PERSONAL);

        const updateStmt = db.prepare(
          `UPDATE debt_customer_groups
            SET group_id = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`
        );

        for (const link of links) {
          const nameKey = String(link.group_name || '').trim().toLowerCase();
          if (!nameKey) continue;
          const live = liveByName.get(nameKey);
          if (!live) continue;
          if (String(live.convId) === String(link.group_id)) continue;

          // Link hiện tại có phải conv đã chết không? Chỉ sửa khi chắc chắn.
          const staleConv = conversations.find((c) => String(c.convId) === String(link.group_id));
          const isKnownStale = staleConv && staleConv.isStale;
          const notInList = !staleConv && !keyword;
          if (!isKnownStale && !notInList) continue;

          // UNIQUE(platform, group_id): conv moi da duoc lien ket cho nhom khac
          // thi khong ghi de - chi dung conv da chet de gan lai.
          const dup = db
            .prepare(
              `SELECT id FROM debt_customer_groups
              WHERE platform = ? AND group_id = ? AND id != ?
              LIMIT 1`
            )
            .get(PLATFORMS.ZALO_PERSONAL, String(live.convId), link.id);
          if (dup) continue;

          updateStmt.run(String(live.convId), link.id);
          healedLinks.push({
            rowId: link.id,
            customerId: link.customer_id,
            groupName: link.group_name,
            oldConvId: link.group_id,
            newConvId: live.convId,
          });
          logger.warn('[DEBT_LEDGER] Đã tự động vá link nhóm Zalo sang conv đang sống', {
            rowId: link.id,
            oldConvId: link.group_id,
            newConvId: live.convId,
            groupName: link.group_name,
          });
        }
      } catch (e) {
        logger.warn('[DEBT_LEDGER] Không vá được link nhóm Zalo đã chết', { error: e.message });
      }
    }

    res.json({
      success: true,
      data: { conversations, healedLinks },
    });

  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] conversations error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /notify/diagnose — chẩn đoán hiện trạng của provider ĐANG CHẠY.
 *
 * ⚠️ Provider-aware: OmniCall → probe các endpoint OmniCall;
 *    BeerZaloHub → trạng thái catalog + connector + cấu hình test-send.
 *    Xem `ProviderNotifyService`.
 */
router.get('/notify/diagnose', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await ProviderNotifyService.diagnose();
    res.json({ success: true, data: result.data || result });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] diagnose error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.get('/notify/history', requireAuth, (req, res) => {
  try {
    const { status, customerId, limit, offset } = req.query || {};
    const result = DebtNotifyService.listHistory({
      status,
      customerId,
      limit,
      offset,
    });
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] history error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// THÔNG BÁO ZALO — HÀNG ĐỢI BỀN VỮNG (notification jobs) + PROVIDER
//   GET  /api/debt-ledger/notify/jobs            — Danh sách job
//   GET  /api/debt-ledger/notify/summary         — Thống kê theo trạng thái
//   POST /api/debt-ledger/notify/jobs/:id/retry  — Gửi lại (ADMIN/STAFF)
//   POST /api/debt-ledger/notify/jobs/:id/cancel — Huỷ job (ADMIN)
//   GET  /api/debt-ledger/notify/provider-status — Trạng thái provider
//   GET  /api/debt-ledger/notify/customer-groups       — Danh sách liên kết
//   GET  /api/debt-ledger/notify/customer-groups/:cid  — Liên kết của 1 khách
//   POST /api/debt-ledger/notify/customer-groups       — Liên kết (ADMIN)
//   PATCH /api/debt-ledger/notify/customer-groups/:id  — Sửa (ADMIN)
//   DELETE /api/debt-ledger/notify/customer-groups/:id — Gỡ (ADMIN)
// ═══════════════════════════════════════════════════════════════════════════

/** GET /notify/jobs — danh sách notification job (lọc theo status/khách/tx). */
router.get('/notify/jobs', requireAuth, requireStaff, (req, res) => {
  try {
    const { status, customerId, transactionId, provider, limit, offset } = req.query || {};
    const result = NotificationJobService.listJobs({
      status,
      customerId,
      transactionId,
      provider,
      limit,
      offset,
    });
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] jobs error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /notify/summary — thống kê job + lịch sử gửi. */
router.get('/notify/summary', requireAuth, requireStaff, (req, res) => {
  try {
    res.json({
      success: true,
      data: {
        jobs: NotificationJobService.getSummary(),
        history: DebtNotifyService.getSummary(),
        provider: ProviderFactory.getProviderName(),
        simulated: ProviderFactory.isSimulated(),
      },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] summary error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /notify/jobs/:id/retry — đưa job về hàng đợi để gửi lại.
 * Body: { force: boolean } — `force` bắt buộc cho job 'unknown'.
 */
router.post('/notify/jobs/:id/retry', requireAuth, requireStaff, (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id || Number.isNaN(id)) {
      return res.status(400).json({ success: false, error: 'id không hợp lệ' });
    }
    const body = req.body || {};
    const force = body.force === true || body.force === 'true' || body.force === 1;

    const result = NotificationJobService.retryJob(id, { force });
    if (!result.success) {
      const status = result.code === 'REQUIRES_VERIFICATION' ? 409 : 400;
      return res.status(status).json({
        success: false,
        error: result.error,
        code: result.code || 'RETRY_FAILED',
      });
    }
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] retry job error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/** POST /notify/jobs/:id/cancel — huỷ job chưa gửi (ADMIN). */
router.post('/notify/jobs/:id/cancel', requireAuth, requireAdmin, (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id || Number.isNaN(id)) {
      return res.status(400).json({ success: false, error: 'id không hợp lệ' });
    }
    const reason = (req.body && req.body.reason) || 'Huỷ bởi quản trị';
    const result = NotificationJobService.cancelJob(id, reason);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] cancel job error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /notify/provider-status — trạng thái provider (KHÔNG lộ credential). */
router.get('/notify/provider-status', requireAuth, requireStaff, (req, res) => {
  try {
    const name = ProviderFactory.getProviderName();
    const provider = ProviderFactory.getProvider(name);
    res.json({
      success: true,
      data: {
        ...provider.getProviderStatus(),
        configuredProvider: name,
        simulated: ProviderFactory.isSimulated(name),
      },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] provider status error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /notify/customer-groups — danh sách liên kết khách ↔ nhóm. */
router.get('/notify/customer-groups', requireAuth, requireStaff, (req, res) => {
  try {
    const includeInactive = ['1', 'true', 'yes'].includes(
      String(req.query.include_inactive || '').toLowerCase()
    );
    const rows = CustomerGroupService.list({
      includeInactive,
      customerId: req.query.customerId,
      platform: req.query.platform,
    });
    res.json({ success: true, data: rows });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] customer-groups error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /notify/customer-groups/:customerId — liên kết của 1 khách. */
router.get('/notify/customer-groups/:customerId', requireAuth, requireStaff, (req, res) => {
  try {
    const custId = parseInt(req.params.customerId, 10);
    if (!custId || Number.isNaN(custId)) {
      return res.status(400).json({ success: false, error: 'customerId không hợp lệ' });
    }
    if (!canAccessCustomer(req, custId)) {
      return res.status(403).json({
        success: false,
        error: 'Bạn không có quyền xem thông tin của khách hàng này',
        code: 'NO_PERMISSION',
      });
    }
    const row = CustomerGroupService.findByCustomer(custId, PLATFORMS.ZALO_PERSONAL);
    res.json({
      success: true,
      data: {
        linked: !!row && row.status === GROUP_STATUS.ACTIVE,
        group: row || null,
      },
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] customer-group detail error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /notify/customer-groups — liên kết (hoặc đổi) nhóm Zalo cho khách.
 * Body: { customerId, groupId, groupName }
 */
router.post('/notify/customer-groups', requireAuth, requireAdmin, (req, res) => {
  try {
    const body = req.body || {};
    const result = CustomerGroupService.upsert({
      customerId: body.customerId,
      groupId: body.groupId,
      groupName: body.groupName,
      platform: body.platform || PLATFORMS.ZALO_PERSONAL,
      status: body.status,
    });
    if (!result.success) {
      return res.status(result.code === 'CUSTOMER_NOT_FOUND' ? 404 : 400).json({
        success: false,
        error: result.error,
        code: result.code,
        data: result.data || null,
      });
    }
    DebtAuditService.record({
      action: DebtAuditService.AUDIT_ACTIONS.GROUP_LINK,
      actorId: req.user?.username || null,
      afterData: {
        customerId: parseInt(body.customerId, 10),
        groupId: String(body.groupId || ''),
      },
    });
    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] create customer-group error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * PATCH /notify/customer-groups/:id — sửa tên nhóm / bật-tắt / đổi group id.
 * Body: { groupId?, groupName?, status? }
 */
router.patch('/notify/customer-groups/:id', requireAuth, requireAdmin, (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id || Number.isNaN(id)) {
      return res.status(400).json({ success: false, error: 'id không hợp lệ' });
    }
    const body = req.body || {};

    // Chỉ đổi trạng thái bật/tắt.
    if (body.status && body.groupId === undefined) {
      const result = CustomerGroupService.setStatus(id, body.status);
      if (!result.success) {
        return res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
          success: false,
          error: result.error,
          code: result.code,
        });
      }
      return res.json({ success: true, data: result.data });
    }

    // Sửa / đổi group id → dùng chung logic upsert (theo customer hiện tại).
    const existing = db
      .prepare('SELECT * FROM debt_customer_groups WHERE id = ?')
      .get(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Không tìm thấy liên kết' });
    }
    const result = CustomerGroupService.upsert({
      customerId: existing.customer_id,
      groupId: body.groupId !== undefined ? body.groupId : existing.group_id,
      groupName: body.groupName !== undefined ? body.groupName : existing.group_name,
      platform: existing.platform,
      status: body.status || existing.status,
      // PATCH = thao tác quản trị sửa/đổi nhóm của chính khách đó → cho phép.
      allowChange: true,
    });
    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.error,
        code: result.code,
        data: result.data || null,
      });
    }
    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] update customer-group error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/** DELETE /notify/customer-groups/:id — gỡ liên kết (không xoá vật lý). */
router.delete('/notify/customer-groups/:id', requireAuth, requireAdmin, (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id || Number.isNaN(id)) {
      return res.status(400).json({ success: false, error: 'id không hợp lệ' });
    }
    const result = CustomerGroupService.unlink(id);
    if (!result.success) {
      return res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
        success: false,
        error: result.error,
        code: result.code,
      });
    }
    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[DEBT_NOTIFY_API] delete customer-group error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
