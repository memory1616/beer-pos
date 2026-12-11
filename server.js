// Beer POS Pro v2 - Simple Server
// Webhook auto-deploy test: 2026-04-14 v4 (PM2 fix verification)
process.env.TZ = 'Asia/Ho_Chi_Minh';
require('dotenv').config({ path: __dirname + '/.env' });
const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('path');
const fs = require('fs');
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
const compression = require('compression');
const helmet = require('helmet');

// Error handling middleware
const { errorHandler, notFoundHandler, requestLogger } = require('./middleware/errorHandler');
// Content-hash per-file cho cache-busting asset (xem src/utils/assetVersion.js)
const { assetVersion } = require('./src/utils/assetVersion');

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
// Logic nằm ở src/utils/iconSprite.js để route đọc template thủ công
// (vd routes/delivery.js) cũng dùng lại được.
const { injectIconSprite } = require('./src/utils/iconSprite');

const app = express();
app.set('trust proxy', 1);
// cookieParser phải mount TRƯỚC các rate limiter, vì driverLimiter dùng
// `req.cookies.driver_session_token` làm key (mỗi tài xế 1 quota riêng).
app.use(cookieParser());
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

// Environment: 'admin' | 'public' | 'driver'
// Logic phát hiện nằm ở src/utils/appMode.js (dùng chung với test).
const { getAppMode } = require('./src/utils/appMode');

// Rate limiting — skip /api/discover (LAN scan pings) and /api/auth/me (login check)
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // 600 req/15 phut. Trước đây 200 → admin mở app nhiều trang + realtime poll
  // là đủ để dính 429, và TẤT CẢ thiết bị trong LAN cùng IP bị chặn chung.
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
    return false;
  },
});
app.use('/api', limiter);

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
// Allowlist configurable via ALLOWED_ORIGINS env var (comma-separated), default to known domains
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '*').split(',').map(o => o.trim());
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Version');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Security headers with Helmet
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
      styleSrcElem: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
      imgSrc: ["'self'", 'data:', 'https:', 'https://img.vietqr.io', 'https://*.basemaps.cartocdn.com', 'https://server.arcgisonline.com', 'https://*.arcgisonline.com'],
      connectSrc: ["'self'", 'http://103.195.236.38:3000', 'https://103.195.236.38:3000', 'https://admin.biatuoitayninh.store', 'https://biatuoitayninh.store', 'https://img.vietqr.io', 'https://unpkg.com', 'https://cdn.jsdelivr.net', 'https://*.basemaps.cartocdn.com', 'https://server.arcgisonline.com', 'https://*.arcgisonline.com', 'https://tile.openstreetmap.org', 'wss://admin.biatuoitayninh.store', 'ws://admin.biatuoitayninh.store'],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));

// Request logging
app.use(requestLogger);


// ==================== DEPLOY WEBHOOK ====================
// /deploy, /webhook/deploy, /webhook/sepay, /deploy/status, /deploy/log
// nằm trong src/deploy/deployWebhook.js.
const deployWebhook = require('./src/deploy/deployWebhook')(app);

// Middleware
// Express 4.18+ đã có sẵn express.json()/express.urlencoded() — không cần body-parser.
// Giữ nguyên limit 10mb (payload bán hàng / import lớn).
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(compression());
// Dynamic JSON "page data" — must not be cached by browsers/CDN (PWA SW used to cache these)
app.use((req, res, next) => {
  const fullPath = req.baseUrl ? req.baseUrl + req.path : req.path;
  // /data endpoints + all /api/* routes must never be cached
  if (req.method === 'GET' && (fullPath.endsWith('/data') || fullPath.startsWith('/api/'))) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});
