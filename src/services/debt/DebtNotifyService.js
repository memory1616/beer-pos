/**
 * DebtNotifyService — Điều phối thông báo công nợ
 * ─────────────────────────────────────────────────────────────────────────────
 * Mục tiêu:
 *  Khi sổ công nợ GHI NHẬN TIỀN khách trả (qua Sepay hoặc ghi tay), hệ thống
 *  tự gửi tin nhắn vào nhóm Zalo cá nhân của khách để thông báo: đã nhận bao
 *  nhiêu, còn nợ bao nhiêu.
 *
 * KIẾN TRÚC (tách nghiệp vụ khỏi phương thức gửi tin):
 *
 *   Payment Service
 *     → DebtNotifyService.notifyPaymentAsync()   [tạo sự kiện]
 *     → NotificationJobService.enqueueJob()        [ghi job vào DB — outbox]
 *     → NotificationWorker                         [lease → gửi → cập nhật]
 *     → Notification Provider Adapter              [beer_zalo_hub | gateway | mock]
 *
 * Nguyên tắc (bất di bất dịch):
 *  1. **KHÔNG BAO GIỜ** chặn/lỗi nghiệp vụ ghi sổ công nợ. Mọi lỗi được
 *     nuốt và ghi log `debt_notifications` với status = 'failed'.
 *  2. **BẤT ĐỒNG BỘ** — gọi qua `.catch()` / `setImmediate`, không `await`
 *     trong luồng ghi bút toán (tránh chậm/nghẽn khi provider timeout).
 *  3. Idempotent theo `transaction_id` + `event_type` + `group_id` → không gửi
 *     trùng khi webhook retry (Sepay giữ nguyên id qua các lần retry).
 *  4. Nội dung tin nhắn được CHỤP LẠI (snapshot) tại thời điểm tạo job →
 *     retry không dựng lại từ số dư công nợ mới.
 *
 *  Nhóm Zalo của khách lấy từ bảng `debt_customer_groups`
 *  (platform = 'zalo_personal', status = 'active') — theo ràng buộc 1:1.
 */

const db = require('../../../database');
const logger = require('../../utils/logger');
const NotificationSettings = require('../notify/NotificationSettings');
const NotificationJobService = require('../notify/NotificationJobService');
const ProviderFactory = require('../notify/provider');
const Phase2KWiring = require('./Phase2KEventWiring');
const { PLATFORMS, TRANSACTION_TYPES } = require('./constants');

// ── Hằng số ──────────────────────────────────────────────────────────────────

/**
 *
 * ⚠️ CP11 — kênh ghi vào `debt_notifications.channel`.
 *
 * Giá trị cũ `omicall_zalo_personal` được giữ lại vì HÀNH ĐỘNG LỊCH SỬ
 * trong bảng audit đã ghi kênh đó — đổi hằng số ở đây không viết lại quá
 * khứ, và cột `channel` là dữ liệu đối soát, không phải cấu hình runtime.
 *
 * Cấu hình kênh CHẠY thật nằm ở `settings.debt_notify_channel` và được
 * đọc qua `NotificationSettings`.
 */
const CHANNEL = 'beerzalo_hub_zalo_personal';

const EVENT_TYPES = {
  PAYMENT: 'payment', // Nhận tiền (Sepay / ghi tay / lệnh `+`)
  MANUAL_DEBT: 'manual_debt', // Ghi nợ tay (lệnh `-`)
};

const STATUS = {
  SENT: 'sent',
  FAILED: 'failed',
  SKIPPED: 'skipped',
};

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Cờ bật/tắt thông báo CHUNG cho toàn hệ thống (không gắn với OmniCall).
 *
 * ⚠️ Vì sao không đọc trực tiếp từ cấu hình của một provider cụ thể?
 *    Khi chuyển sang Gateway, cờ bật/tắt vẫn phải có hiệu lực — nếu đọc từ
 *    `NotificationSettings` thì mọi provider sẽ bị "tắt" ngầm khi chưa cấu hình.
 *
 * @returns {boolean}
 */
function isNotifyEnabled() {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('debt_notify_enabled');
    return !!(row && String(row.value) === '1');
  } catch (_) {
    return false;
  }
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function fmtMoney(n) {
  const v = roundMoney(n);
  return new Intl.NumberFormat('vi-VN').format(v) + 'đ';
}

/** Lấy customer name từ DB (fallback 'Khách hàng'). */
function getCustomerName(customerId, fallback) {
  if (fallback) return fallback;
  try {
    const row = db.prepare('SELECT name FROM customers WHERE id = ?').get(customerId);
    return row && row.name ? row.name : 'Khách hàng';
  } catch (_) {
    return 'Khách hàng';
  }
}

