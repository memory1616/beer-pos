/**
 * API — Báo cáo đối soát & sức khoẻ hệ thống (CHỈ ĐỌC)
 * ─────────────────────────────────────────────────────────────────────────────
 * Mount tại /api/health-reports — CHỈ ADMIN.
 *
 * NGUYÊN TẮC CỨNG: mọi endpoint trong file này CHỈ SELECT / đọc file.
 * Không INSERT / UPDATE / DELETE / migration / sửa dữ liệu lịch sử.
 * 60 đơn `type='sale'` thiếu `sale_items` và 97 `debt_notification_jobs` mồ côi
 * được coi là DỮ LIỆU ĐÚNG → chỉ liệt kê để đối soát, KHÔNG "sửa", KHÔNG "dọn".
 *
 * Endpoints:
 *  GET /operations-overview    — tổng quan vận hành hôm nay (chỉ đọc)
 *  GET /orphans               — báo cáo đơn thiếu sale_items + job mồ côi
 *  GET /backup-integrity      — kiểm tra bản backup gần nhất (SHA-256 sidecar)
 *  GET /security-status       — trạng thái các finding bảo mật còn mở
 *  GET /driver-payroll        — tổng hợp chấm công / tạm ứng / tiền mặt / lương
 *  GET /stock-balance         — đối chiếu nhập–xuất–tồn bia & vỏ theo ngày
 *  GET /sale-edit-preview     — xem trước thay đổi khuyến mãi khi sửa đơn
 */

'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const router = express.Router();
const db = require('../../database');
const logger = require('../../src/utils/logger');
const { requireAdmin } = require('./admin');
const { BACKUP_DIR, isAllowedBackupName, resolveBackupFile } = require('../../middleware/backup-guard');
const {
  mergeImmediateGifts,
  resolveProduct,
  PromotionService,
  RewardEngine,
} = require('./sale-handlers/shared');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LIMIT = 200;

function clampLimit(raw, fallback = 100) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(MAX_LIMIT, n);
}

function clampOffset(raw) {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(100000, n) : 0;
}

function normalizeDate(raw, fallback) {
  if (!raw) return fallback;
  const s = String(raw).trim().slice(0, 10);
  return DATE_RE.test(s) ? s : null;
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function hasTable(name) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
}

/**
 * Phân loại ngày từ cột TEXT có thể là 'YYYY-MM-DD' hoặc ISO timestamp.
 * Dùng substr(..., 1, 10) để không phụ thuộc timezone của SQLite date().
 */
function dayExpr(col) {
  return `substr(${col}, 1, 10)`;
}

// ═══════════════════════════════════════════════════════════════════════════
// TỔNG QUAN VẬN HÀNH — một cái nhìn nhanh, CHỈ ĐỌC
// ═══════════════════════════════════════════════════════════════════════════
function countOrZero(sql, params = []) {
  try {
    return Number(db.prepare(sql).get(...params).c) || 0;
  } catch (_) {
    return null;
  }
}

function safeServiceHealth() {
  try {
    const hub = require('../../src/services/notify/provider/BeerZaloHubClient');
    return hub.health().then((r) => ({
      status: r && r.success ? 'ok' : 'warn',
      statusText: r && r.success ? 'Kết nối được' : 'Không kết nối được',
      detail: r && r.error ? String(r.error).slice(0, 160) : null,
    })).catch((e) => ({
      status: 'warn',
      statusText: 'Không kiểm tra được',
      detail: String(e && e.message || '').slice(0, 160),
    }));
  } catch (e) {
    return Promise.resolve({
      status: 'warn',
      statusText: 'Không kiểm tra được',
      detail: String(e && e.message || '').slice(0, 160),
    });
  }
}