// B20: Auto no-cache cho HTML pages để browser không giữ bản cũ.
//     Hook res.writeHead để set headers NGAY KHI response bắt đầu ghi (trước cả sendFile).
//     Tránh trường hợp user phải hard reload (Ctrl+F5) mỗi lần deploy code mới.
//     Áp dụng cho: HTML pages + JS/CSS được load trực tiếp (không qua /public).
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const p = req.path;
  const isHtml = /\.html?$/.test(p) || (!path.extname(p) && !p.startsWith('/api/') && !p.startsWith('/data'));
  if (isHtml) {
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = function(statusCode, statusMessage, headers) {
      try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      } catch (e) { /* ignore */ }
      return origWriteHead(statusCode, statusMessage, headers);
    };
  }
  next();
});
// ── /version.json — phục vụ ĐỘNG (dynamic) ───────────────────────────────
// Lý do: trước đây deploy.sh ghi đè `public/version.json` (file ĐANG được
// git track) mỗi lần deploy → working tree trên server luôn "dirty" →
// `git pull --ff-only` bị chặn với lỗi "Cannot fast-forward your working tree".
//
// Nay: file trên đĩa là nguồn chuẩn cho `version` + `changelog` (do dev
// bump qua `npm run bump:version`), còn `build`/`date` do server tự sinh
// lúc runtime → KHÔNG file nào trên đĩa bị sửa → git tree luôn sạch.
//
// Route này phải được đăng ký TRƯỚC `express.static` để thắng static.
app.get('/version.json', (req, res) => {
  let meta = { version: '1.0.0', changelog: [] };
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'public', 'version.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') meta = { ...meta, ...parsed };
  } catch (e) {
    /* file chưa tồn tại → dùng giá trị mặc định */
  }
  meta.build = BUILD_ID;
  meta.date = new Date().toISOString().slice(0, 10);
  // Content-hash của logo thương hiệu → frontend dùng làm cache-buster
  // cho <img src="/brand/logo-*.png?v=..."> (URL nằm trong JS nên server
  // KHÔNG inject được ?v= → phải lấy từ đây).
  meta.brand = assetVersion('/brand/logo-96.png') || '';
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.type('application/json');
  res.send(JSON.stringify(meta, null, 2));
});

// ─── Cache-busting redirect cho asset JS/CSS có ?v= cũ (2026-11-22) ────────
// Nhiều view load script ĐỘNG bằng `loadScript('/db.js?v=20260430a')` — URL
// nằm trong inline JS nên regex inject ?v= của server KHÔNG bắt được.
// Hệ quả: URL giữ nguyên qua mọi lần deploy → browser dùng bản HTTP
// cache cũ (từng `immutable` 30 ngày) → client chạy code cũ mãi mãi.
//
// Fix: nếu request asset local có ?v= khác hash hiện tại của file đó
// → 302 redirect sang ?v=<hash>. URL mới → browser tải file mới.
// 2026-11-25: đổi từ APP_VERSION (git hash) sang content-hash per-file
// (src/utils/assetVersion.js) → deploy không cần commit, không cần restart PM2.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const p = req.path;

  // ⚠️ Service Worker script: TUYỆT ĐỐI KHÔNG redirect (2026-11-25).
  // Browser từ chối đăng ký SW nếu script URL bị redirect:
  //   "SecurityError: The script resource is behind a redirect, which is disallowed."
  // → SW mới không bao giờ được cài → SW cũ (Cache-First JS/CSS) tiếp tục
  //   trả file cũ từ cache → user phải Ctrl+F5.
  // SW tự quản lý version qua URL đăng ký (`?v=<content-hash>`), nên
  // không cần redirect: URL mới → browser tải script mới → SW mới được cài.
  if (p === '/sw.js' || p === '/sw.v2.js') return next();

  const isLocalCode = p.startsWith('/js/')
    || p.startsWith('/css/')
    || p === '/db.js'
    || p === '/sync.js'
    || p === '/sync-orders.js';
  if (!isLocalCode) return next();

  const q = req.query.v;
  // Không có ?v= → vẫn redirect để thêm content-hash.
  // Lý do (2026-12-01): `@import url('/css/tokens.css')` trong unified.css
  // KHÔNG có ?v= (server chỉ inject ?v= vào thẻ <link>/<script> của HTML,
  // không vào trong file CSS). Nếu không redirect, tokens.css được serve với
  // `Cache-Control: immutable, max-age=31536000` → browser giữ bản cũ vĩnh
  // viễn → token mới (vd. --accent) không được định nghĩa → `var(--accent)`
  // rỗng → CSS property dùng nó bị bỏ qua (mất màu nhấn).
  if (q === undefined) {
    const current = assetVersion(p);
    if (!current) return next();   // file không tồn tại → 404 bình thường
    const newUrl = `${req.originalUrl.split('?')[0]}?v=${current}`;
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.redirect(302, newUrl);
  }

  // Hash hiện tại của file trên đĩa (mtime+size). Nếu file không tồn tại
  // → không redirect (để express.static trả 404 bình thường).
  const current = assetVersion(p);
  if (!current) return next();
  if (String(q) === current) return next();

  const newUrl = `${req.originalUrl.split('?')[0]}?v=${current}`;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.redirect(302, newUrl);
});