/**
 * Tìm Group ID (conversation ID) của nhóm Zalo đang active của khách.
 *
 * ⚠️ ĐÃ ĐỔI: trước đây dùng `ORDER BY id DESC LIMIT 1` (chọn nhóm "mới nhất"
 *    để giải quyết dữ liệu trùng) → vi phạm nguyên tắc 1 khách = 1 nhóm.
 *    Nay dùng `NotificationJobService.findCustomerGroup()`:
 *      • đúng 1 dòng active → dùng dòng đó.
 *      • > 1 dòng active   → KHÔNG gửi, trả về `ambiguous: true` (báo cáo lỗi
 *        dữ liệu thay vì gửi nhầm nhóm).
 *
 * @returns {{convId:string|null, groupName:string|null, rowId:number|null,
 *            ambiguous:boolean, activeCount:number}}
 */
function findConvId(customerId) {
  const g = NotificationJobService.findCustomerGroup(customerId);
  return {
    convId: g.groupId,
    groupName: g.groupName,
    rowId: g.rowId,
    ambiguous: g.ambiguous,
    activeCount: g.activeCount,
  };
}

/**
 * Provider đang chạy có phải Gateway không?
 *
 * ⚠️ Với Gateway, mapping khách ↔ nhóm nằm ở `gateway_groups` (nguồn sự thật).
 *    BeerPOS giữ `debt_customer_groups` chỉ để tương thích & dự phòng →
 *    KHÔNG được chặn thông báo chỉ vì thiếu mapping cục bộ.
 */
function isGatewayProvider() {
  return ProviderFactory.isGateway();
}

/**
 * Provider đang chạy có phải chuỗi fallback không?
 *
 * ⚠️ CP11 — CHUỖI FALLBACK KHÔNG CÒN TỒN TẠI.
 *
 * Không còn nhánh dự phòng nào ở phía BeerPOS. Khi connector Zalo mất
 * session, việc dự phòng là **Manual Group Relay** ở phía BeerZaloHub, và
 * nội dung tin được render ở đó từ CÙNG MỘT sự kiện đã chuẩn hoá.
 *
 * Vì vậy với BeerZaloHub, `content_snapshot` KHÔNG bắt buộc phải có ở phía
 * BeerPOS: adapter đẩy SỰ KIỆN, không phải tin nhắn.
 */
function isFallbackProvider() {
  return ProviderFactory.isFallback();
}

/**
 * Cập nhật convId của nhóm Zalo sau khi hệ thống tự chuyển sang conv mới
 * (auto-heal) → lần gửi sau dùng đúng conv đang sống.
 */
function saveHealedConvId(rowId, newConvId) {
  if (!rowId || !newConvId) return false;
  try {
    // Coi nhom moi da duoc lien ket cho khach khac?
    // (UNIQUE(platform, group_id) se bao loi neu ghi de)
    const dup = db
      .prepare(
        `SELECT id FROM debt_customer_groups
          WHERE platform = ? AND group_id = ? AND id != ?
          LIMIT 1`
      )
      .get(PLATFORMS.ZALO_PERSONAL, String(newConvId), rowId);
    if (dup) {
      logger.warn('[DEBT_NOTIFY] Conv moi da duoc lien ket cho nhom khac - bo qua auto-heal', {
        rowId,
        newConvId: String(newConvId),
        duplicateRowId: dup.id,
      });
      return false;
    }
    db.prepare(
      `UPDATE debt_customer_groups
          SET group_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`
    ).run(String(newConvId), rowId);
    logger.warn('[DEBT_NOTIFY] Đã cập nhật convId nhóm Zalo sang conv đang sống', {
      rowId,
      newConvId: String(newConvId),
    });
    return true;
  } catch (e) {
    logger.error('[DEBT_NOTIFY] saveHealedConvId error', { error: e.message });
    return false;
  }
}