function latestBackupSummary() {
  try {
    const files = fs.readdirSync(BACKUP_DIR)
      .filter((f) => (f.endsWith('.db') || f.endsWith('.sqlite')) && isAllowedBackupName(f))
      .map((f) => {
        const fp = resolveBackupFile(f);
        if (!fp) return null;
        try { return { name: f, mtime: fs.statSync(fp).mtimeMs }; } catch (_) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
    if (!files.length) return { status: 'warn', statusText: 'Chưa có bản backup', name: null, modifiedAt: null };
    const v = verifyBackupFile(resolveBackupFile(files[0].name), files[0].name);
    return {
      status: v.status === 'ok' ? 'ok' : v.status === 'warn' ? 'warn' : 'danger',
      statusText: v.statusText,
      name: files[0].name,
      modifiedAt: new Date(files[0].mtime).toISOString(),
    };
  } catch (e) {
    return { status: 'warn', statusText: 'Không đọc được thư mục backup', detail: String(e.message || '').slice(0, 160) };
  }
}

router.get('/operations-overview', requireAdmin, async (req, res) => {
  try {
    const date = normalizeDate(req.query.date, db.getBusinessDateStr());
    if (!date) return res.status(400).json({ error: 'Ngày không hợp lệ (YYYY-MM-DD)' });

    const hubHealth = await safeServiceHealth();
    const backup = latestBackupSummary();

    const salesToday = countOrZero(
      "SELECT COUNT(*) AS c FROM sales WHERE type = 'sale' AND deleted = 0 AND substr(date, 1, 10) = ?",
      [date]
    );
    const deliveriesPending = countOrZero(
      "SELECT COUNT(*) AS c FROM delivery_records WHERE status = 'PENDING' AND substr(scheduled_date, 1, 10) = ?",
      [date]
    );
    const deliveriesUnreconciled = countOrZero(
      "SELECT COUNT(*) AS c FROM delivery_records WHERE reconciled_at IS NULL OR reconciled_at = ''"
    );
    const notifyFailed = countOrZero(
      "SELECT COUNT(*) AS c FROM debt_notification_jobs WHERE status = 'failed' AND substr(created_at, 1, 10) = ?",
      [date]
    );
    const notifyPending = countOrZero(
      "SELECT COUNT(*) AS c FROM debt_notification_jobs WHERE status IN ('pending', 'queued')"
    );
    const sepayManual = countOrZero(
      "SELECT COUNT(*) AS c FROM sepay_transactions WHERE status = 'manual' AND substr(created_at, 1, 10) = ?",
      [date]
    );
    const syncPending = countOrZero(
      "SELECT COUNT(*) AS c FROM sync_queue WHERE synced_at IS NULL AND status IN ('pending', 'failed', 'processing')"
    );
    let cashCollected = null;
    try {
      const DriverCashService = require('../../src/services/DriverCashService');
      const overview = DriverCashService.getAdminDailyOverview(date);
      cashCollected = roundMoney((overview && overview.totalAmount) || 0);
    } catch (_) {
      cashCollected = null;
    }

    const attention = [];
    const add = (level, title, detail, tab, label) => {
      attention.push({ level, title, detail, tab, label });
    };
    if (backup.status === 'danger' || backup.status === 'warn') {
      add(backup.status === 'danger' ? 'danger' : 'warn',
        'Bản backup cần kiểm tra', backup.statusText || 'Không rõ trạng thái', 'backup', 'Xem backup');
    }
    if (hubHealth.status !== 'ok') {
      add('warn', 'BeerZaloHub chưa kết nối được', hubHealth.detail || hubHealth.statusText, 'security', 'XemFinding');
    }
    if (deliveriesUnreconciled > 0) {
      add('warn', 'Phiếu giao chưa đối soát', `${num2(deliveriesUnreconciled)} phiếu còn mở`, 'stock', 'Xem chi tiết');
    }
    if (sepayManual > 0) {
      add('warn', 'Giao dịch Sepay chờ duyệt tay', `${num2(sepayManual)} giao dịch ngày ${date}`, 'orphans', 'Xem đối soát');
    }
    if (notifyFailed > 0) {
      add('danger', 'Job thông báo thất bại', `${num2(notifyFailed)} job trong ngày ${date}`, 'orphans', 'Xem job');
    }
    if (syncPending > 0) {
      add('warn', 'Hàng đợi đồng bộ còn chờ', `${num2(syncPending)} mục trên server`, 'deadletter', 'Xem dead-letter');
    }

    res.json({
      success: true,
      readOnly: true,
      date,
      services: {
        app: { status: 'ok', statusText: 'Đang chạy' },
        beerZaloHub: hubHealth,
      },
      sales: { salesToday, deliveriesPending, deliveriesUnreconciled },
      payments: { sepayManual, cashCollected },
      notifications: { failed: notifyFailed, pending: notifyPending },
      sync: { pending: syncPending },
      backup,
      attention,
    });
  } catch (err) {
    logger.error('[health-reports/operations-overview] error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi tổng quan vận hành' });
  }
});

function num2(n) {
  return new Intl.NumberFormat('vi-VN').format(Number(n) || 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// MỤC 1 — Báo cáo chỉ đọc dữ liệu lịch sử treo (KHÔNG sửa)
// ═══════════════════════════════════════════════════════════════════════════
router.get('/orphans', requireAdmin, (req, res) => {
  try {
    const limit = clampLimit(req.query.limit, 100);
    const offset = clampOffset(req.query.offset);
    const from = normalizeDate(req.query.from, null);
    const to = normalizeDate(req.query.to, null);

    const saleWhere = ["s.type = 'sale'"];
    const saleParams = [];
    if (from) {
      saleWhere.push(`${dayExpr('s.date')} >= ?`);
      saleParams.push(from);
    }
    if (to) {
      saleWhere.push(`${dayExpr('s.date')} <= ?`);
      saleParams.push(to);
    }
    const whereSql = saleWhere.join(' AND ');

    const missingItemsTotal = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sales s
         WHERE ${whereSql}
           AND NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id)`
      )
      .get(...saleParams).cnt;

    const missingItems = db
      .prepare(
        `SELECT s.id, s.date, s.total, s.profit, s.deliver_kegs, s.return_kegs,
                s.customer_id, c.name AS customer_name, s.note, s.status, s.archived,
                s.promo_type, s.reward_liters_used
         FROM sales s
         LEFT JOIN customers c ON c.id = s.customer_id
         WHERE ${whereSql}
           AND NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id)
         ORDER BY date(s.date) DESC, s.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...saleParams, limit, offset);

    const itemlessByMonth = db
      .prepare(
        `SELECT substr(s.date, 1, 7) AS month, COUNT(*) AS cnt
         FROM sales s
         WHERE ${whereSql}
           AND NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id)
         GROUP BY substr(s.date, 1, 7)
         ORDER BY month DESC`
      )
      .all(...saleParams);

    const jobWhere = ['j.transaction_id IS NOT NULL'];
    const jobParams = [];
    if (from) {
      jobWhere.push(`${dayExpr('j.created_at')} >= ?`);
      jobParams.push(from);
    }
    if (to) {
      jobWhere.push(`${dayExpr('j.created_at')} <= ?`);
      jobParams.push(to);
    }
    const jobWhereSql = jobWhere.join(' AND ');
    const orphanJoin = `LEFT JOIN debt_transactions dt ON dt.id = j.transaction_id`;

    const orphanJobsTotal = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM debt_notification_jobs j
         ${orphanJoin}
         WHERE ${jobWhereSql} AND dt.id IS NULL`
      )
      .get(...jobParams).cnt;

    const orphanJobs = db
      .prepare(
        `SELECT j.id, j.transaction_id, j.customer_id, j.customer_name,
                j.event_type, j.amount, j.status, j.attempts, j.last_error,
                j.idempotency_key, j.created_at, j.updated_at, j.sent_at
         FROM debt_notification_jobs j
         ${orphanJoin}
         WHERE ${jobWhereSql} AND dt.id IS NULL
         ORDER BY j.created_at DESC, j.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...jobParams, limit, offset);

    const orphanJobsByStatus = db
      .prepare(
        `SELECT j.status, COUNT(*) AS cnt
         FROM debt_notification_jobs j
         ${orphanJoin}
         WHERE ${jobWhereSql} AND dt.id IS NULL
         GROUP BY j.status
         ORDER BY cnt DESC`
      )
      .all(...jobParams);

    res.json({
      success: true,
      readOnly: true,
      disposition: '观察中 / 未决定处理 — 不修改、不删除任何现有记录',
      filters: { from: from || null, to: to || null, limit, offset },
      missingSaleItems: {
        total: missingItemsTotal,
        byMonth: itemlessByMonth,
        rows: missingItems,
      },
      orphanDebtNotificationJobs: {
        total: orphanJobsTotal,
        byStatus: orphanJobsByStatus,
        rows: orphanJobs,
      },
    });
  } catch (err) {
    logger.error('[health-reports/orphans] error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi đọc báo cáo đối soát' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MỤC 5 — Kiểm tra toàn vẹn bản backup gần nhất (CHỈ ĐỌC)
// ═══════════════════════════════════════════════════════════════════════════
function verifyBackupFile(filePath, filename) {
  const stat = fs.statSync(filePath);
  const sidecars = [filePath + '.sha256', filePath.replace(/\.(db|sqlite)$/i, '') + '.sha256'];
  let sidecar = null;
  let expectedHash = null;
  let sidecarHashMatch = null;
  for (const candidate of sidecars) {
    if (candidate !== filePath && fs.existsSync(candidate)) {
      sidecar = path.basename(candidate);
      const raw = fs.readFileSync(candidate, 'utf8').trim();
      const m = raw.match(/^([a-fA-F0-9]{64})/);
      expectedHash = m ? m[1].toLowerCase() : null;
      break;
    }
  }

  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  let n;
  try {
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  const actualHash = hash.digest('hex');
  if (expectedHash) sidecarHashMatch = expectedHash === actualHash;

  // Kiểm tra cấu trúc SQLite ở chế độ CHỈ ĐỌC: đọc header + fortune của bảng
  // bằng better-sqlite3 readonly, không tạo -wal/-shm, không sửa file.
  let sqliteCheck = { ok: false, reason: '' };
  let tableCount = null;
  try {
    const header = Buffer.alloc(100);
    const fd2 = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd2, header, 0, 100, 0);
    } finally {
      fs.closeSync(fd2);
    }
    const validHeader = header.subarray(0, 16).toString('ascii') === 'SQLite format 3\u0000';
    if (!validHeader) {
      sqliteCheck = { ok: false, reason: 'Header SQLite không hợp lệ' };
    } else {
      const Probe = require('better-sqlite3');
      const probe = new Probe(filePath, { readonly: true, fileMustExist: true });
      try {
        const integrity = probe.prepare('PRAGMA integrity_check(1)').get();
        tableCount = probe
          .prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table'")
          .get().cnt;
        sqliteCheck = {
          ok: integrity && String(integrity.integrity_check || '').toLowerCase() === 'ok',
          reason: integrity ? String(integrity.integrity_check) : 'Không đọc được integrity_check',
        };
      } finally {
        probe.close();
      }
    }
  } catch (e) {
    sqliteCheck = { ok: false, reason: e.message };
  }

  let status = 'ok';
  let statusText = 'Toàn vẹn';
  if (!sqliteCheck.ok) {
    status = 'danger';
    statusText = 'File SQLite lỗi';
  } else if (sidecarHashMatch === false) {
    status = 'danger';
    statusText = 'Không khớp SHA-256 sidecar';
  } else if (!sidecar) {
    status = 'warn';
    statusText = 'Không có sidecar SHA-256';
  }

  return {
    name: filename,
    sizeBytes: stat.size,
    sizeLabel: stat.size >= 1024 * 1024
      ? (stat.size / 1024 / 1024).toFixed(2) + ' MB'
      : (stat.size / 1024).toFixed(1) + ' KB',
    modifiedAt: stat.mtime.toISOString(),
    tableCount,
    sidecar,
    expectedHash,
    actualHash,
    sidecarHashMatch,
    sqliteCheck,
    status,
    statusText,
  };
}

router.get('/backup-integrity', requireAdmin, (req, res) => {
  try {
    const files = fs.readdirSync(BACKUP_DIR)
      .filter((f) => (f.endsWith('.db') || f.endsWith('.sqlite')) && isAllowedBackupName(f))
      .map((f) => {
        const fp = resolveBackupFile(f);
        if (!fp) return null;
        try {
          return { name: f, mtime: fs.statSync(fp).mtimeMs };
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);

    if (files.length === 0) {
      return res.json({ success: true, hasBackup: false, message: 'Chưa có bản backup nào trong thư mục backup.' });
    }

    const requested = req.query.file ? String(req.query.file) : null;
    const targetName = requested && files.some((f) => f.name === requested) ? requested : files[0].name;
    const targetPath = resolveBackupFile(targetName);
    if (!targetPath) return res.status(400).json({ error: 'Tên file backup không hợp lệ' });

    const latest = verifyBackupFile(targetPath, targetName);
    res.json({
      success: true,
      readOnly: true,
      hasBackup: true,
      totalBackups: files.length,
      availableFiles: files.slice(0, 10).map((f) => f.name),
      latest,
    });
  } catch (err) {
    logger.error('[health-reports/backup-integrity] error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi kiểm tra bản backup' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MỤC 6 — Trạng thái các finding bảo mật còn mở (CHỈ ĐỌC)
// ═══════════════════════════════════════════════════════════════════════════
router.get('/security-status', requireAdmin, (req, res) => {
  try {
    const csp = require('../../src/http/cspDirectives');
    const unsafeInline = ['scriptSrc', 'scriptSrcAttr', 'styleSrc', 'styleSrcElem'].some((k) =>
      (csp[k] || []).includes("'unsafe-inline'")
    );
    const nginxProposedPath = path.join(
      __dirname,
      '../../deploy/nginx/proposed/beerpos-public-api-block.proposed.conf'
    );

    // Đọc cấu hình Nginx HIỆN TẠI trên máy (nếu có) để báo cáo trạng thái thực,
    // KHÔNG sửa file, KHÔNG reload nginx.
    const nginxConfPath = path.join(__dirname, '../../deploy/nginx/beerpos.conf');
    let nginxApiBlocked = false;
    let nginxReadError = null;
    try {
      const conf = fs.readFileSync(nginxConfPath, 'utf8');
      nginxApiBlocked = /location\s+\^~\s+\/api\//.test(conf);
    } catch (e) {
      nginxReadError = e.message;
    }

    const findings = [
      {
        id: 'BP-SEC-06',
        title: 'Nginx public domain proxy toàn bộ /api/*',
        severity: 'P2',
        status: nginxApiBlocked ? 'CLOSED' : 'OPEN',
        evidence: nginxReadError
          ? `Không đọc được cấu hình Nginx repo: ${nginxReadError}`
          : nginxApiBlocked
            ? 'deploy/nginx/beerpos.conf đã có location ^~ /api/'
            : 'deploy/nginx/beerpos.conf chưa chặn /api/ trên domain public',
        nextStep: 'Duyệt deploy/nginx/proposed/ rồi nginx -t && systemctl reload nginx (không tự áp).',
        proposedConfig: fs.existsSync(nginxProposedPath)
          ? 'deploy/nginx/proposed/beerpos-public-api-block.proposed.conf'
          : null,
      },
      {
        id: 'BP-SEC-08',
        title: 'CSP cho phép unsafe-inline (script/style)',
        severity: 'P3',
        status: unsafeInline ? 'OPEN' : 'CLOSED',
        evidence: unsafeInline
          ? 'Helmet CSP đang bật scriptSrc/scriptSrcAttr/styleSrc unsafe-inline (nhiều view dùng inline script/style).'
          : 'Không phát hiện unsafe-inline trong CSP hiện tại.',
        nextStep: 'Rà soát inline script/style trên từng view trước khi siết CSP; không siết đột ngột.',
      },
      {
        id: 'BP-SEC-09',
        title: 'Chấp nhận ?token= trong query string',
        severity: 'P3',
        status: 'CLOSED',
        evidence: 'Đã gỡ req.query.token khỏi middleware/auth.js, middleware/permissions.js và routes/login.js (2026-12-30). Socket.IO handshake vẫn giữ query token riêng ở src/socket/socketAuth.js.',
        nextStep: 'Không áp lại cho HTTP. Token chỉ qua Authorization header hoặc cookie httpOnly.',
      },
      {
        id: 'BP-DEP-02',
        title: 'File .env.production từng nằm trong git',
        severity: 'P2',
        status: 'OPEN',
        evidence: 'Cần xoá khỏi lịch sử git + rotate secret nếu từng lộ (xem FULL_SYSTEM_AUDIT_BEERPOS.md).',
        nextStep: 'Kiểm tra lịch sử git / secret rotation theo runbook bảo mật.',
      },
    ];

    const openCount = findings.filter((f) => f.status === 'OPEN').length;
    res.json({
      success: true,
      readOnly: true,
      csp: { unsafeInline },
      openCount,
      findings,
    });
  } catch (err) {
    logger.error('[health-reports/security-status] error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi đọc trạng thái bảo mật' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MỤC 7 — Bảng tổng hợp chấm công / tạm ứng / tiền mặt / lương (CHỈ ĐỌC)
// ═══════════════════════════════════════════════════════════════════════════
router.get('/driver-payroll', requireAdmin, (req, res) => {
  try {
    const now = new Date();
    const y = parseInt(req.query.year, 10) || now.getFullYear();
    const m = parseInt(req.query.month, 10) || now.getMonth() + 1;
    if (y < 2000 || y > 2100 || m < 1 || m > 12) {
      return res.status(400).json({ error: 'Kỳ báo cáo không hợp lệ' });
    }
    const date = normalizeDate(req.query.date, db.getBusinessDateStr());
    if (!date) return res.status(400).json({ error: 'Ngày không hợp lệ (YYYY-MM-DD)' });
    const monthStr = `${y}-${String(m).padStart(2, '0')}`;

    const DriverStaffService = require('../../src/services/DriverStaffService');
    const DriverAttendanceService = require('../../src/services/DriverAttendanceService');
    const DriverCashService = require('../../src/services/DriverCashService');
    const DriverCollectionReportService = require('../../src/services/DriverCollectionReportService');

    const salaryRows = DriverStaffService.getMonthlySalarySummary(y, m);
    const attendanceRows = DriverAttendanceService.getMonthSummary(y, m);
    const cashOverview = DriverCashService.getAdminDailyOverview(date);
    const collectionReport = DriverCollectionReportService.getReport({ date });

    const attendanceByUsername = new Map(
      (attendanceRows || []).map((a) => [String(a.username || '').toLowerCase(), a])
    );
    const cashByUsername = new Map(
      ((cashOverview && cashOverview.drivers) || []).map((c) => [String(c.driverUsername || '').toLowerCase(), c])
    );
    const collectionByUsername = new Map(
      ((collectionReport && collectionReport.rows) || []).map((c) => [String(c.username || '').toLowerCase(), c])
    );

    const rows = (salaryRows || []).map((s) => {
      const key = String(s.username || '').toLowerCase();
      const att = attendanceByUsername.get(key);
      const cash = cashByUsername.get(key);
      const coll = collectionByUsername.get(key);
      const advanceTotal = roundMoney(s.advanceTotal || 0);
      const netEstimate = roundMoney((s.netTotal || s.total || 0) - advanceTotal);
      return {
        driverId: s.driverId,
        username: s.username,
        fullName: s.fullName,
        active: !!s.active,
        // Chấm công tháng
        attendanceCount: att ? att.count : (s.workDays || 0),
        attendanceDates: att ? (att.workDates || []) : (s.attendanceDates || []),
        workDays: s.workDays,
        standardWorkDays: s.standardWorkDays,
        // Lương & tạm ứng tháng
        baseSalary: roundMoney(s.effectiveBase || s.baseSalary || 0),
        proratedBase: roundMoney(s.proratedBase || 0),
        bonus: roundMoney(s.bonus || 0),
        deduction: roundMoney(s.deduction || 0),
        grossTotal: roundMoney(s.grossTotal || s.total || 0),
        advanceTotal,
        netEstimate,
        salaryStatus: s.status || 'draft',
        paidAt: s.paidAt || null,
        // Tiền mặt / vỏ thu ngày
        cashCollected: roundMoney((cash && cash.totalAmount) || (coll && coll.cashCollected) || 0),
        cashCollectionCount: (cash && cash.collectionCount) || (coll && coll.cashCount) || 0,
        kegsCollected: (coll && coll.kegsCollected) || 0,
      };
    });

    const totals = rows.reduce(
      (acc, r) => {
        acc.grossTotal += r.grossTotal;
        acc.advanceTotal += r.advanceTotal;
        acc.netEstimate += r.netEstimate;
        acc.cashCollected += r.cashCollected;
        acc.attendanceCount += r.attendanceCount;
        return acc;
      },
      { grossTotal: 0, advanceTotal: 0, netEstimate: 0, cashCollected: 0, attendanceCount: 0 }
    );
    Object.keys(totals).forEach((k) => { totals[k] = roundMoney(totals[k]); });

    res.json({
      success: true,
      readOnly: true,
      period: { year: y, month: m, monthStr, date },
      totals,
      rows,
      cashOverview: cashOverview && cashOverview.success ? cashOverview : null,
    });
  } catch (err) {
    logger.error('[health-reports/driver-payroll] error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi tổng hợp bảng lương tài xế' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MỤC 8 — Đối chiếu nhập–xuất–tồn bia & vỏ theo ngày (CHỈ ĐỌC)
// ═══════════════════════════════════════════════════════════════════════════
router.get('/stock-balance', requireAdmin, (req, res) => {
  try {
    const from = normalizeDate(req.query.from, db.getBusinessDateStr());
    const to = normalizeDate(req.query.to, from);
    if (!from || !to) return res.status(400).json({ error: 'Khoảng ngày không hợp lệ (YYYY-MM-DD)' });
    if (from > to) return res.status(400).json({ error: 'Từ ngày phải trước đến ngày' });

    // Tồn đầu = tồn hiện tại - (nhập - xuất) trong khoảng [from, to]
    // (chỉ đọc products.stock, KHÔNG đụng tồn kho thực).
    const importExpr = 'COALESCE(SUM(CASE WHEN pal.type = \'import\' THEN pal.quantity ELSE 0 END), 0)';
    const exportExpr = 'COALESCE(SUM(CASE WHEN pal.type = \'export\' THEN -pal.quantity ELSE 0 END), 0)';
    const adjustExpr = 'COALESCE(SUM(CASE WHEN pal.type IN (\'adjust\',\'restore\') THEN pal.quantity ELSE 0 END), 0)';
    const periodExpr = `substr(pal.created_at, 1, 10) >= ? AND substr(pal.created_at, 1, 10) <= ?`;

    const products = db
      .prepare(
        `SELECT p.id, p.name, p.type, p.stock AS currentStock,
                ${importExpr} AS imported,
                ${exportExpr} AS exported,
                ${adjustExpr} AS adjusted
         FROM products p
         LEFT JOIN product_audit_log pal
           ON pal.product_id = p.id AND ${periodExpr}
         WHERE p.archived = 0
         GROUP BY p.id
         ORDER BY p.name`
      )
      .all(from, to);

    const rows = products.map((p) => {
      const imported = Number(p.imported) || 0;
      const exported = Number(p.exported) || 0;
      const adjusted = Number(p.adjusted) || 0;
      const opening = roundMoney((Number(p.currentStock) || 0) - imported + exported - adjusted);
      const closing = roundMoney(opening + imported - exported + adjusted);
      return {
        productId: p.id,
        name: p.name,
        type: p.type,
        opening,
        imported,
        exported,
        adjusted,
        closing,
        currentStock: Number(p.currentStock) || 0,
        delta: roundMoney(closing - (Number(p.currentStock) || 0)),
      };
    });

    // Vỏ: tổng hợp từ keg_transactions_log trong khoảng (chỉ đọc)
    const kegRows = hasTable('keg_transactions_log')
      ? db
          .prepare(
            `SELECT type, COALESCE(SUM(quantity), 0) AS qty, COUNT(*) AS cnt
             FROM keg_transactions_log
             WHERE substr(date, 1, 10) >= ? AND substr(date, 1, 10) <= ?
             GROUP BY type
             ORDER BY qty DESC`
          )
          .all(from, to)
      : [];

    const kegStats = hasTable('keg_stats')
      ? db.prepare('SELECT inventory, empty_collected, customer_holding, lost FROM keg_stats WHERE id = 1').get()
      : null;

    const daily = db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day,
                COALESCE(SUM(CASE WHEN type = 'import' THEN quantity ELSE 0 END), 0) AS imported,
                COALESCE(SUM(CASE WHEN type = 'export' THEN -quantity ELSE 0 END), 0) AS exported
         FROM product_audit_log
         WHERE substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
         GROUP BY substr(created_at, 1, 10)
         ORDER BY day DESC`
      )
      .all(from, to);

    const summary = rows.reduce(
      (acc, r) => {
        acc.opening += r.opening;
        acc.imported += r.imported;
        acc.exported += r.exported;
        acc.adjusted += r.adjusted;
        acc.closing += r.closing;
        return acc;
      },
      { opening: 0, imported: 0, exported: 0, adjusted: 0, closing: 0 }
    );
    Object.keys(summary).forEach((k) => { summary[k] = roundMoney(summary[k]); });

    res.json({
      success: true,
      readOnly: true,
      period: { from, to },
      summary,
      rows,
      daily,
      keg: {
        movements: kegRows,
        currentStats: kegStats || null,
      },
      note: 'Tồn đầu được suy từ tồn hiện tại và nhật ký product_audit_log (không đụng số liệu tồn kho).',
    });
  } catch (err) {
    logger.error('[health-reports/stock-balance] error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi đối chiếu tồn kho' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MỤC 2 — Xem trước thay đổi khuyến mãi khi sửa đơn (CHỈ ĐỌC, dùng SSOT)
// ═══════════════════════════════════════════════════════════════════════════
router.post('/sale-edit-preview', requireAdmin, (req, res) => {
  try {
    const saleId = parseInt(req.body?.saleId, 10);
    if (!saleId) return res.status(400).json({ error: 'Thiếu mã đơn hàng' });

    const currentSale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!currentSale) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });

    const locked =
      currentSale.promo_type === 'MONTHLY_BONUS' ||
      currentSale.promo_type === 'NEW_SHOP_BONUS' ||
      (currentSale.reward_liters_used || 0) > 0 ||
      (currentSale.note && /Trả\s+(thưởng sản lượng|Thưởng quán mới)\s+tháng\s+\d+\/\d+/i.test(currentSale.note));

    const effectiveCustomerId =
      req.body?.customerId != null
        ? (parseInt(req.body.customerId, 10) || null)
        : (currentSale.customer_id || null);

    // Dựng danh sách dòng từ payload giống hệt modal sửa đơn.
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    let preparedItems = rawItems
      .filter((it) => Number(it.quantity) > 0)
      .map((it) => {
        const product = resolveProduct(it.productId);
        if (!product) return null;
        return {
          productId: product.id,
          productSlug: product.slug,
          productName: product.name,
          type: product.type || 'keg',
          cost_price: product.cost_price || 0,
          quantity: Number(it.quantity) || 0,
          price: Number(it.price) || 0,
        };
      })
      .filter(Boolean);

    if (preparedItems.length === 0) {
      // Chưa gửi dòng mới → dùng dòng hiện tại của đơn để xem trước.
      preparedItems = db
        .prepare(
          `SELECT si.product_id AS productId, si.product_slug AS productSlug,
                  p.name AS productName, p.type, p.cost_price,
                  si.quantity, si.price, si.paid_quantity, si.reward_quantity, si.reward_source
           FROM sale_items si
           LEFT JOIN products p ON p.id = si.product_id
           WHERE si.sale_id = ?`
        )
        .all(saleId)
        .map((it) => ({
          ...it,
          productId: it.productId,
          type: it.type || 'keg',
          cost_price: it.cost_price || 0,
        }));
    }

    const oldRewardLines = preparedItems
      .filter((it) => Number(it.reward_quantity) > 0 || it.reward_source != null)
      .map((it) => ({
        productId: it.productId,
        productName: it.productName,
        rewardQuantity: Number(it.reward_quantity) || 0,
        paidQuantity: Number(it.paid_quantity) || 0,
        source: it.reward_source || null,
      }));

    const entitlements = effectiveCustomerId
      ? RewardEngine.resolveEntitlements(effectiveCustomerId)
      : { eligible: false, yellowReward: 0, blackReward: 0, totalReward: 0 };

    let planned = preparedItems.map((it) => ({
      ...it,
      paidQuantity: it.quantity,
      purchasedQuantity: it.quantity,
      deliveredQuantity: it.quantity,
      rewardQuantity: 0,
      isRewardRow: false,
    }));

    if (!locked && entitlements.totalReward > 0) {
      const plan = RewardEngine.applyToOrderItems(preparedItems, entitlements);
      plan.items.forEach((p, idx) => {
        const base = planned[idx];
        if (!base) return;
        base.paidQuantity = p.paidQuantity;
        base.purchasedQuantity = p.purchasedQuantity;
        base.deliveredQuantity = p.deliveredQuantity;
        base.rewardQuantity = p.rewardQuantity;
        base.beerType = p.beerType;
      });
    }

    if (!locked) {
      planned = mergeImmediateGifts(planned, effectiveCustomerId, currentSale.date, currentSale.id);
    }

    const newRewardLines = planned
      .filter((it) => Number(it.rewardQuantity) > 0 || it.isRewardRow)
      .map((it) => ({
        productId: it.productId,
        productName: it.productName,
        rewardQuantity: Number(it.rewardQuantity) || (it.isRewardRow ? Number(it.quantity) || 0 : 0),
        paidQuantity: Number(it.paidQuantity) || 0,
        isRewardRow: !!it.isRewardRow,
      }));

    const oldTotal = roundMoney(preparedItems.reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.paidQuantity != null ? it.paidQuantity : it.quantity) || 0), 0));
    const newTotal = roundMoney(planned.reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.paidQuantity) || 0), 0));

    const newShopCheck = effectiveCustomerId
      ? PromotionService.isNewShopEligible(effectiveCustomerId)
      : { eligible: false };

    // So sánh theo loại bia (vàng/đen) để làm nổi bật đổi loại bia thưởng
    const byBeerType = (lines) => {
      const acc = { gold: 0, black: 0, other: 0 };
      for (const l of lines) {
        const beer = RewardEngine.classifyBeer(l.productName);
        const qty = Number(l.rewardQuantity) || 0;
        if (beer === 'black') acc.black += qty;
        else if (beer === 'gold') acc.gold += qty;
        else acc.other += qty;
      }
      return acc;
    };
    const beforeByType = byBeerType(oldRewardLines);
    const afterByType = byBeerType(newRewardLines);
    const giftTypeChanged =
      beforeByType.gold !== afterByType.gold || beforeByType.black !== afterByType.black;

    res.json({
      success: true,
      readOnly: true,
      saleId,
      locked: !!locked,
      lockReason: locked ? 'Đơn đã gắn thưởng sản lượng / quán mới → server chặn sửa.' : null,
      customerId: effectiveCustomerId,
      entitlements,
      newShopEligible: !!newShopCheck.eligible,
      before: { total: oldTotal, rewardLines: oldRewardLines, byBeerType: beforeByType },
      after: { total: newTotal, rewardLines: newRewardLines, byBeerType: afterByType },
      giftTypeChanged,
      plannedItems: planned.map((it) => ({
        productId: it.productId,
        productName: it.productName,
        quantity: Number(it.quantity) || 0,
        paidQuantity: Number(it.paidQuantity) || 0,
        rewardQuantity: Number(it.rewardQuantity) || 0,
        isRewardRow: !!it.isRewardRow,
      })),
      note: 'Xem trước dùng chung RewardEngine / mergeImmediateGifts với PUT /api/sales/:id, KHÔNG ghi dữ liệu.',
    });
  } catch (err) {
    logger.error('[health-reports/sale-edit-preview] error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi tính xem trước khuyến mãi' });
  }
});

module.exports = router;
