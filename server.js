// Beer POS Pro v2 - Simple Server
// Webhook auto-deploy test: 2026-04-14 v4 (PM2 fix verification)
process.env.TZ = 'Asia/Ho_Chi_Minh';
require('dotenv').config({ path: __dirname + '/.env' });
const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('path');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const os = require('os');
const logger = require('./src/utils/logger');
const db = require('./database');
const DB_FILE = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, 'database.sqlite');
const socketServer = require('./src/socket/socketServer');
const { getSession, AUTH_CONFIG, requireAuth } = require('./middleware/auth');
const { apiGuard, attachSanitizer, optionalAuth, adminPageGuard } = require('./middleware/permissions');
// BP-SEC-01 (DECISION-01 Phase 1) — cổng xác thực API tập trung, fail-closed.
const { requireApiSession } = require('./middleware/api-gate');
const helmet = require('helmet');

// Error handling middleware
const { errorHandler, notFoundHandler, requestLogger } = require('./middleware/errorHandler');

// ── Global error handlers — prevent silent crash ───────────────────────────
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', { reason, promise });
  // Don't exit — let PM2 restart if needed
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception:', { message: err.message, stack: err.stack });
  // Give PM2 a moment to log, then exit for restart
  setTimeout(() => process.exit(1), 100);
});

process.on('warning', (warning) => {
  logger.warn('Process warning:', { message: warning.message, name: warning.name });
});

// APP_VERSION: git hash or fallback to build timestamp (computed once at startup)
let APP_VERSION;
try {
  const { execSync } = require('child_process');
  APP_VERSION = execSync('git rev-parse --short HEAD', { cwd: __dirname }).toString().trim();
} catch {
  APP_VERSION = String(Date.now()).slice(0, 10);
}

// BUILD_ID: đánh dấu lần build trên server (dùng cho cache-busting).
// Tính lúc khởi động → thay đổi mỗi lần restart PM2, không cần ghi file.
const BUILD_ID = process.env.BUILD_ID || `${APP_VERSION}-${Date.now().toString().slice(-8)}`;

// ── Inline icon sprite (2026-11-30) ────────────────────────────────────────
// Đọc public/icons/sprite.svg 1 lần, cache theo mtime+size.
// Inject vào mọi trang HTML → `<use href="#i-money">` hoạt động mọi trình duyệt
// (Safari không hỗ trợ external `use` reference).

const app = express();
app.set('trust proxy', 1);
// cookieParser phải mount TRƯỚC các rate limiter, vì driverLimiter dùng
// `req.cookies.driver_session_token` làm key (mỗi tài xế 1 quota riêng).
app.use(cookieParser());
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1'; // LAN mode: đặt HOST=0.0.0.0 trong .env


// Rate limiting — skip /api/discover (LAN scan pings) and /api/auth/me (login check)
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // 600 req/15 phut cho mutation (POST/PUT/PATCH/DELETE). Trước đây 200 →
  // admin mở app nhiều trang + realtime poll là đủ để dính 429, và TẤT CẢ
  // thiết bị trong LAN cùng IP bị chặn chung.
  // GET (đọc dữ liệu/cấu hình, vô hại) có quota riêng 2400/15 phút bên dưới
  // → không còn bị 429 khi mở /sale cùng nhiều tab/PWA.
  max: 600,
  message: { error: 'Quá nhiều yêu cầu, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  // Ưu tiên PHIÊN đăng nhập thay vì IP: mỗi người dùng 1 quota riêng,
  // nhiều thiết bị cùng LAN không đụng quota của nhau.
  keyGenerator: (req) => {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) return 'u:' + auth.slice(7, 47);
    const ck = req.cookies && req.cookies.session_token;
    if (ck) return 'u:' + String(ck).slice(0, 40);
    // Chưa đăng nhập → theo IP (dùng ipKeyGenerator để xử lý đúng IPv6).
    return 'ip:' + ipKeyGenerator(req.ip);
  },
  skip: (req) => {
    if (req.path === '/discover' || req.path === '/auth/me') return true;
    // Driver Portal có limiter riêng (thấy bên dưới) — không áp limiter chung.
    if (req.path === '/driver' || req.path.startsWith('/driver/')) return true;
    // GET tách sang apiReadLimiter để đọc cấu hình/dữ liệu không dính quota mutation.
    return req.method === 'GET' || req.method === 'HEAD';
  },
});
app.use('/api', limiter);