/** Ghi 1 dòng nhật ký thông báo. */
function writeLog(entry = {}) {
  try {
    const info = db
      .prepare(
        `INSERT INTO debt_notifications
           (customer_id, customer_name, channel, group_id, event_type,
            amount, applied_amount, credit_amount, balance_before, balance_after,
            content, status, error, source, transaction_id, sent_at,
            job_id, provider, delivery_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.customerId ?? null,
        entry.customerName ?? null,
        entry.channel || CHANNEL,
        entry.groupId ?? null,
        entry.eventType || EVENT_TYPES.PAYMENT,
        entry.amount ?? 0,
        entry.appliedAmount ?? 0,
        entry.creditAmount ?? 0,
        entry.balanceBefore ?? 0,
        entry.balanceAfter ?? 0,
        entry.content ?? null,
        entry.status || STATUS.SKIPPED,
        entry.error ?? null,
        entry.source ?? null,
        entry.transactionId ?? null,
        entry.status === STATUS.SENT ? new Date().toISOString() : null,
        entry.jobId ?? null,
        entry.provider ?? null,
        entry.deliveryStatus ?? null
      );
    return info.lastInsertRowid;
  } catch (e) {
    logger.error('[DEBT_NOTIFY] writeLog error', { error: e.message });
    return null;
  }
}

/** Đã gửi cho bút toán này chưa? (chống gửi trùng khi webhook retry). */
function alreadyNotified(transactionId, eventType) {
  if (!transactionId) return false;
  try {
    const row = db
      .prepare(
        `SELECT id FROM debt_notifications
          WHERE transaction_id = ? AND event_type = ? AND status = ?
          LIMIT 1`
      )
      .get(transactionId, eventType, STATUS.SENT);
    return !!row;
  } catch (_) {
    return false;
  }
}

// ── Dựng nội dung tin nhắn ──────────────────────────────────────────────────

/**
 * Dựng nội dung tin nhắn thông báo công nợ.
 *
 * @param {object} opts
 * @param {string} opts.customerName
 * @param {number} opts.amount      - số tiền khách vừa trả
 * @param {number} opts.balanceBefore - số dư nợ trước khi trả
 * @param {number} opts.balanceAfter  - số dư nợ sau khi trả
 * @param {number} [opts.credit]    - phần tiền khách đã trả dư
 * @param {string} [opts.source]    - nguồn (SEPAY / MANUAL_UI / COMMAND)
 * @param {string} [opts.title]
 * @returns {string}
 */
function buildPaymentMessage(opts = {}) {
  const title = opts.title || 'BIA TƯƠI — Cập nhật công nợ';
  const name = opts.customerName || 'Khách hàng';
  const amount = roundMoney(opts.amount);
  const before = roundMoney(opts.balanceBefore);
  const after = roundMoney(opts.balanceAfter);
  const credit = roundMoney(opts.credit);

  const lines = [];
  lines.push(`🔔 ${title}`);
  lines.push(`Xin chào ${name},`);
  lines.push(`✅ Đã nhận: ${fmtMoney(amount)}`);

  if (credit > 0) {
    lines.push(`💰 Số dư công nợ trước: ${fmtMoney(before)}`);
    lines.push(`🎁 Tiền khách còn dư: ${fmtMoney(credit)}`);
    lines.push(`📌 Số dư hiện tại: ${fmtMoney(after)} (khách đang có dư)`);
  } else if (after > 0) {
    lines.push(`💰 Số dư công nợ trước: ${fmtMoney(before)}`);
    lines.push(`📌 Còn nợ: ${fmtMoney(after)}`);
  } else if (after < 0) {
    lines.push(`💰 Số dư công nợ trước: ${fmtMoney(before)}`);
    lines.push(`📌 Còn nợ: ${fmtMoney(after)} (khách đang có dư)`);
  } else {
    lines.push(`💰 Số dư công nợ trước: ${fmtMoney(before)}`);
    lines.push(`🎉 Đã trả hết công nợ. Số dư: 0đ`);
  }

  const now = new Date();
  const ts = `${now.toLocaleDateString('vi-VN')} ${now.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
  lines.push(`🕐 ${ts} · Trân trọng cảm ơn quý khách!`);

  return lines.join('\n');
}

/**
 * Dựng nội dung cho bút toán NỢ (ghi nợ tay) — chỉ dùng khi bật tuỳ chọn.
 */
function buildDebtMessage(opts = {}) {
  const title = opts.title || 'BIA TƯƠI — Cập nhật công nợ';
  const name = opts.customerName || 'Khách hàng';
  const amount = roundMoney(opts.amount);
  const after = roundMoney(opts.balanceAfter);
  const lines = [];
  lines.push(`📝 ${title}`);
  lines.push(`Xin chào ${name},`);
  lines.push(`🧾 Đã ghi nhận công nợ thêm: ${fmtMoney(amount)}`);
  lines.push(`📌 Tổng công nợ hiện tại: ${fmtMoney(after)}`);
  const now = new Date();
  lines.push(
    `🕐 ${now.toLocaleDateString('vi-VN')} ${now.toLocaleTimeString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
    })}`
  );
  return lines.join('\n');
}

// ── Hàm chính ────────────────────────────────────────────────────────────────

/**
 * Gửi thông báo "đã nhận tiền" tới nhóm Zalo của khách — THEO KIỂU ĐỒNG BỘ,
 * dùng provider trực tiếp (giữ nguyên hành vi cũ, dùng cho luồng "gửi lại"
 * thủ công & test).
 *
 * ⚠️ Hàm này vẫn được giữ để tương thích ngược. Luồng thanh toán CHÍNH dùng
 *    `notifyPaymentAsync()` (enqueue job → worker).
 *
 * LUÔN trả về Promise đã resolve (không reject) — lỗi chỉ nằm trong log DB.
 *
 * @param {object} opts
 * @param {number} opts.customerId
 * @param {string} [opts.customerName]
 * @param {number} opts.amount
 * @param {number} opts.balanceBefore
 * @param {number} opts.balanceAfter
 * @param {number} [opts.credit]      - phần tiền dư
 * @param {number} [opts.applied]    - phần đã gạch nợ
 * @param {string} [opts.source]     - 'SEPAY' | 'MANUAL_UI' | 'COMMAND'
 * @param {number} [opts.transactionId]
 * @returns {Promise<{status:string, error?:string}>}
 */
async function notifyPayment(opts = {}) {
  const cfg = NotificationSettings.getConfig();

  const customerId = parseInt(opts.customerId, 10);
  const customerName = getCustomerName(customerId, opts.customerName);
  const amount = roundMoney(opts.amount);
  const balanceBefore = roundMoney(opts.balanceBefore);
  const balanceAfter = roundMoney(opts.balanceAfter);
  const credit = roundMoney(opts.credit);
  const applied = roundMoney(opts.applied !== undefined ? opts.applied : amount - credit);
  const source = opts.source || null;
  const transactionId = opts.transactionId ?? null;

  // 1. Tắt → bỏ qua (không ghi log để tránh rác bảng)
  if (!isNotifyEnabled()) {
    return { status: STATUS.SKIPPED, error: 'DISABLED' };
  }
  /**
   * ⚠️ Kênh KHÔNG HỢP LỆ → bỏ qua, KHÔNG gửi.
   *
   * Kiểm tra bằng DANH SÁCH kênh hợp lệ chứ không phải so sánh với một
   * hằng số: production đang có `debt_notify_channel = 'omicall_zalo_personal'`
   * (giá trị cũ, hợp lệ về mặt kênh). So sánh bằng hằng số sẽ chặn toàn bộ
   * thông báo — đúng thứ mà CP11 cấm.
   */
  if (!NotificationSettings.NOTIFY_CHANNELS.has(cfg.channel)) {
    return { status: STATUS.SKIPPED, error: 'CHANNEL_MISMATCH' };
  }

  // 2. Chống gửi trùng (webhook retry)
  if (alreadyNotified(transactionId, EVENT_TYPES.PAYMENT)) {
    return { status: STATUS.SKIPPED, error: 'ALREADY_NOTIFIED' };
  }

  // 3. Tìm nhóm Zalo của khách
  const group = findConvId(customerId);
  let convId = group.convId;
  if (!convId) {
    writeLog({
      customerId,
      customerName,
      eventType: EVENT_TYPES.PAYMENT,
      amount,
      appliedAmount: applied,
      creditAmount: credit,
      balanceBefore,
      balanceAfter,
      status: STATUS.SKIPPED,
      error: group.ambiguous
        ? 'Khách đang liên kết nhiều nhóm Zalo — cần sửa dữ liệu (1 khách = 1 nhóm)'
        : 'Chưa liên kết nhóm Zalo cho khách này',
      source,
      transactionId,
    });
    return { status: STATUS.SKIPPED, error: group.ambiguous ? 'AMBIGUOUS_GROUP' : 'NO_GROUP' };
  }

  const content = buildPaymentMessage({
    customerName,
    amount,
    balanceBefore,
    balanceAfter,
    credit,
    source,
    title: cfg.title,
  });

  // 4. Gửi (dùng provider đang cấu hình → có thể là mock khi chạy local)
  const provider = ProviderFactory.getProvider();
  const result = await provider.sendMessage({
    groupId: convId,
    text: content,
    groupName: group.groupName,
  });

  // Auto-heal: conv đã chết → OmniCall tự chuyển sang conv đang sống.
  if (result && result.healedTo && result.healedTo !== convId) {
    saveHealedConvId(group.rowId, result.healedTo);
    convId = result.healedTo;
  }

  if (result.success) {
    writeLog({
      customerId,
      customerName,
      groupId: convId,
      eventType: EVENT_TYPES.PAYMENT,
      amount,
      appliedAmount: applied,
      creditAmount: credit,
      balanceBefore,
      balanceAfter,
      content,
      status: STATUS.SENT,
      source,
      transactionId,
      provider: provider.name,
      deliveryStatus: result.deliveryStatus,
    });
    logger.info('[DEBT_NOTIFY] Sent payment notification', {
      customerId,
      amount,
      balanceAfter,
    });
    return { status: STATUS.SENT };
  }

  writeLog({
    customerId,
    customerName,
    groupId: convId,
    eventType: EVENT_TYPES.PAYMENT,
    amount,
    appliedAmount: applied,
    creditAmount: credit,
    balanceBefore,
    balanceAfter,
    content,
    status: STATUS.FAILED,
    error: result.errorMessage || 'Gửi thất bại',
    source,
    transactionId,
    provider: provider.name,
    deliveryStatus: result.deliveryStatus,
  });
  logger.error('[DEBT_NOTIFY] Send failed', { customerId, error: result.errorMessage });
  return { status: STATUS.FAILED, error: result.errorMessage };
}

/**
 * Gửi thông báo "ghi nợ tay" (tuỳ chọn, mặc định TẮT).
 * @param {object} opts (giống notifyPayment)
 */
async function notifyManualDebt(opts = {}) {
  const cfg = NotificationSettings.getConfig();

  const customerId = parseInt(opts.customerId, 10);
  const customerName = getCustomerName(customerId, opts.customerName);
  const amount = roundMoney(opts.amount);
  const balanceAfter = roundMoney(opts.balanceAfter);
  const source = opts.source || null;
  const transactionId = opts.transactionId ?? null;

  if (!isNotifyEnabled() || !cfg.notifyManualDebt) {
    return { status: STATUS.SKIPPED, error: 'DISABLED' };
  }
  if (alreadyNotified(transactionId, EVENT_TYPES.MANUAL_DEBT)) {
    return { status: STATUS.SKIPPED, error: 'ALREADY_NOTIFIED' };
  }

  const group = findConvId(customerId);
  let convId = group.convId;
  if (!convId) {
    return { status: STATUS.SKIPPED, error: 'NO_GROUP' };
  }

  const content = buildDebtMessage({
    customerName,
    amount,
    balanceAfter,
    title: cfg.title,
  });

  const provider = ProviderFactory.getProvider();
  const result = await provider.sendMessage({
    groupId: convId,
    text: content,
    groupName: group.groupName,
  });

  // Auto-heal: conv đã chết → OmniCall tự chuyển sang conv đang sống.
  if (result && result.healedTo && result.healedTo !== convId) {
    saveHealedConvId(group.rowId, result.healedTo);
    convId = result.healedTo;
  }

  writeLog({
    customerId,
    customerName,
    groupId: convId,
    eventType: EVENT_TYPES.MANUAL_DEBT,
    amount,
    balanceBefore: roundMoney(opts.balanceBefore),
    balanceAfter,
    content,
    status: result.success ? STATUS.SENT : STATUS.FAILED,
    error: result.success ? null : result.errorMessage || 'Gửi thất bại',
    source,
    transactionId,
    provider: provider.name,
    deliveryStatus: result.deliveryStatus,
  });

  return result.success
    ? { status: STATUS.SENT }
    : { status: STATUS.FAILED, error: result.errorMessage };
}

// ── Đường đi chính: enqueue job (outbox) ────────────────────────────────────

/**
 * Tạo job thông báo cho sự kiện thanh toán (KHÔNG gửi tin ngay).
 *
 * Đây là đường đi CHÍNH cho mọi luồng thanh toán. Job được ghi vào DB → bền vững
 * (không mất khi restart), có retry, có idempotency.
 *
 * @param {object} opts — giống notifyPayment
 * @returns {{success:boolean, jobId?:number, status?:string, error?:string}}
 */
function enqueuePaymentNotification(opts = {}) {
  try {
    const cfg = NotificationSettings.getConfig();

    // Thông báo đang tắt → không tạo job.
    if (!isNotifyEnabled()) {
      return { success: true, status: 'skipped', error: 'DISABLED' };
    }

    const customerId = parseInt(opts.customerId, 10);
    const customerName = getCustomerName(customerId, opts.customerName);
    const amount = roundMoney(opts.amount);
    const balanceBefore = roundMoney(opts.balanceBefore);
    const balanceAfter = roundMoney(opts.balanceAfter);
    const credit = roundMoney(opts.credit);
    const applied = roundMoney(opts.applied !== undefined ? opts.applied : amount - credit);

    // Tìm nhóm (chỉ để dựng nội dung & kiểm tra 1:1).
    const group = findConvId(customerId);
    // Gateway tự tra mapping → vẫn dựng nội dung dù BeerPOS chưa có group.
    // Chuỗi fallback: nhánh dự phòng OmniCall gửi TIN → cần nội dung.
    const needsGroup = !isGatewayProvider() && !isFallbackProvider();

    const content = group.convId || !needsGroup
      ? buildPaymentMessage({
          customerName,
          amount,
          balanceBefore,
          balanceAfter,
          credit,
          source: opts.source,
          title: cfg.title,
        })
      : null;

    return NotificationJobService.enqueueJob({
      customerId,
      customerName,
      transactionId: opts.transactionId ?? null,
      eventType: EVENT_TYPES.PAYMENT,
      content,
      amount,
      applied,
      credit,
      balanceBefore,
      balanceAfter,
      source: opts.source || null,
      provider: ProviderFactory.getProviderName(),
      /**
       * PHASE 2K — dữ liệu sự kiện (chỉ khi provider = beer_zalo_hub và
       * cờ `beerzalohub_events_enabled` đang BẬT).
       *
       * ⚠️ `transactionType` PHẢI được truyền. Đường dispatch này không
       * đi qua transactional outbox, nên không có ai suy ra được loại bút
       * toán cho nó. Thiếu `transactionType` → wiring không suy ra được loại
       * event → job được ghi KHÔNG có cột Phase 2K → worker dựng event thất
       * bại với lỗi VĨNH VIỄN và thông báo không bao giờ tới khách.
       */
      ...(Phase2KWiring.buildPhase2kJobFields(opts, {
        transactionType: opts.transactionType || TRANSACTION_TYPES.PAYMENT,
        paymentMethod: opts.paymentMethod || null,
        phase2kEventType: opts.phase2kEventType || null
      }) || {}),
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY] enqueuePaymentNotification error', { error: e.message });
    return { success: false, error: e.message };
  }
}

/**
 * Dựng payload (options cho NotificationJobService.enqueueJob) cho sự kiện
 * thanh toán — DÙNG ĐƯỢC BÊN TRONG TRANSACTION thanh toán (transactional outbox).
 *
 * ⚠️ Hàm này KHÔNG gọi provider, KHÔNG ghi DB (trừ việc đọc) → an toàn khi
 *    chạy trong transaction. Lỗi bất kỳ phải được bắt bởi caller.
 *
 * @param {object} ctx
 * @param {number} ctx.customerId
 * @param {string} ctx.customerName
 * @param {number} ctx.transactionId
 * @param {number} ctx.amount
 * @param {number} ctx.balanceBefore
 * @param {number} ctx.balanceAfter
 * @param {number} [ctx.credit]
 * @param {number} [ctx.applied]
 * @param {string} [ctx.source]
 * @returns {object|null} options cho enqueueJob, hoặc null nếu không cần gửi
 */
function buildPaymentNotificationPayload(ctx = {}) {
  const cfg = NotificationSettings.getConfig();

  // Thông báo đang tắt → không tạo job.
  if (!isNotifyEnabled()) return null;

  const customerId = parseInt(ctx.customerId, 10);
  if (!customerId || Number.isNaN(customerId)) return null;

  const customerName = ctx.customerName || getCustomerName(customerId);
  const amount = roundMoney(ctx.amount);
  const balanceBefore = roundMoney(ctx.balanceBefore);
  const balanceAfter = roundMoney(ctx.balanceAfter);
  const credit = roundMoney(ctx.credit);
  const applied = roundMoney(ctx.applied !== undefined ? ctx.applied : amount - credit);

  // Tìm nhóm (chỉ để dựng nội dung & kiểm tra 1:1).
  const group = findConvId(customerId);
  // Gateway tự tra mapping → vẫn dựng nội dung dù BeerPOS chưa có group.
  // Chuỗi fallback: nhánh dự phòng OmniCall gửi TIN → cần nội dung.
  const needsGroup = !isGatewayProvider() && !isFallbackProvider();

  const content = group.convId || !needsGroup
    ? buildPaymentMessage({
        customerName,
        amount,
        balanceBefore,
        balanceAfter,
        credit,
        source: ctx.source,
        title: cfg.title,
      })
    : null;

  return {
    customerId,
    customerName,
    transactionId: ctx.transactionId ?? null,
    eventType: EVENT_TYPES.PAYMENT,
    content,
    amount,
    applied,
    credit,
    balanceBefore,
    balanceAfter,
    source: ctx.source || null,
    provider: ProviderFactory.getProviderName(),
    /**
     * PHASE 2K — dữ liệu sự kiện (chỉ có khi provider = beer_zalo_hub và
     * cờ `beerzalohub_events_enabled` đang BẬT). Các provider khác nhận
     * `undefined` → không có gì thay đổi với hành vi cũ.
     */
    ...(Phase2KWiring.buildPhase2kJobFields(ctx, {
      paymentMethod: ctx.paymentMethod || null,
      phase2kEventType: ctx.phase2kEventType || null
    }) || {}),
  };
}

/**
 * Tạo job thông báo cho bút toán ghi nợ tay.
 */
function enqueueManualDebtNotification(opts = {}) {
  try {
    const cfg = NotificationSettings.getConfig();
    if (!isNotifyEnabled() || !cfg.notifyManualDebt) {
      return { success: true, status: 'skipped', error: 'DISABLED' };
    }

    const customerId = parseInt(opts.customerId, 10);
    const customerName = getCustomerName(customerId, opts.customerName);
    const amount = roundMoney(opts.amount);
    const balanceAfter = roundMoney(opts.balanceAfter);

    const group = findConvId(customerId);
    const needsGroup = !isGatewayProvider() && !isFallbackProvider();
    const content = group.convId || !needsGroup
      ? buildDebtMessage({ customerName, amount, balanceAfter, title: cfg.title })
      : null;

    return NotificationJobService.enqueueJob({
      customerId,
      customerName,
      transactionId: opts.transactionId ?? null,
      eventType: EVENT_TYPES.MANUAL_DEBT,
      content,
      amount,
      balanceBefore: roundMoney(opts.balanceBefore),
      balanceAfter,
      source: opts.source || null,
      provider: ProviderFactory.getProviderName(),
      /**
       * PHASE 2K — dữ liệu sự kiện (chỉ khi provider = beer_zalo_hub và
       * cờ `beerzalohub_events_enabled` đang BẬT).
       *
       * ⚠️ `transactionType` PHẢI được truyền — xem giải thích ở
       * `enqueuePaymentNotification`. Đường ghi nợ tay qua lệnh Zalo là
       * đường DUY NHẤT không tạo job trong transactional outbox, nên nó là
       * nơi dễ mất dữ liệu Phase 2K nhất.
       */
      ...(Phase2KWiring.buildPhase2kJobFields(opts, {
        transactionType: opts.transactionType || TRANSACTION_TYPES.MANUAL_DEBT,
        paymentMethod: opts.paymentMethod || null,
        phase2kEventType: opts.phase2kEventType || null
      }) || {}),
    });
  } catch (e) {
    logger.error('[DEBT_NOTIFY] enqueueManualDebtNotification error', { error: e.message });
    return { success: false, error: e.message };
  }
}

// ── Dispatch ─────────────────────────────────────────────────────────────────

/**
 * Gửi thông báo bất đồng bộ (fire-and-forget) — dùng trong luồng ghi bút toán.
 * KHÔNG bao giờ throw ra ngoài.
 *
 * @param {string} kind - 'payment' | 'manual_debt'
 * @param {object} payload
 */
function dispatch(kind, payload) {
  try {
    // Ưu tiên đường đi qua hàng đợi bền vững (outbox) — KHÔNG gọi provider
    // trực tiếp trong luồng thanh toán.
    const task =
      kind === 'manual_debt'
        ? Promise.resolve(enqueueManualDebtNotification(payload))
        : Promise.resolve(enqueuePaymentNotification(payload));

    Promise.resolve(task)
      .then((r) => {
        if (r && r.success === false) {
          logger.error('[DEBT_NOTIFY] Dispatch failed', { kind, error: r.error });
        }
      })
      .catch((err) => {
        logger.error('[DEBT_NOTIFY] Dispatch error', { kind, error: err.message });
      });
  } catch (e) {
    logger.error('[DEBT_NOTIFY] Dispatch sync error', { kind, error: e.message });
  }
}

/** Gửi thông báo "đã nhận tiền" (bất đồng bộ, không chặn nghiệp vụ). */
function notifyPaymentAsync(payload) {
  dispatch('payment', payload);
}

/** Gửi thông báo "ghi nợ tay" (bất đồng bộ, không chặn nghiệp vụ). */
function notifyManualDebtAsync(payload) {
  dispatch('manual_debt', payload);
}

// ── Lịch sử & thống kê ──────────────────────────────────────────────────────

/**
 * Lấy lịch sử thông báo (mới nhất trước).
 * @param {object} opts { limit, offset, status, customerId }
 */
function listHistory(opts = {}) {
  try {
    const limit = Math.min(parseInt(opts.limit, 10) || 100, 500);
    const offset = Math.max(parseInt(opts.offset, 10) || 0, 0);
    const where = [];
    const params = [];
    if (opts.status) {
      where.push('n.status = ?');
      params.push(String(opts.status));
    }
    if (opts.customerId) {
      where.push('n.customer_id = ?');
      params.push(parseInt(opts.customerId, 10));
    }
    const sql =
      `SELECT n.*, c.name AS customer_ref_name
         FROM debt_notifications n
         LEFT JOIN customers c ON c.id = n.customer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY n.id DESC LIMIT ? OFFSET ?`;
    const items = db.prepare(sql).all(...params, limit, offset);
    const total = db
      .prepare(
        `SELECT COUNT(*) AS c FROM debt_notifications n ${
          where.length ? 'WHERE ' + where.join(' AND ') : ''
        }`
      )
      .get(...params);
    return { items, total: total ? total.c : 0, limit, offset };
  } catch (e) {
    logger.error('[DEBT_NOTIFY] listHistory error', { error: e.message });
    return { items: [], total: 0, limit: 0, offset: 0 };
  }
}

/**
 * Tính số dư công nợ hiện tại của khách (từ ledger).
 *
 * ⚠️ Cục bộ thay vì require `DebtLedgerService` để tránh phụ thuộc vòng
 *    (`DebtLedgerService` ← `DebtSepayService` ← `DebtNotifyService`).
 *    Logic giống hệt `DebtLedgerService.computeBalance()`.
 *
 * @param {number} customerId
 * @returns {number} số dư (>0 = còn nợ, <0 = khách đang có dư)
 */
function computeBalance(customerId) {
  try {
    const row = db
      .prepare(
        `SELECT COALESCE(
                  SUM(CASE WHEN direction = 'INCREASE' THEN amount ELSE -amount END),
                  0
                ) AS balance
           FROM debt_transactions
          WHERE customer_id = ?`
      )
      .get(customerId);
    return roundMoney(row ? row.balance : 0);
  } catch (e) {
    logger.error('[DEBT_NOTIFY] computeBalance error', { error: e.message });
    return 0;
  }
}

/**
 * QUÉT các giao dịch đã gạch nợ nhưng CHƯA có log thông báo.
 *
 * ⚠️ NGUYÊN TẮC: KHÔNG BAO GIỜ tự động gửi tin vào nhóm Zalo của khách.
 *    Hàm này CHỈ ĐỌC & LIỆT KÊ danh sách giao dịch bị thiếu thông báo.
 *    Việc gửi thật phải do nhân viên bấm nút & xác nhận rõ ràng.
 *
 * ⚠️ VÌ SAO CẦN?
 *  Thông báo Zalo được gửi bất đồng bộ (`notifyPaymentAsync`) → fire-and-forget.
 *  Nếu tiến trình bị kết thúc trước khi promise hoàn tất (VD: chạy script
 *  CLI gạch nợ rồi `process.exit()`, hoặc server restart giữa chừng) → thông
 *  báo bị MẤT im lặng, khách không nhận được tin.
 *
 * @param {object} [opts] { limit, lookbackDays }
 * @returns {{scanned:number, items:Array}} danh sách giao dịch thiếu thông báo
 */
function listMissingNotifications(opts = {}) {
  const limit = Math.min(parseInt(opts.limit, 10) || 50, 200);
  const lookbackDays = Math.min(parseInt(opts.lookbackDays, 10) || 7, 60);

  let rows = [];
  try {
    rows = db
      .prepare(
        `SELECT t.id AS tx_id, t.customer_id, t.transfer_amount, t.applied_amount,
                t.credit_amount, t.transaction_date, t.sepay_id,
                t.debt_transaction_id,
                c.name AS customer_name,
                (SELECT g.group_name FROM debt_customer_groups g
                  WHERE g.customer_id = c.id AND g.platform = 'zalo_personal'
                    AND g.status = 'active' ORDER BY g.id DESC LIMIT 1) AS group_name
           FROM sepay_transactions t
           JOIN customers c ON c.id = t.customer_id
          WHERE t.status = 'matched'
            AND t.transfer_type = 'in'
            AND t.applied_amount > 0
            AND t.debt_transaction_id IS NOT NULL
            AND t.transaction_date >= datetime('now', ?)
            AND NOT EXISTS (
              SELECT 1 FROM debt_notifications n
               WHERE n.transaction_id = t.debt_transaction_id
                 AND n.event_type = ?
            )
          ORDER BY t.id DESC
          LIMIT ?`
      )
      .all(`-${lookbackDays} days`, EVENT_TYPES.PAYMENT, limit);
  } catch (e) {
    logger.error('[DEBT_NOTIFY] listMissingNotifications scan error', {
      error: e.message,
    });
    return { scanned: 0, items: [], error: e.message };
  }

  const items = rows.map((row) => {
    const balanceAfter = computeBalance(row.customer_id);
    const balanceBefore = roundMoney(balanceAfter + roundMoney(row.applied_amount));
    return {
      txId: row.tx_id,
      debtTransactionId: row.debt_transaction_id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      groupName: row.group_name || null,
      amount: roundMoney(row.transfer_amount),
      applied: roundMoney(row.applied_amount),
      credit: roundMoney(row.credit_amount),
      balanceBefore,
      balanceAfter,
      transactionDate: row.transaction_date,
    };
  });

  return { scanned: items.length, items };
}

/**
 * Gửi thông báo cho MỘT giao dịch cụ thể (được nhân viên xác nhận).
 *
 * ⚠️ KHÔNG tự động — chỉ gọi khi admin bấm nút "Gửi lại" cho từng mục.
 *
 * @param {number} txId - id của `sepay_transactions`
 */
async function resendNotificationForTx(txId) {
  const id = parseInt(txId, 10);
  if (!id || Number.isNaN(id)) {
    return { success: false, error: 'txId không hợp lệ' };
  }

  let row = null;
  try {
    row = db
      .prepare(
        `SELECT t.id AS tx_id, t.customer_id, t.transfer_amount, t.applied_amount,
                t.credit_amount, t.debt_transaction_id, t.transaction_date,
                c.name AS customer_name
           FROM sepay_transactions t
           JOIN customers c ON c.id = t.customer_id
          WHERE t.id = ?`
      )
      .get(id);
  } catch (e) {
    return { success: false, error: e.message };
  }

  if (!row) return { success: false, error: 'Không tìm thấy giao dịch' };

  const balanceAfter = computeBalance(row.customer_id);
  const balanceBefore = roundMoney(balanceAfter + roundMoney(row.applied_amount));

  const out = await notifyPayment({
    customerId: row.customer_id,
    customerName: row.customer_name,
    amount: roundMoney(row.transfer_amount),
    applied: roundMoney(row.applied_amount),
    credit: roundMoney(row.credit_amount),
    balanceBefore,
    balanceAfter,
    source: 'SEPAY',
    transactionId: row.debt_transaction_id,
  });

  return {
  success: out.status === STATUS.SENT,
    status: out.status,
    error: out.error || null,
    customerId: row.customer_id,
    customerName: row.customer_name,
  };
}

/** Thống kê nhanh (để hiển thị KPI trên UI). */
function getSummary() {
  try {
    const row = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
           SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
         FROM debt_notifications`
      )
      .get();
    return {
      total: row?.total || 0,
      sent: row?.sent || 0,
      failed: row?.failed || 0,
      skipped: row?.skipped || 0,
    };
  } catch (e) {
    logger.error('[DEBT_NOTIFY] getSummary error', { error: e.message });
    return { total: 0, sent: 0, failed: 0, skipped: 0 };
  }
}

module.exports = {
  CHANNEL,
  EVENT_TYPES,
  STATUS,
  isGatewayProvider,
  isNotifyEnabled,
  buildPaymentMessage,
  buildDebtMessage,
  notifyPayment,
  notifyManualDebt,
  notifyPaymentAsync,
  notifyManualDebtAsync,
  enqueuePaymentNotification,
  enqueueManualDebtNotification,
  buildPaymentNotificationPayload,
  listMissingNotifications,
  resendNotificationForTx,
  findConvId,
  listHistory,
  getSummary,
};
