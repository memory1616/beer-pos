/**
 * API Gate — cổng xác thực tập trung cho toàn bộ `/api/*` (BP-SEC-01, P0)
 * ─────────────────────────────────────────────────────────────────────────────
 * ## Vì sao cần một cổng riêng
 *
 * Trước DECISION-01, lớp bảo vệ ở backend chỉ có một mục đích: chặn
 * TÀI XẾ (role DRIVER). `apiGuard` coi "không có role" là "không phải DRIVER"
 * nên request **anonymous** đi qua, và 25+ router admin được mount mà không
 * có `requireAuth` → toàn bộ API mutation chạy không cần đăng nhập.
 *
 * Cổng này đảo chiều mặc định: **fail-closed**. Mọi `/api/*` đều cần phiên
 * đăng nhập hợp lệ, TRỪ khi path nằm trong allowlist PUBLIC tường minh.
 *
 * ## Allowlist PUBLIC là CÓ CHỦ ĐÍCH, không phải "quên"
 *
 * | Path | Ai cần | Vì sao phải public |
 * |---|---|---|
 * | `/api/ping` | client | health check |
 * | `/api/discover` | PWA | LAN discovery (tìm cloud server) |
 * | `/api/auth/me` | client | kiểm tra phiên (trả 401 nếu chưa đăng nhập) |
 * | `/api/sync/*` | Service Worker / PWA offline | SW không có phiên đăng nhập |
 *
 * `/api/sync/*` là residual risk đã ghi nhận trong DECISION_01_PLAN.md §6:
 * nó được bù bằng whitelist entity cố định (BP-SEC-04) và đề xuất giới hạn
 * IP ở Nginx.
 *
 * ## Nhóm ADMIN-ONLY
 *
 * `/api/backup/*` (dump/ghi đè database) và `/api/settings/*` (chứa secret)
 * yêu cầu role ADMIN — kể cả khi tài xế đã đăng nhập.
 *
 * ## Ghi chú về `req.path`
 *
 * Middleware được mount bằng `app.use('/api', ...)`, nên `req.path` KHÔNG
 * chứa prefix `/api`. Đường dẫn đầy đủ được dựng từ `req.baseUrl + req.path`
 * (giống `apiGuard` trong `middleware/permissions.js`).
 */
const { ROLE_ADMIN } = require('./permissions');

/**
 * Đường dẫn PUBLIC — chính xác (không phải prefix).
 */
const PUBLIC_API_PATHS = Object.freeze([
  '/api/ping',
  '/api/discover',
  '/api/auth/me'
]);

/**
 * Prefix PUBLIC — bất kỳ path nào bắt đầu bằng prefix này cũng public.
 */
const PUBLIC_API_PREFIXES = Object.freeze([
  '/api/sync'
]);

/**
 * Prefix ADMIN-ONLY — cần role ADMIN.
 */
const ADMIN_ONLY_API_PREFIXES = Object.freeze([
  '/api/backup',
  '/api/settings'
]);

/**
 * Dựng đường dẫn đầy đủ (có prefix `/api`) từ `req`.
 *
 * @param {object} req
 * @returns {string}
 */
function fullApiPath(req) {
  const base = req.baseUrl || '';
  const p = req.path || '/';
  if (base.endsWith('/api')) return base + p;
  return '/api' + (p.startsWith('/') ? p : '/' + p);
}

/**
 * Path này có public không?
 *
 * @param {string} fullPath
 * @returns {boolean}
 */
function isPublicApiPath(fullPath) {
  if (PUBLIC_API_PATHS.includes(fullPath)) return true;
  return PUBLIC_API_PREFIXES.some(
    (prefix) => fullPath === prefix || fullPath.startsWith(prefix + '/')
  );
}

/**
 * Path này có admin-only không?
 *
 * @param {string} fullPath
 * @returns {boolean}
 */
function isAdminOnlyApiPath(fullPath) {
  return ADMIN_ONLY_API_PREFIXES.some(
    (prefix) => fullPath === prefix || fullPath.startsWith(prefix + '/')
  );
}

/**
 * Cổng xác thực API.
 *
 * Mount SAU `optionalAuth` (để `req.user` đã được gán nếu token hợp lệ) và
 * SAU `apiGuard` (để tài xế đã bị chặn ở tầng namespace trước).
 *
 * @param {object} req
 * @param {object} res
 * @param {function} next
 */
function requireApiSession(req, res, next) {
  const fullPath = fullApiPath(req);

  if (isPublicApiPath(fullPath)) return next();

  // Ngoại lệ DUY NHẤT có chủ đích: khách ngoài gửi form báo giá từ landing.
  // Chỉ POST /api/landing-leads được qua không đăng nhập; router tự chặn
  // mọi method khác bằng requireAdmin (xem routes/api/landingLeads.js).
  if (fullPath === '/api/landing-leads' && req.method === 'POST') return next();

  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized', loginRequired: true });
  }

  if (isAdminOnlyApiPath(fullPath) && req.user.role !== ROLE_ADMIN) {
    return res.status(403).json({
      error: 'Chỉ quản trị viên mới được truy cập chức năng này',
      code: 'ADMIN_ONLY'
    });
  }

  return next();
}

/**
 * Bảo vệ ADMIN-ONLY ngay trong router (defense in depth).
 *
 * Dùng cho `POST /api/backup/restore` và `GET /api/backup/download/:file`:
 * các endpoint này phải an toàn NGAY CẢ khi được mount ở nơi khác.
 *
 * @param {object} req
 * @param {object} res
 * @param {function} next
 */
function requireApiAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized', loginRequired: true });
  }
  if (req.user.role !== ROLE_ADMIN) {
    return res.status(403).json({
      error: 'Chỉ quản trị viên mới được truy cập chức năng này',
      code: 'ADMIN_ONLY'
    });
  }
  return next();
}

module.exports = {
  requireApiSession,
  requireApiAdmin,
  isPublicApiPath,
  isAdminOnlyApiPath,
  fullApiPath,
  PUBLIC_API_PATHS,
  PUBLIC_API_PREFIXES,
  ADMIN_ONLY_API_PREFIXES
};