// Đọc API (GET/HEAD) là vô hại nhưng dễ bị bắn hàng trăm lần khi mở nhiều
// tab/PWA hoặc reload trong lúc deploy → quota riêng, rộng hơn mutation.
const apiReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 2400,
  message: { error: 'Quá nhiều yêu cầu đọc, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  keyGenerator: (req) => {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) return 'r:' + auth.slice(7, 47);
    const ck = req.cookies && req.cookies.session_token;
    if (ck) return 'r:' + String(ck).slice(0, 40);
    return 'r:ip:' + ipKeyGenerator(req.ip);
  },
  skip: (req) => {
    if (req.path === '/discover' || req.path === '/auth/me') return true;
    return req.path === '/driver' || req.path.startsWith('/driver/');
  },
});
app.use('/api', apiReadLimiter);

// ── Rate limit RIÊNG cho Driver Portal ─────────────────────────────────────
// Driver Portal chạy trên mạng di động: nhiều tài xế dùng CHUNG IP (NAT).
// Limiter chung 200 req/15 phút rất dễ bị 429 → client cũ redirect → reload loop.
// → Tách limiter riêng:
//   1. Quota tính theo PHIÊN (token) thay vì theo IP → tài xế không bị ảnh hưởng
//      bởi người khác cùng IP.
//   2. Endpoint đọc (GET/HEAD) không tính quota → chỉ mutation mới tính.
const driverLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  message: { error: 'Quá nhiều yêu cầu, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  keyGenerator: (req) => {
    // Ưu tiên token phiên → mỗi tài xế 1 quota riêng.
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) return 'd:' + auth.slice(7, 47);
    const ck = req.cookies && req.cookies.driver_session_token;
    if (ck) return 'd:' + String(ck).slice(0, 40);
    // Fallback theo IP: phải dùng `ipKeyGenerator` để xử lý đúng IPv6
    // (nếu dùng req.ip trực tiếp, express-rate-limit báo ValidationError
    //  ERR_ERL_KEY_GEN_IPV6 và có thể bị bypass rate limit qua IPv6).
    return 'd:ip:' + ipKeyGenerator(req.ip);
  },
  skip: (req) => req.method === 'GET' || req.method === 'HEAD',
});
app.use('/api/driver', driverLimiter);

// Lenient rate limit for auth/login endpoints — separate from general /api limit
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { error: 'Quá nhiều yêu cầu, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
});
app.use('/auth', authLimiter);

// CORS — allow cross-origin requests for cloud sync
// Allowlist configurable via ALLOWED_ORIGINS env var (comma-separated).
// BP-SEC-07: unset/empty allowlist means NO cross-origin permission.
const { resolveAllowedOrigins } = require('./src/http/allowedOrigins');
const allowedOrigins = resolveAllowedOrigins();const { createCorsMiddleware } = require('./middleware/cors');
app.use('/api', createCorsMiddleware(allowedOrigins));