// ── Logo thương hiệu & app icon: LUÔN redirect sang URL có content-hash ──────
// Vì sao riêng? Ảnh logo nằm trong URL của JS/HTML, có thể không kèm `?v=`.
// Nếu URL không có hash mà nginx cache 30 ngày (`immutable`) → đổi logo mà
// browser vẫn hiện ảnh cũ → phải Ctrl+F5.
// Ở đây: URL không có `?v=` (hoặc sai) → 302 sang `?v=<hash>`.
// URL có hash đúng → express.static phục vụ, `immutable` an toàn vì
// nội dung file không đổi khi hash không đổi.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const p = req.path;
  const isBrandAsset = p.startsWith('/brand/') || p.startsWith('/icons/');
  if (!isBrandAsset) return next();

  const current = assetVersion(p);
  if (!current) return next();          // file không tồn tại → 404 bình thường
  if (String(req.query.v) === current) return next();  // đã đúng hash

  const newUrl = `${req.originalUrl.split('?')[0]}?v=${current}`;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.redirect(302, newUrl);
});

app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    // Asset có content-hash trong tên (vd. hero-freezer.edbb3639.webp)
    // → URL thay đổi mỗi khi nội dung đổi → cache immutable 1 năm là an toàn.
    // File KHÔNG có hash (vd. video-poster.svg) → cache ngắn hơn để cập nhật kịp.
    if (/\.[0-9a-f]{8}\.(webp|png|jpg|jpeg|mp4|svg|woff2?)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (/[\\/](landing-assets|icons|brand)[\\/]/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else if (/[\\/]fonts[\\/].*\.woff2$/i.test(filePath)) {
      // Font self-host (Be Vietnam Pro): tên file đã content-addressed sẵn từ Google
      // → immutable an toàn, không bao giờ đổi nội dung.
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (/[\\/]fonts[\\/]/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else if (/\.(js|css)$/i.test(filePath)) {
      // ⚠️ Service Worker script: TUYỆT ĐỐI KHÔNG cache.
      // Lý do (2026-11-25): SW tự quản lý version qua URL đăng ký
      // (`/sw.v2.js?v=<version>`). Nếu server cache script 1 năm
      // (`immutable`), browser sẽ KHÔNG bao giờ tải lại script để so sánh
      // byte → SW mới (chứa fix cache-busting) KHÔNG BAO GIỜ được cài →
      // SW cũ cứ tiếp tục cache JS/CSS kiểu Cache-First → user phải Ctrl+F5.
      // `no-store` buộc browser luôn hỏi server → luôn thấy bản mới.
      if (/[\\/]sw(\.v\d+)?\.js$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      } else {
        // JS/CSS local có ?v=<content-hash> → URL đổi mỗi khi file đổi.
        // → cache dài hạn (1 năm) là an toàn: URL mới = nội dung mới.
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  },
}));

// Favicon — always serve icon
app.get('/favicon.ico', (req, res) => {
  res.type('image/png');
  res.sendFile(path.join(__dirname, 'public', 'icon-192.png'));
});

// OpenAPI / Swagger UI — serve doc tĩnh từ docs/openapi.yaml
// Doc: https://swagger.io/specification/
app.get('/api/openapi.yaml', (req, res) => {
  res.type('text/yaml');
  res.sendFile(path.join(__dirname, 'docs', 'openapi.yaml'));
});

app.get('/api/docs', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.type('text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>Beer POS Pro+ API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-bundle.js" crossorigin></script>
  <script>
    window.onload = () => {
      window.ui = SwaggerUIBundle({
        url: '/api/openapi.yaml',
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis
        ]
      });
    };
  </script>
</body>
</html>`);
});

// Service Worker v2 — always fresh, never cache
// B21: Đổi tên file từ sw.js → sw.v2.js để force browser download SW mới trên mobile.
//      Browser cache SW theo URL, đổi path = cache miss = download mới.
app.get('/sw.v2.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'public', 'sw.v2.js'));
});

// sw.js cũ — serve NỘI DUNG sw.v2.js (KHÔNG redirect).
// Lý do: Service Worker script KHÔNG được phép nằm sau redirect — Chrome/Edge
//        ném lỗi "The script resource is behind a redirect, which is disallowed",
//        khiến SW đã đăng ký ở /sw.js KHÔNG BAO GIỜ update được.
//        Trả 200 + nội dung mới → SW cũ tự update, cache stale được dọn.
//        Giữ route /sw.js để tương thích ngược với các client đã cache SW cũ.
app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'public', 'sw.v2.js'));
});

// PWA manifest — add headers for installability on iOS
app.get('/manifest.json', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type('application/json');
  res.sendFile(path.join(__dirname, 'public', 'manifest.json'));
});

// Inject global app context into every HTML page served by Express
// - window.APP_MODE: 'admin' | 'public' | 'driver'
// - window.BASE_PATH: '/' (admin) | null (public)
// - window.APP_VERSION: git hash or timestamp for cache busting
app.use((req, res, next) => {
  const mode = getAppMode(req);
  const origSendFile = res.sendFile.bind(res);

  res.sendFile = function(filepath, options, callback) {
    if (String(filepath).endsWith('.html')) {
      // ── Driver Portal: LUÔN là mode 'driver' ───────────────────────────────
      // getAppMode() dựa vào Host header (giaohang.* / x-app-mode). Khi mở
      // trực tiếp localhost:3111/driver/... thì Host = 'localhost' → mode
      // fallback thành 'admin' → window.APP_MODE sai → socket kết nối sai
      // room (admin) → tài xế KHÔNG nhận được event cập nhật đơn.
      // → Ép 'driver' cho mọi trang /driver/* bất kể Host.
      const isDriverPage = /[\\/]views[\\/]driver[\\/]/.test(filepath)
        || /[\\/]views[\\/]driver[\\/]/.test(String(options && options.root || ''));
      const isAdmin = !isDriverPage && mode === 'admin';
      const basePath = isAdmin ? '/' : null;

      return fs.readFile(filepath, 'utf8', (err, html) => {
        if (err) return origSendFile(filepath, options, callback);

        // Inject base tag for admin (all relative links resolve correctly)
        if (isAdmin && !html.includes('<base')) {
          html = html.replace('<head>', '<head><base href="/">');
        }

        // Inject version busting: append/replace ?v=<content-hash> to JS and CSS files
        // QUY TẮC 2026-11-25: version = hash(mtime+size) của CHÍNH file đó.
        //  - Deploy ghi file mới → hash đổi → URL đổi → browser tải bản mới.
        //  - KHÔNG cần commit (git hash không đổi) và KHÔNG cần restart PM2
        //    (BUILD_ID không đổi) → không bao giờ phải Ctrl+F5.
        // Bao gồm cả /db.js (file gốc ở public/, nằm ngoài /js/).
        html = html.replace(/(<\s*(?:script|img|link)\s+[^>]*(?:src|href)\s*=\s*["'])(\/[^"']+)(")/gi, (match, prefix, path, suffix) => {
          // Chỉ bust version cho asset local: /js/, /css/, /brand/, /icons/, /db.js
          const isLocalCode = path.startsWith('/js/')
            || path.startsWith('/css/')
            || path.startsWith('/brand/')
            || path.startsWith('/icons/')
            || path === '/apple-touch-icon.png'
            || path === '/db.js'
            || path === '/sw.js'
            || path === '/sw.v2.js';
          if (isLocalCode) {
            // Remove existing ?v= param to avoid double ?v=...&v=...
            const cleanPath = path.replace(/\?v=[^&]*/, '');
            // Hash nội dung riêng cho từng file: file nào đổi thì chỉ file
            // đó đổi URL → các file khác vẫn được cache như cũ (nhanh hơn).
            const ver = assetVersion(cleanPath);
            if (!ver) return match; // file không tồn tại → giữ nguyên
            return `${prefix}${cleanPath}?v=${ver}${suffix}`;
          }
          return match;
        });

        // ── Inject icon sprite INLINE (2026-11-30) ────────────────────────
        // Vì sao inline?
        //   `<use href="/icons/sprite.svg#i-money">` (external reference) KHÔNG
        //   hoạt động trên Safari/Firefox cũ → icon không hiện.
        //   Inject inline `<symbol id="i-money">` vào <body> → mọi trình duyệt
        //   đều hỗ trợ, không cần request thêm, không phụ thuộc mạng.
        //   Cache: đọc file 1 lần, hash theo mtime → reload khi file đổi.
        html = injectIconSprite(html);

        // Inject app context globals
        const effectiveMode = isDriverPage ? 'driver' : mode;
        const brandHash = assetVersion('/brand/logo-96.png') || '';
        const ctxScript = `<script>
window.APP_MODE = '${effectiveMode}';
window.BASE_PATH = ${basePath ? `'${basePath}'` : 'null'};
window.APP_VERSION = '${APP_VERSION}';
window.BRAND_VERSION = '${brandHash}';
window.SW_VERSION = '${assetVersion('/sw.v2.js') || APP_VERSION}';
</script>`;

        if (!html.includes('window.APP_MODE')) {
          // ⚠️ Phải inject NGAY SAU <head> (trước mọi <script src>) để
          // window.BRAND_VERSION có sẵn khi layout.js chạy.
          // Nếu inject cuối </head> mà layout.js nằm trong <head> → layout.js
          // đọc BRAND_VERSION lúc init → rỗng → logo không có ?v= → cache cũ.
          html = html.replace(/<head(\s[^>]*)?>/i, (m) => m + ctxScript);
        }

        // ── Ép SW update trên MỌI trang (2026-11-25) ────────────────────────
        // Vì sao inject ở đây thay vì chỉ dựa vào layout.js:
        //   layout.js có thể đang bị SW cache bản CŨ (Cache-First) → trong bản
        //   cũ đó chưa có logic đăng ký SW → SW mới không bao giờ được cài →
        //   SW cũ tiếp tục cache JS/CSS → user phải Ctrl+F5.
        //   Script inline này KHÔNG phụ thuộc file nào → chạy được ở mọi trang.
        //
        //   `?v=<content-hash của sw.v2.js>`: URL đổi mỗi khi SW code đổi →
        //   browser tải script mới → so sánh byte → cài SW mới.
        //   `updateViaCache:'none'`: bypass HTTP cache khi tải script SW.
        //   `reg.update()`: ép kiểm tra ngay cả khi SW đang active.
        const swVer = assetVersion('/sw.v2.js');
        if (swVer) {
          const swUpdateScript = `<script>
(function(){
  if (!('serviceWorker' in navigator)) return;
  if (window.__beerSWUpdateInjected) return;
  window.__beerSWUpdateInjected = true;
  var RELOAD_FLAG = 'swReloadedForUpdate';
  var RELOAD_TTL = 60 * 1000;
  function canReload() {
    try {
      var last = parseInt(sessionStorage.getItem(RELOAD_FLAG) || '0', 10);
      return !(last && (Date.now() - last) < RELOAD_TTL);
    } catch (e) { return true; }
  }
  function markReloaded() {
    try { sessionStorage.setItem(RELOAD_FLAG, String(Date.now())); } catch (e) {}
  }
  function activateAndReload(sw) {
    if (!sw || !canReload()) return;
    // SW khong tu skipWaiting() (tranh vong lap reload) → client yeu cau.
    try { if (sw.postMessage) sw.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
    var done = function () {
      if (!canReload()) return;
      markReloaded();
      window.location.reload();
    };
    if (sw.state === 'activated') { done(); return; }
    sw.addEventListener('statechange', function () {
      if (sw.state === 'activated') done();
    });
  }
  try {
    navigator.serviceWorker.register('/sw.v2.js?v=${swVer}', { updateViaCache: 'none' })
      .then(function (reg) {
        if (reg && typeof reg.update === 'function') reg.update().catch(function(){});
        if (reg && reg.waiting) {
          activateAndReload(reg.waiting);
        }
        if (reg && typeof reg.addEventListener === 'function') {
          reg.addEventListener('updatefound', function () {
            var sw = reg.installing;
            if (!sw) return;
            sw.addEventListener('statechange', function () {
              if (sw.state === 'installed' && navigator.serviceWorker.controller) {
                activateAndReload(sw);
              }
            });
          });
        }
      })
      .catch(function(){});
  } catch (e) { /* im lặng */ }
})();
</script>`;
          if (!html.includes('__beerSWUpdateInjected')) {
            html = html.replace('</head>', swUpdateScript + '</head>');
          }
        }

        // No-cache for HTML to ensure fresh content on refresh
        res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
        res.type('text/html').send(html);
      });
    }
    return origSendFile(filepath, options, callback);
  };
  next();
});

// Request logger — log slow requests (>500ms) or errors
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    if (ms > 500 || res.statusCode >= 400) {
      logger.http(`${req.method} ${req.url} ${res.statusCode} ${ms}ms`);
    }
  });
  next();
});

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
  //  (mock | omicall) và cập nhật trạng thái + lịch sử.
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
