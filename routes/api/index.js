/**
 * API router tập trung.
 *
 * Tách khỏi `server.js` (REFACTOR_STEP1) để server.js chỉ còn bootstrap +
 * middleware. Mọi route API được mount tại đây theo ĐÚNG thứ tự cũ ở
 * server.js: thứ tự mount quan trọng (route cụ thể phải trước route chung,
 * /api/driver* trước apiGuard, /api/push trước apiGuard...).
 *
 * Cách dùng (server.js):
 *   app.use(require('./routes/api')({ requireAuth, optionalAuth, apiGuard,
 *     attachSanitizer, requireApiSession, auditLog }));
 */
module.exports = function mountApiRoutes({
  requireAuth,
  optionalAuth,
  apiGuard,
  attachSanitizer,
  requireApiSession,
  auditLog,
}) {
  const router = require('express').Router();

  // ==================== DRIVER PORTAL API ====================
  // Namespace riêng /api/driver/* — có middleware requireDriver + scope theo tài xế.
  // Được mount TRƯỚC apiGuard để driver guard áp dụng cho các API admin còn lại.
  //
  // A3 — Audit Log: ghi nhật ký tự động cho mọi thao tác MUTATION.
  // Mount TRƯỚC mọi route API (kể cả Driver Portal) để không bỏ sót thao tác
  // của tài xế. Middleware đọc `req.user` trong callback 'finish' (chạy SAU khi
  // requireAuth đã gán) → không cần optionalAuth ở trước.
  router.use(auditLog);

  router.use('/driver', requireAuth, require('./driver'));
  // API proxy cho module SALE của Admin — chạy NGUYÊN public/js/sales.js gốc.
  // Shim (public/js/driver/api-shim.js) rewrite /sale/* & /api/sales/* → /api/driver/sale/*.
  router.use('/driver/sale', requireAuth, require('./driverSale'));

  // Web Push cho tài xế — mount TRƯỚC apiGuard vì driver cần gọi /api/push/*
  // (subscribe/unsubscribe/status). Phần admin dùng requireAdmin trong file.
  router.use('/push', requireAuth, require('./push'));

  // ==================== AUTH CHECK (global) ====================
  // Sau khi route /api/driver đã xử lý xong, áp dụng guard chung cho các API
  // còn lại: DRIVER bị chặn ở BACKEND (không chỉ ẩn UI).
  //
  // optionalAuth KHÔNG chặn 401 → giữ nguyên hành vi hiện tại của các API
  // công khai (landing, LAN device sync /api/sync/*) và không ảnh hưởng admin.
  //
  // ── BP-SEC-01 (DECISION-01 Phase 1) ────────────────────────────────────────
  // Trước DECISION-01: `apiGuard` chỉ chặn DRIVER; request KHÔNG đăng nhập
  // đi qua → toàn bộ API mutation chạy anonymous. Đã thêm `requireApiSession`
  // để đảo chiều mặc định thành FAIL-CLOSED:
  //   - mọi /api/* cần phiên đăng nhập hợp lệ,
  //   - TRỪ allowlist PUBLIC tường minh (/api/ping, /api/discover,
  //     /api/auth/me, /api/sync/*),
  //   - nhóm ADMIN-ONLY (/api/backup/*, /api/settings/*) trả 403 cho tài xế.
  //
  // Xem middleware/api-gate.js và docs/remediation/DECISION_01_PLAN.md §5.
  router.use(optionalAuth, apiGuard, attachSanitizer, requireApiSession);

  // ==================== ADMIN / BUSINESS APIs ====================
  router.use('/customers', require('./customers'));
  router.use('/geocode', require('./geocode'));
  router.use('/products', require('./products'));
  router.use('/sales', require('./sales'));
  router.use('/orders', require('./orders'));
  router.use('/payments', require('./payments'));
  router.use('/stock', require('./stock'));
  router.use('/kegs', require('./kegs'));
  router.use('/analytics', require('./analytics'));
  router.use('/purchases', require('./purchases'));
  router.use('/backup', require('./backup'));
  router.use('/settings', require('./settings'));
  router.use('/devices', require('./devices'));
  router.use('/expenses', require('./expenses'));
  router.use('/session', require('./session'));
  router.use('/sync', require('./sync'));
  router.use('/state', require('./state'));
  router.use('/routing', require('./routing'));

  // Business Features APIs
  router.use('/batch', require('./batch'));
  router.use('/debts', require('./debts'));
  // Sổ Công nợ Gia Huy — module quản lý công nợ (ledger append-only + đối soát)
  // Sepay — gạch nợ công nợ tự động (webhook public đã mount ở /webhook/sepay)
  // Mount TRƯỚC /api/debt-ledger để không bị router chung "nuốt" path.
  router.use('/debt-ledger/sepay', require('./sepay'));
  // Phase 2K — Catalog + Mapping của BeerZaloHub (ADDITIVE, không đụng
  // endpoint cũ /notify/customer-groups*).
  router.use('/debt-ledger/phase2k', require('./debtLedgerPhase2K'));
  router.use('/debt-ledger', require('./debtLedger'));
  router.use('/promotions', require('./promotions'));
  // Đặt hàng trước (pre-order) — chỉ Admin. Đơn chờ 07:00 ngày giao mới được
  // đẩy vào giao hàng (ghi nhận doanh thu + gán tài xế).
  router.use('/preorders', require('./preorders'));
  router.use('/landing-leads', require('./landingLeads'));
  router.use('/ops-alerts', require('./opsAlerts'));
  router.use('/segments', require('./segments'));
  router.use('/sales-staff', require('./sales-staff'));

  // Báo cáo tự động qua Zalo/Telegram — requireAdmin nằm trong file
  router.use('/report-notify', require('./reportNotify'));

  // A4 — Quản lý phiên đăng nhập (xem / huỷ phiên từ xa). requireAdmin trong file.
  router.use('/sessions', require('./sessions'));

  // A3 — Nhật ký thao tác (ai làm gì, lúc nào). requireAdmin trong file.
  router.use('/audit-log', require('./auditLog'));
  // Báo cáo đối soát & sức khoẻ hệ thống — CHỈ ĐỌC, CHỈ ADMIN.
  // Không đụng dữ liệu lịch sử (60 đơn thiếu sale_items, 97 job mồ côi...).
  router.use('/health-reports', require('./healthReports'));

  // Admin-only APIs — hồ sơ tài xế + lương tháng (mount TRƯỚC /api/admin để
  // các path /api/admin/driver-staff/* được router riêng xử lý trước)
  router.use('/admin/driver-staff', require('./driverStaff'));
  // Admin-only APIs — quản lý khu vực giao hàng & phân công tài xế
  router.use('/admin/regions', require('./regions'));
  // Admin-only APIs — quản lý tài khoản tài xế (requireAdmin trong file)
  router.use('/admin', require('./admin'));

  // Danh mục khu vực (đọc — dùng cho form khách hàng + bộ lọc + Driver Portal)
  router.use('/regions', require('./regionCatalog'));

  return router;
};