// Security headers with Helmet
  // CSP directives được giữ ở src/http/cspDirectives.js (single source of truth)
  // để /api/health-reports/security-status đọc BP-SEC-08 mà không đổi header.
  // Giữ nguyên fontSrc: ["'self'"] và cache immutable cho woff2 tại đây.
  const CSP_DIRECTIVES = require('./src/http/cspDirectives');
  app.use(helmet({
    contentSecurityPolicy: {
      directives: CSP_DIRECTIVES,
    },
    crossOriginEmbedderPolicy: false,
  }));

  app.use('/fonts', express.static(path.join(__dirname, 'public', 'fonts'), {
    maxAge: '1y',
    immutable: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.woff2')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));

// Request logging
app.use(requestLogger);


// ==================== DEPLOY WEBHOOK ====================
// /deploy, /webhook/deploy, /webhook/sepay, /deploy/status, /deploy/log
// nằm trong src/deploy/deployWebhook.js.
const deployWebhook = require('./src/deploy/deployWebhook')(app);

// Cảnh báo vận hành nội bộ (watchdog/deploy gọi từ localhost bằng secret)
require('./routes/internalOpsAlert')(app);

// Middleware
// Middleware chung + static/PWA routes → src/http/appMiddleware.js
require('./src/http/appMiddleware')(app, { APP_VERSION, BUILD_ID });

// View engine
// Không dùng template engine: mọi view là HTML tĩnh, serve bằng res.sendFile().
// (Đã bỏ ejs — 0 res.render trong toàn repo.)
app.set('view engine', 'html');

// Constants
const DISTRIBUTOR_NAME = process.env.DISTRIBUTOR_NAME || 'Bia Tươi Gia Huy';

function formatVND(amount) {
  if (amount === null || amount === undefined || amount === '') return '0 đ';
  const num = Number(amount);
  if (isNaN(num)) return '0 đ';
  return new Intl.NumberFormat('vi-VN').format(num) + ' đ';
}

app.locals.formatVND = formatVND;
app.locals.DISTRIBUTOR_NAME = DISTRIBUTOR_NAME;

// ==================== BACKGROUND JOBS (cron) ====================
// Backup, WAL checkpoint, đối soát ngày, pre-order, báo cáo, Sepay auto-poll,
// Zalo token, dọn audit log — tất cả nằm trong src/jobs/scheduler.js.
require('./src/jobs/scheduler')({ dbFile: DB_FILE });

// ==================== WEB ROUTES ====================
// Landing/install, Driver Portal pages, admin app pages + guard trang HTML
// nằm trong routes/pages.js.
require('./routes/pages')(app, { optionalAuth, adminPageGuard });

// ==================== API ROUTES ====================
// Toàn bộ route /api/* (driver portal, apiGuard, admin/business APIs) nằm
// trong routes/api/index.js để server.js chỉ còn bootstrap + middleware.
app.use('/api', require('./routes/api')({
  requireAuth,
  optionalAuth,
  apiGuard,
  attachSanitizer,
  requireApiSession,
  auditLog: require('./middleware/auditLog'),
}));

// ==================== AUTH ====================
app.use('/auth', require('./routes/login'));
// Driver login — cookie riêng (host-only) cho domain giaohang
app.use('/auth/driver', require('./routes/driverAuth'));

// ==================== PAGE DATA ROUTES ====================
// Bảo vệ endpoint dữ liệu của các trang nghiệp vụ (KHÔNG qua /api nên trước đây
// không có requireAuth): chưa đăng nhập hoặc tài xế → 401/403.
// Trang HTML vẫn phục vụ như cũ (client tự chuyển về /login), chỉ JSON/data bị chặn.
function requireAdminData(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user && req.user.role === 'DRIVER') {
      return res.status(403).json({ error: 'Forbidden', code: 'DRIVER_FORBIDDEN' });
    }
    return next();
  });
}
const PAGE_DATA_RULES = [
  { prefix: '/customers', test: (m, p) => m === 'GET' && p === '/data' },
  { prefix: '/sale', test: (m, p) => m !== 'GET' || p === '/data' || p === '/history' || /^\/\d+$/.test(p) },
  { prefix: '/stock', test: (m, p) => m === 'GET' && p === '/data' },
  { prefix: '/purchases', test: (m, p) => m === 'GET' && p === '/data' },
  { prefix: '/dashboard', test: (m, p) => m === 'GET' && p === '/data' },
  { prefix: '/analytics', test: (m, p) => m === 'GET' && p === '/summary' },
  { prefix: '/devices', test: (m, p) => m !== 'GET' || p === '/summary' },
  { prefix: '/products', test: (m, p) => m === 'GET' && p === '/' },
  { prefix: '/delivery', test: (m, p) => m === 'GET' && p === '/' },
  { prefix: '/expenses', test: (m, p) => m === 'GET' && p === '/' },
  { prefix: '/report', test: (m, p) => m === 'GET' && ['/data', '/bonus-detail', '/bonus-report', '/bonus-months'].includes(p) },
];
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  for (const rule of PAGE_DATA_RULES) {
    if (req.path === rule.prefix || req.path.startsWith(rule.prefix + '/')) {
      const sub = req.path.slice(rule.prefix.length) || '/';
      if (rule.test(req.method, sub)) return requireAdminData(req, res, next);
    }
  }
  return next();
});

app.use('/customers', require('./routes/customers'));
app.use('/sale', require('./routes/sales'));
app.use('/stock', require('./routes/stock'));
app.use('/purchases', require('./routes/purchases'));
app.use('/dashboard', require('./routes/dashboard'));
app.use('/analytics', require('./routes/analytics'));
app.use('/delivery', require('./routes/delivery'));
// Quản lý khu vực giao hàng (Admin) — danh mục khu vực + phân công tài xế
app.use('/regions', require('./routes/regions'));
// Proxy bản đồ (tile) — né hạn chế API key / Referer của các nhà cung cấp tile
app.use('/', require('./routes/mapTiles'));
app.use('/products', require('./routes/products'));
app.use('/devices', require('./routes/devices'));
// Serve expenses HTML
app.get('/expenses', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'expenses.html'));
});
app.use('/expenses', require('./routes/expenses'));
// Serve report HTML (data loaded client-side via /report/data)
app.get('/report', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'report.html'));
});

// Serve walkin-kegs HTML
app.get('/walkin-kegs', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'walkin-kegs.html'));
});

// Serve sales-staff HTML
app.get('/sales-staff', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sales-staff.html'));
});

// Report data API — moved to routes/reportData.js for modularity
app.use('/report', require('./routes/reportData'));
app.use('/report', require('./routes/report'));

// ==================== AUTH CHECK / HEALTH / DISCOVERY ====================
// /api/auth/me, /api/ping, /health, /api/discover nằm trong routes/health.js.
require('./routes/health')(app, {
  db,
  deployState: deployWebhook.getState,
  refreshDeployStateFromDisk: deployWebhook.refreshFromDisk,
  DISTRIBUTOR_NAME,
  PORT,
  getSession,
  AUTH_CONFIG,
});

// ==================== ERROR HANDLER ====================
app.use((err, req, res, _next) => {
  logger.error('Unhandled server error', { message: err.message, stack: err.stack });
  if (err.message?.includes('SQLITE_CANTOPEN')) {
    return res.status(503).json({ error: 'Database not available' });
  }
  const wantsHtml = req.method === 'GET' && !req.path.startsWith('/api') && req.accepts('html');
  if (wantsHtml) {
    res.type('html');
    return res.status(500).send(
      '<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>Lỗi máy chủ</title></head><body style="font-family:system-ui;padding:1.5rem;max-width:32rem">' +
        '<h1 style="color:#b91c1c">Lỗi máy chủ (500)</h1>' +
        '<p>Vui lòng thử lại sau hoặc gửi log cho admin.</p>' +
        '<pre style="background:#f3f4f6;padding:12px;border-radius:8px;overflow:auto;font-size:12px">' +
        String(err.message || err).replace(/</g, '&lt;') +
        '</pre></body></html>'
    );
  }
  res.status(500).json({ success: false, error: 'Server error' });
});

// Global error handler - must be last middleware
app.use(errorHandler);

// 404 handler - must be before errorHandler
app.use(notFoundHandler);

// ==================== START ====================
const isCloudServer = process.env.IS_CLOUD_SERVER === 'true' || process.env.CLOUD_MODE === 'true';
if (isCloudServer) {
  process.env.IS_CLOUD_SERVER = 'true';
  logger.info('Cloud server mode ENABLED');
}

function getNetworkIPs() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push({ name, ip: iface.address });
      }
    }
  }
  return ips;
}

const server = app.listen(PORT, HOST, () => {
  // Initialize real-time WebSocket server (Socket.IO)
  // Socket.IO is integrated with the Express HTTP server and works through Nginx
  // with the proper Upgrade headers on the /socket.io/ location.
  socketServer.init(server);

  // Cho các route gọi `req.app.get('io')` dùng được (vd: routes/api/sales.js
  // emit 'keg:updated' khi sửa đơn). Trước đây thiếu dòng này → io = undefined
  // → emit im lặng fail → trang Admin/Giao hàng không cập nhật số vỏ.
  app.set('io', socketServer.getIO());

  const networkIPs = getNetworkIPs();
  logger.info('Beer POS Pro v2 started');
  logger.info(`Mode: ${isCloudServer ? 'Cloud Server' : 'Standard'}`);
  logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
  const urls = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
  networkIPs.forEach(({ ip }) => urls.push(`http://${ip}:${PORT}`));
  logger.info(`Access URLs: ${urls.join(', ')}`);

  // ── Worker thông báo công nợ (durable queue) ──────────────────────────
  //  Worker đọc job từ `debt_notification_jobs`, gửi qua provider adapter
  //  (beer_zalo_hub | mock | disabled) và cập nhật trạng thái + lịch sử.
  //  Bật/tắt qua `NOTIFICATION_WORKER_ENABLED` hoặc
  //  `settings.debt_notify_worker_enabled`.
  try {
    const NotificationWorker = require('./src/services/notify/NotificationWorker');
    const workerResult = NotificationWorker.startBackgroundWorker();
    if (workerResult && workerResult.success) {
      logger.info('[NOTIFY_WORKER] Worker nền đã khởi động');
    }
  } catch (e) {
    logger.error('[NOTIFY_WORKER] Không khởi động được worker nền', { error: e.message });
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.error(`Port ${PORT} is already in use!`);
    process.exit(1);
  }
  throw err;
});

// ── Graceful shutdown ─────────────────────────────────────────────────────
// PM2 / systemd gửi SIGTERM khi restart/deploy → đóng HTTP, socket, DB an toàn.
// Logic nằm trong src/utils/gracefulShutdown.js để test được.
const { createShutdownHandler } = require('./src/utils/gracefulShutdown');
const shutdown = createShutdownHandler({ server, socketServer, db, logger });
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
