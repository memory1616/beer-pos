// Beer POS Pro v2 - Simple Server
// Webhook auto-deploy test: 2026-04-14 v4 (PM2 fix verification)
process.env.TZ = 'Asia/Ho_Chi_Minh';
require('dotenv').config({ path: __dirname + '/.env' });
const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const cron = require('node-cron');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const os = require('os');
const crypto = require('crypto');
const logger = require('./src/utils/logger');
const db = require('./database');
const Database = require('better-sqlite3');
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

// ============================================================
// DEPLOY WEBHOOK - Gộp cả 2 endpoint (/deploy và /webhook/deploy)
// ============================================================
// - GitHub webhook: POST /deploy  (verify HMAC SHA256 + x-hub-signature-256)
// - Custom token:  POST /webhook/deploy  (Bearer token)
// - Status:        GET /deploy/status  (trạng thái deploy hiện tại)
// - Log tail:      GET /deploy/log     (xem 100 dòng log gần nhất)
//
// Tính năng:
//   - Lock file chống concurrent deploy (PID tracking)
//   - Idempotency: cùng X-Deploy-ID bỏ qua trong vòng 5 phút
//   - Rate limit: 1 deploy / 30 giây
//   - Tự động chạy deploy.sh ở background, trả lời webhook ngay
//   - Log deploy ra logs/deploy-webhook.log
//
// Note: 'fs', 'path' đã được require ở đầu file.
//       Không require lại để tránh SyntaxError duplicate identifier.
//       'execFile' lấy từ child_process (đã require ở đầu file).
// ============================================================
const fsPromises = fs.promises;

const GITHUB_WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET || '';
const DEPLOY_WEBHOOK_SECRET = process.env.DEPLOY_WEBHOOK_SECRET || null;
const DEPLOY_LOCK_FILE = '/tmp/beerpos-deploy.lock';
const DEPLOY_STATE_FILE = path.join(__dirname, 'logs', 'deploy-state.json');
const DEPLOY_LOG_FILE = path.join(__dirname, 'logs', 'deploy-webhook.log');
const DEPLOY_IDEMPOTENCY_TTL_MS = 5 * 60 * 1000; // 5 phút
const DEPLOY_RATE_LIMIT_MS = 30 * 1000; // 30 giây

// ── Deploy state (in-memory + persisted to file) ────────────────
let deployState = {
  status: 'idle',       // idle | running | success | failed
  pid: null,
  started_at: null,
  finished_at: null,
  trigger: null,        // github | token | manual
  ref: null,
  commit: null,
  message: null,
  error: null,
  last_deploy_id: null,
  last_deploy_at: null,
  rate_limit_until: null,
};

async function loadDeployState() {
  try {
    const raw = await fsPromises.readFile(DEPLOY_STATE_FILE, 'utf8');
    deployState = { ...deployState, ...JSON.parse(raw) };

    // ── Khôi phục trạng thái deploy bị KẸT do PM2 restart ──────────────
    // deploy.sh chạy `pm2 restart beer-pos` → giết chính process Node đang
    // chạy runDeploySh() → callback execFile KHÔNG bao giờ chạy → file
    // deploy-state.json mãi mãi ở status='running' → /deploy/status & UI
    // báo "đang deploy" vĩnh viễn.
    //
    // Dấu hiệu: process Node vừa khởi động lại mà file lại ghi 'running'.
    // Trong trường hợp đó deploy trước đã bị giết dở → đánh dấu interrupted.
    // (deploy.sh vẫn ghi đè state cuối cùng khi nó chạy xong.)
    if (deployState.status === 'running') {
      const startedAt = deployState.started_at ? new Date(deployState.started_at).getTime() : 0;
      const ageMs = startedAt ? Date.now() - startedAt : Infinity;
      // < 60s: có thể deploy khác đang chạy song song → giữ nguyên
      if (ageMs > 60 * 1000) {
        deployState.status = 'interrupted';
        deployState.finished_at = new Date().toISOString();
        deployState.error = 'Deploy bị gián đoạn (process khởi động lại giữa chừng)';
        logger.warn('Deploy state was stuck at running — marked as interrupted', { age_ms: ageMs });
        await saveDeployState();
      }
    }
  } catch {
    // First run - state file may not exist yet
  }
}

/**
 * Đọc state deploy từ đĩa mà KHÔNG ghi đè file.
 * Dùng cho /deploy/status và /health: deploy.sh ghi deploy-state.json sau khi
 * PM2 restart (process Node cũ đã chết nên không cập nhật được in-memory).
 */
async function refreshDeployStateFromDisk() {
  try {
    const raw = await fsPromises.readFile(DEPLOY_STATE_FILE, 'utf8');
    const disk = JSON.parse(raw);
    if (!disk || typeof disk !== 'object') return;

    // Nếu file ghi 'running' nhưng đã quá 60s → deploy bị kẹt (process chết)
    // → coi như 'interrupted' trong memory (không ghi đè file).
    if (disk.status === 'running') {
      const startedAt = disk.started_at ? new Date(disk.started_at).getTime() : 0;
      const ageMs = startedAt ? Date.now() - startedAt : Infinity;
      if (ageMs > 60 * 1000) {
        disk.status = 'interrupted';
        disk.finished_at = disk.finished_at || new Date().toISOString();
        disk.error = disk.error || 'Deploy bị gián đoạn (process khởi động lại giữa chừng)';
      }
    }

    // Chỉ nhận state mới hơn state đang có trong memory
    const diskTime = new Date(disk.finished_at || disk.last_deploy_at || 0).getTime() || 0;
    const memTime = new Date(deployState.finished_at || deployState.last_deploy_at || 0).getTime() || 0;
    if (disk.status === 'running' && deployState.status !== 'running') {
      // deploy đang chạy (do deploy.sh ghi) → cập nhật
      deployState = { ...deployState, ...disk };
    } else if (diskTime >= memTime) {
      deployState = { ...deployState, ...disk };
    }
  } catch {
    // Không có file → giữ state in-memory
  }
}

async function saveDeployState() {
  try {
    await fsPromises.mkdir(path.dirname(DEPLOY_STATE_FILE), { recursive: true });
    await fsPromises.writeFile(DEPLOY_STATE_FILE, JSON.stringify(deployState, null, 2));
  } catch (e) {
    logger.error('Cannot save deploy state', { error: e.message });
  }
}

async function appendDeployLog(line) {
  try {
    await fsPromises.mkdir(path.dirname(DEPLOY_LOG_FILE), { recursive: true });
    await fsPromises.appendFile(
      DEPLOY_LOG_FILE,
      `[${new Date().toISOString()}] ${line}\n`
    );
  } catch (e) {
    logger.error('Cannot append deploy log', { error: e.message });
  }
}

function verifyGithubSignature256(payloadBuf, signatureHeader) {
  if (!signatureHeader || !GITHUB_WEBHOOK_SECRET) return false;
  const hmac = crypto.createHmac('sha256', GITHUB_WEBHOOK_SECRET);
  const digest = 'sha256=' + hmac.update(payloadBuf).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(signatureHeader));
  } catch {
    return false;
  }
}

async function isConcurrentDeployRunning() {
  try {
    const pidStr = await fsPromises.readFile(DEPLOY_LOCK_FILE, 'utf8');
    const pid = parseInt(pidStr.trim(), 10);
    if (pid && !isNaN(pid)) {
      try {
        process.kill(pid, 0); // signal 0 = test existence
        return true;
      } catch {
        // Process not running - stale lock
        return false;
      }
    }
  } catch {
    // Lock file doesn't exist
  }
  return false;
}

function checkRateLimit() {
  if (deployState.rate_limit_until && Date.now() < deployState.rate_limit_until) {
    const waitMs = deployState.rate_limit_until - Date.now();
    return { allowed: false, wait_ms: waitMs };
  }
  return { allowed: true };
}

async function runDeploySh(trigger, ref, message, deployId) {
  const deployScript = path.join(__dirname, 'deploy', 'deploy.sh');
  if (!fs.existsSync(deployScript)) {
    throw new Error(`Deploy script not found: ${deployScript}`);
  }

  deployState = {
    ...deployState,
    status: 'running',
    started_at: new Date().toISOString(),
    finished_at: null,
    trigger,
    ref,
    message,
    error: null,
    last_deploy_id: deployId,
    last_deploy_at: new Date().toISOString(),
  };
  await saveDeployState();
  await appendDeployLog(`DEPLOY STARTED - trigger=${trigger} ref=${ref || 'n/a'} id=${deployId}`);

  return new Promise((resolve) => {
    execFile('bash', [deployScript], { cwd: __dirname, maxBuffer: 10 * 1024 * 1024 }, async (err, stdout, stderr) => {
      const finishedAt = new Date().toISOString();
      if (err) {
        deployState.status = 'failed';
        deployState.error = err.message;
        deployState.finished_at = finishedAt;
        await saveDeployState();
        await appendDeployLog(`DEPLOY FAILED - ${err.message}`);
        logger.error('Deploy failed', { error: err.message, deployId });
        if (stdout) logger.error('Deploy stdout', { output: stdout.slice(-2000) });
        if (stderr) logger.error('Deploy stderr', { output: stderr.slice(-2000) });
        return resolve({ success: false, error: err.message });
      }
      deployState.status = 'success';
      deployState.finished_at = finishedAt;
      deployState.rate_limit_until = Date.now() + DEPLOY_RATE_LIMIT_MS;
      await saveDeployState();
      await appendDeployLog(`DEPLOY SUCCESS in ${Date.now() - new Date(deployState.started_at).getTime()}ms`);
      logger.info('Deploy completed', { deployId, duration_ms: Date.now() - new Date(deployState.started_at).getTime() });
      if (stdout) logger.info('Deploy output', { output: stdout.slice(-1000) });
      if (stderr) logger.warn('Deploy stderr', { output: stderr.slice(-1000) });
      resolve({ success: true });
    });
  });
}

// ── Webhook handler (gộp cả GitHub + token-based) ───────────────
async function handleDeployWebhook(req, res, opts = {}) {
  const { trigger, rawBody, githubEvent, githubSignature, token } = opts;

  // 1. Authenticate
  if (trigger === 'github') {
    if (!GITHUB_WEBHOOK_SECRET) {
      return res.status(503).json({ error: 'NO_SECRET', message: 'GITHUB_WEBHOOK_SECRET not configured' });
    }
    if (!verifyGithubSignature256(rawBody, githubSignature)) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid GitHub webhook signature',
      });
    }
    if (githubEvent && githubEvent !== 'push') {
      return res.json({ ok: true, ignored_event: githubEvent });
    }
  } else if (trigger === 'token') {
    if (DEPLOY_WEBHOOK_SECRET && token !== DEPLOY_WEBHOOK_SECRET) {
      logger.warn('Webhook deploy rejected: invalid token');
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }

  // 2. Parse payload (for GitHub)
  let payload = {};
  if (trigger === 'github' && rawBody) {
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }
    if (payload.ref && payload.ref !== 'refs/heads/main') {
      return res.json({ ok: true, ignored_ref: payload.ref });
    }
  } else if (trigger === 'token' && req.body) {
    payload = req.body;
  }

  const ref = payload.ref || (payload.ref_override || 'manual');
  const deployId = payload.deploy_id || req.get('x-deploy-id') || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  // 3. Idempotency check (same deployId within TTL = skip)
  if (deployState.last_deploy_id === deployId) {
    const ageMs = Date.now() - new Date(deployState.last_deploy_at || 0).getTime();
    if (ageMs < DEPLOY_IDEMPOTENCY_TTL_MS) {
      logger.info('Idempotent deploy skipped', { deployId, age_ms: ageMs });
      return res.json({ ok: true, idempotent: true, deploy_id: deployId, state: deployState });
    }
  }

  // 4. Rate limit check
  const rate = checkRateLimit();
  if (!rate.allowed) {
    return res.status(429).json({
      error: 'Rate limited',
      retry_after_seconds: Math.ceil(rate.wait_ms / 1000),
    });
  }

  // 5. Concurrent deploy check
  if (await isConcurrentDeployRunning()) {
    return res.status(409).json({
      error: 'Deploy already in progress',
      state: deployState,
    });
  }

  // 6. Respond immediately, run deploy in background
  res.json({
    ok: true,
    message: 'Deploy started',
    deploy_id: deployId,
    trigger,
    ref,
    state: { ...deployState, status: 'running', started_at: new Date().toISOString() },
  });

  // 7. Run deploy.sh async (don't await - response already sent)
  runDeploySh(trigger, ref, message, deployId).catch((e) => {
    logger.error('runDeploySh threw', { error: e.message });
  });
}

// ── GitHub webhook: POST /deploy ────────────────────────────────
app.post(
  '/deploy',
  express.raw({ type: ['application/json', 'application/*+json'], limit: '10mb' }),
  (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf)) {
      return res.status(400).json({ error: 'Invalid body' });
    }
    handleDeployWebhook(req, res, {
      trigger: 'github',
      rawBody: buf,
      githubEvent: req.get('x-github-event'),
      githubSignature: req.get('x-hub-signature-256'),
    }).catch((e) => {
      logger.error('GitHub webhook error', { error: e.message });
      if (!res.headersSent) res.status(500).json({ error: 'Internal error' });
    });
  }
);

// ── Token webhook: POST /webhook/deploy ─────────────────────────
app.post('/webhook/deploy', async (req, res) => {
  const authHeader = req.headers.authorization;
  const token = authHeader?.replace(/^Bearer\s+/i, '') || req.body?.token || req.query?.token;
  await handleDeployWebhook(req, res, { trigger: 'token', token });
});

// ── Sepay webhook: POST /webhook/sepay ──────────────────────────
// Nhận giao dịch ngân hàng → gạch nợ công nợ tự động.
// PUBLIC (không cần đăng nhập) nhưng BẮT BUỘC xác thực HMAC/API key.
// Mount ở đây (trước auth guard + rate limit /api) vì Sepay gọi từ ngoài.
app.use('/webhook/sepay', require('./routes/sepayWebhook'));

// ── Deploy status: GET /deploy/status ───────────────────────────
// (Khong can auth cho status - chi la thong tin deploy)
// Neu can protect, them check bearer token o day.
app.get('/deploy/status', async (req, res) => {
  // Đọc lại state từ đĩa: deploy.sh ghi deploy-state.json SAU khi PM2 restart
  // (lúc này process Node cũ đã chết, không thể cập nhật in-memory).
  // → /deploy/status phải đọc file để thấy trạng thái thật.
  await refreshDeployStateFromDisk();
  res.json({
    ok: true,
    state: deployState,
    server: {
      hostname: os.hostname(),
      uptime_seconds: Math.floor(process.uptime()),
      node_version: process.version,
    },
  });
});

// ── Deploy log: GET /deploy/log ─────────────────────────────────
app.get('/deploy/log', async (req, res) => {
  const lines = Math.min(parseInt(req.query.lines || '100', 10), 500);
  try {
    const data = await fsPromises.readFile(DEPLOY_LOG_FILE, 'utf8');
    const arr = data.split('\n').filter(Boolean);
    const tail = arr.slice(-lines).join('\n');
    res.type('text/plain').send(tail || '(log empty)');
  } catch {
    res.type('text/plain').send('(log file not found - no deploy has been triggered yet)');
  }
});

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
  var RELOAD_TTL = 30 * 60 * 1000;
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

// ==================== AUTO BACKUP ====================
/**
 * Tạo bản sao lưu NHẤT QUÁN của database.
 *
 * ⚠️ KHÔNG dùng `fs.copyFile(dbPath, ...)` khi DB ở chế độ WAL!
 *   File `database.sqlite` chỉ chứa các page đã checkpoint. Mọi transaction
 *   mới ghi vào `database.sqlite-wal`. Copy mỗi file chính sẽ TẠO BẢN SAO
 *   THIẾU dữ liệu (mất đơn hàng mới nhất) — và nếu copy cả `-wal`/`-shm` riêng
 *   lệch thời điểm thì còn có thể hỏng WAL.
 *
 *   → Dùng `VACUUM INTO` (SQLite ≥ 3.27): tạo file mới chứa TOÀN BỘ dữ liệu
 *     đã commit, tự động gộp WAL, không ảnh hưởng DB đang chạy.
 *
 * @param {string} destPath - đường dẫn file backup đích (phải chưa tồn tại)
 */
async function createConsistentBackup(destPath) {
  // Xóa file đích nếu đã tồn tại — VACUUM INTO không ghi đè được.
  try {
    await fs.promises.unlink(destPath);
  } catch (_) {
    /* không tồn tại → bỏ qua */
  }

  const src = new Database(DB_FILE, { fileMustExist: true });
  try {
    src.pragma('busy_timeout = 15000');
    src.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
  } finally {
    src.close();
  }
}

async function createBackup() {
  const backupDir = path.join(__dirname, 'backup');
  const now = new Date();
  const today = now.toISOString().split('T')[0];
  const hour = String(now.getHours()).padStart(2, '0');
  const minute = String(now.getMinutes()).padStart(2, '0');

  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  const timestamp = `${today}-${hour}${minute}`;
  const backupFile = path.join(backupDir, `backup-${timestamp}.db`);

  try {
    // ⚠️ KHÔNG dùng `fs.copyFile(dbPath, ...)` khi DB ở chế độ WAL!
    //   File `database.sqlite` chỉ chứa các page đã checkpoint; mọi transaction
    //   mới nằm trong `database.sqlite-wal`. Copy mỗi file chính → bản sao lưu
    //   THIẾU dữ liệu (mất đơn hàng mới nhất).
    //   → Dùng `VACUUM INTO`: tạo file mới chứa TOÀN BỘ dữ liệu đã commit,
    //     tự gộp WAL, không ảnh hưởng DB đang chạy.
    await createConsistentBackup(backupFile);

    // === Integrity check: try to open backup with SQLite ===
    let integrityOk = false;
    try {
      const BackupDb = require('better-sqlite3');
      const testDb = new BackupDb(backupFile, { readonly: true });
      const result = testDb.prepare('PRAGMA integrity_check').get();
      testDb.close();
      integrityOk = result && result.integrity_check === 'ok';
    } catch (_) {
      const stat = await fs.promises.stat(backupFile);
      integrityOk = stat.size > 10 * 1024;
    }

    if (!integrityOk) {
      logger.warn(`Backup file may be corrupted: ${backupFile}, attempting re-create...`);
      const corruptPath = backupFile.replace('.db', '.corrupt.db');
      try {
        await fs.promises.rename(backupFile, corruptPath);
      } catch (_) {}
      try {
        await fs.promises.unlink(corruptPath);
      } catch (_) {}
      // Tạo lại bằng VACUUM INTO (không copy thô để tránh thiếu dữ liệu WAL)
      await createConsistentBackup(backupFile);
      logger.info('Backup re-created successfully');
    }

    logger.info(`Auto backup: backup-${timestamp}.db (integrity: ${integrityOk ? 'OK' : 'RECHECKED'})`);
    cleanupOldBackupsAsync(backupDir);
    return { success: true, file: backupFile, integrity: integrityOk };
  } catch (e) {
    logger.error('Backup failed', { error: e.message });
    return { success: false, error: e.message };
  }
}

async function cleanupOldBackupsAsync(backupDir) {
  try {
    const files = await fs.promises.readdir(backupDir);
    const withStats = [];
    for (const f of files) {
      if (!f.startsWith('backup-') || !f.endsWith('.db')) continue;
      try {
        const stats = await fs.promises.stat(path.join(backupDir, f));
        withStats.push({ name: f, path: path.join(backupDir, f), time: stats.mtime.getTime() });
      } catch (_) {}
    }
    withStats.sort((a, b) => b.time - a.time);
    const toDelete = withStats.slice(30);
    for (const f of toDelete) {
      try {
        await fs.promises.unlink(f.path);
      } catch (_) {}
    }
  } catch (e) {
    logger.error('Cleanup error', { error: e.message });
  }
}

cron.schedule('0 23 * * *', async () => {
  await createBackup();
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});

// ==================== WAL CHECKPOINT (keep WAL file small) ====================
cron.schedule('0 */6 * * *', async () => {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
    logger.info('WAL checkpoint completed (TRUNCATE mode)');
  } catch (e) {
    logger.error('WAL checkpoint failed', { error: e.message });
  }
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});

// ==================== MONTHLY REWARDS RESET (B17) ====================
// Chạy 00:05 ngày 1 hàng tháng: tạo customer_monthly_stats row cho tháng mới
// để đảm bảo đồng bộ purchased_liters, reward_claimed đúng cho mỗi khách.
cron.schedule('5 0 1 * *', async () => {
  try {
    if (PromotionService && typeof PromotionService.resetMonthlyRewards === 'function') {
      PromotionService.resetMonthlyRewards();
      logger.info('Monthly rewards reset completed');
    } else {
      logger.warn('PromotionService.resetMonthlyRewards not available');
    }
  } catch (e) {
    logger.error('Monthly rewards reset failed', { error: e.message });
  }
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});

// ==================== DELIVERY DAY-ROLLOVER LOCK (đóng dấu đối soát) ========
// Nghiệp vụ (2026-12-03): "đối soát khoá khi sang ngày mới, không phải khoá
// mỗi khi chốt đơn".
//
// → Khi sang ngày mới, mọi phiếu giao của NGÀY HÔM TRƯỚC được đóng dấu
//   đối soát (`reconciled_at`) → số liệu khoá lại, chỉ quản lý mới sửa.
//
// Cron chạy lúc 00:05 giờ VN (sau nửa đêm → ngày mới đã bắt đầu).
// Idempotent: chỉ đóng dấu phiếu CHƯA có `reconciled_at`.
cron.schedule('5 0 * * *', async () => {
  try {
    const DeliveryService = require('./src/services/DeliveryService');
    const result = DeliveryService.lockPreviousDayDeliveries({ actor: 'system' });
    if (result && result.locked > 0) {
      logger.info('[DELIVERY] Day rollover — đã đóng dấu đối soát phiếu ngày hôm trước', {
        date: result.date,
        locked: result.locked,
      });
    }
  } catch (e) {
    logger.error('[DELIVERY] Day rollover lock error', { error: e.message });
  }
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});

// ==================== PRE-ORDER RELEASE (đặt hàng trước) ====================
// Đơn đặt trước (Admin tạo cho ngày giao mong muốn) được đẩy vào giao hàng
// lúc 07:00 sáng của NGÀY GIAO. Lúc đó: ghi nhận doanh thu, gán tài xế theo
// khu vực, tạo phiếu giao + báo tài xế (Socket.IO + Web Push).
//
// Vì giờ đẩy có thể đổi trong UI mà không cần restart server, cron chạy mỗi
// phút và so sánh với giờ đã cấu hình (`settings.preorder_release_hour`,
// mặc định 07). Idempotent: chỉ xử lý đơn còn `preorder_status = 'SCHEDULED'`.
cron.schedule('* * * * *', async () => {
  try {
    const PreOrderService = require('./src/services/PreOrderService');
    const hour = PreOrderService.getReleaseHour();
    const now = new Date();
    // Giờ Việt Nam (server đã set TZ=Asia/Ho_Chi_Minh, nhưng tính lại cho chắc).
    const vnHour = Number(
      new Date(now.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(11, 13)
    );
    if (vnHour !== hour) return;

    const result = await PreOrderService.releaseDuePreOrders({});
    if (result.total > 0) {
      logger.info('[PRE-ORDER] Release done', {
        date: result.date,
        total: result.total,
        released: result.released,
        failed: result.failed,
      });
    }
  } catch (e) {
    logger.error('[PRE-ORDER] Release cron error', { error: e.message });
  }
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});

// ==================== DAILY REPORT NOTIFY (Zalo/Telegram) ====================
// Gửi báo cáo bán hàng tự động mỗi tối theo giờ cấu hình trong
// `settings.report_notify_time` (mặc định 21:30, giờ VN).
//
// Vì giờ gửi có thể đổi trong UI mà không cần restart server, cron chạy mỗi
// phút và so sánh với giờ đã cấu hình. Cơ chế chống gửi trùng nằm ở
// `ReportNotifyService.hasSent()` → lịch sử bảng `report_notifications`.
cron.schedule('* * * * *', async () => {
  try {
    const ReportNotifyService = require('./src/services/ReportNotifyService');
    if (!ReportNotifyService.shouldRunNow()) return;
    await ReportNotifyService.runScheduledDailyReport();
  } catch (e) {
    logger.error('Daily report notify cron error', { error: e.message });
  }
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});

// ==================== SEPAY AUTO-POLL (tự động gạch nợ) ====================
// Webhook `POST /webhook/sepay` là đường CHÍNH (real-time ~ vài giây).
// Nhưng nếu webhook chưa cấu hình / cấu hình sai / SePay gửi lỗi → hệ thống
// sẽ không tự gạch nợ, buộc nhân viên bấm tay "🔄 Đối soát tay (API)".
//
// Cron này là LƯỚI AN TOÀN: mỗi N phút (mặc định 5) tự gọi API SePay lấy giao
// dịch mới → lưu → gạch nợ tự động. Idempotent theo `sepay_id` UNIQUE nên
// chạy song song với webhook vẫn an toàn (không gạch 2 lần).
//
// Chu kỳ đọc từ `sepay_settings.auto_poll_interval_min` → có thể đổi trong
// UI (tab 🏦 Sepay) mà không cần restart server.
cron.schedule('* * * * *', async () => {
  try {
    const DebtSepayService = require('./src/services/debt/DebtSepayService');
    const settings = DebtSepayService.getSettings();

    // Chưa cấu hình API token → bỏ qua im lặng (không spam log).
    if (!settings.apiToken) return;
    if (!settings.autoPollEnabled) return;

    // Chỉ chạy khi tới chu kỳ (cron chạy mỗi phút).
    const intervalMin = Math.max(1, Number(settings.autoPollIntervalMin) || 5);
    const nowMin = Math.floor(Date.now() / 60000);
    if (nowMin % intervalMin !== 0) return;

    const result = await DebtSepayService.autoReconcile();
    if (!result || !result.success) {
      if (result && result.reason !== 'NO_API_TOKEN' && result.reason !== 'LOCKED') {
        logger.warn('[SEPAY] auto-poll chưa hoàn tất', {
          reason: result && result.reason,
          error: result && result.error,
        });
      }
      return;
    }

    // Realtime — báo admin vừa có giao dịch được gạch nợ
    if (result.added > 0 || result.settled > 0) {
      const io = socketServer.getIO();
      if (io) {
        io.to('admin').emit('debt:updated', { action: 'sepay_auto_poll' });
        io.to('admin').emit('sepay:received', {
          amount: 0,
          added: result.added,
          settled: result.settled,
          auto: true,
        });
      }
    }
  } catch (e) {
    logger.error('[SEPAY] auto-poll cron error', { error: e.message });
  }
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});

// ==================== ZALO OA TOKEN REFRESH ====================
// Zalo OA access token chỉ sống 25 giờ, refresh token sống 3 tháng (dùng 1 lần).
// Cron refresh mỗi ngày lúc 03:00 để token luôn sẵn sàng cho báo cáo tối.
// Nếu chưa cấu hình OAuth v4 thì cron bỏ qua (không log cảnh báo mỗi ngày).
cron.schedule('15 3 * * *', async () => {
  try {
    const db = require('./database');
    const row = db
      .prepare("SELECT value FROM settings WHERE key = 'zalo_oa_refresh_token'")
      .get();
    if (!row || !String(row.value || '').trim()) return; // chưa cấu hình → bỏ qua

    const NotificationService = require('./src/services/NotificationService');
    const result = await NotificationService.refreshZaloToken();
    if (!result.ok) {
      logger.error('[ZALO] Daily token refresh failed', { error: result.error });
    }
  } catch (e) {
    logger.error('Zalo token refresh cron error', { error: e.message });
  }
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});

// ==================== AUDIT LOG RETENTION (dọn log cũ) ====================
// 3 bảng nhật ký (audit_logs, product_audit_log, keg_transactions_log) phình
// vô hạn nếu không dọn → DB nặng, truy vấn lịch sử chậm dần.
// Cron 03:30 mỗi đêm dọn theo policy trong settings:
//   audit_log_retention_days (180) · stock_log_retention_days (365) · keg_log_retention_days (365)
// Admin có thể đổi policy qua POST /api/audit-log/retention-policy.
cron.schedule('30 3 * * *', async () => {
  try {
    const AuditRetentionService = require('./src/services/AuditRetentionService');
    const result = AuditRetentionService.runPurge();
    if (result.total > 0) {
      logger.info('Audit retention purge done', {
        total: result.total,
        ...result.deletedByTable,
      });
    }
  } catch (e) {
    logger.error('Audit retention purge cron error', { error: e.message });
  }
}, {
  timezone: 'Asia/Ho_Chi_Minh',
});
// ==================== WEB ROUTES ====================

// Landing page — public domain
app.get('/', (req, res) => {
  const mode = getAppMode(req);
  if (mode === 'admin') {
    // Admin subdomain: serve admin dashboard
    return res.sendFile(path.join(__dirname, 'views', 'dashboard.html'));
  }
  if (mode === 'driver') {
    // Driver subdomain: serve Driver Portal
    return res.redirect('/driver');
  }
  // Public domain: serve landing page
  res.sendFile(path.join(__dirname, 'public', 'landing.html'));
});

// Hướng dẫn cài app lên iPhone (Add to Home Screen) — public, không cần login.
// Đăng ký TRƯỚC guard để tài xế / khách cũng xem được.
app.get('/install', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'views', 'install.html'));
});

// ==================== DRIVER PORTAL PAGES ====================
// Guard trang HTML quản trị: tài xế (role DRIVER) bị chặn ở BACKEND.
// Phải mount TRƯỚC mọi route trả HTML quản trị.
//
// KHÔNG dựa vào header `Accept` để quyết định có guard hay không —
// attacker có thể bỏ Accept để lách guard. Thay vào đó:
//   - /api/*            → bỏ qua (đã có apiGuard riêng)
//   - đường dẫn có ĐUÔI FILE (static asset: .js/.css/.png…) → bỏ qua
//   - mọi request còn lại → guard (đây là đường dẫn HTML/trang)
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  // Static asset: có phần mở rộng file ở cuối (không tính query string)
  const cleanPath = req.path.split('?')[0];
  if (/\.[a-zA-Z0-9]{2,5}$/.test(cleanPath)) return next();
  return optionalAuth(req, res, () => adminPageGuard(req, res, next));
});

// Trang riêng cho tài xế: /driver, /driver/ban-hang, /driver/giao-hang, /driver/khach-hang
app.get('/driver', (req, res) => {
  if (getAppMode(req) !== 'driver') {
    // Domain admin/public không mở Driver Portal → chuyển hướng admin
    return res.redirect('/');
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'views', 'driver', 'index.html'));
});

app.get('/driver/ban-hang', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'views', 'driver', 'sale.html'));
});

app.get('/driver/giao-hang', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'views', 'driver', 'delivery.html'));
});

app.get('/driver/khach-hang', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'views', 'driver', 'customers.html'));
});

// Trang PHIẾU THU VỎ dạng hoá đơn — tài xế chụp màn hình gửi khách
app.get('/driver/phieu-thu-vo', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'views', 'driver', 'receipt.html'));
});

// Admin app pages — all at root for admin subdomain
app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'login.html'));
});

// ── HTML page routes — no-cache to prevent stale views (PWA SW caches too aggressively) ──
function sendPageNoCache(req, res, viewName) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'views', viewName));
}

app.get('/dashboard', (req, res) => sendPageNoCache(req, res, 'dashboard.html'));
app.get('/customers', (req, res) => sendPageNoCache(req, res, 'customers.html'));
app.get('/customer/:id', (req, res) => sendPageNoCache(req, res, 'customer-detail.html'));
app.get('/stock', (req, res) => sendPageNoCache(req, res, 'stock.html'));
app.get('/promo-settings', (req, res) => sendPageNoCache(req, res, 'promo-settings.html'));
// Đặt hàng trước — quản lý đơn chờ 07:00 ngày giao
app.get('/preorders', (req, res) => sendPageNoCache(req, res, 'preorders.html'));
app.get('/qr-settings', (req, res) => sendPageNoCache(req, res, 'qr-settings.html'));
app.get('/report-notify', (req, res) => sendPageNoCache(req, res, 'report-notify.html'));
// A4 — Quản lý phiên đăng nhập (xem / huỷ phiên từ xa)
app.get('/sessions', (req, res) => sendPageNoCache(req, res, 'sessions.html'));
// A3 — Nhật ký hệ thống (ai làm gì, lúc nào)
app.get('/audit-log', (req, res) => sendPageNoCache(req, res, 'audit-log.html'));
// Web Push cho tài xế — cấu hình + theo dõi trạng thái thiết bị
app.get('/push-notify', (req, res) => sendPageNoCache(req, res, 'push-notify.html'));
// Sổ Công nợ Gia Huy — module quản lý công nợ khách hàng
app.get('/debts', (req, res) => sendPageNoCache(req, res, 'debts.html'));
app.get('/so-cong-no', (req, res) => res.redirect('/debts'));
app.get('/purchases', (req, res) => sendPageNoCache(req, res, 'purchases.html'));
app.get('/kegs', (req, res) => sendPageNoCache(req, res, 'kegs.html'));
// A3 — Đối soát phiếu giao (khoá số liệu 1 lần, có audit log)
app.get('/delivery-recon', (req, res) => sendPageNoCache(req, res, 'delivery-recon.html'));
// /report is handled by routes/report.js (serves full HTML page)
// Lưu ý: KHÔNG có route /backup — views/backup.html đã bị gỡ bỏ (dead code).
// API backup vẫn hoạt động tại /api/backup/* (quản lý backup qua API).
// analytics, delivery, products, devices, expenses: HTML do routes/*.js (không dùng views/*.html)

// Redirect legacy /admin/* paths to clean paths
app.use('/admin', (req, res) => res.redirect(req.path === '/admin' ? '/' : req.path));

// ==================== API ROUTES ====================
// ==================== DRIVER PORTAL API ====================
// Namespace riêng /api/driver/* — có middleware requireDriver + scope theo tài xế.
// Được mount TRƯỚC apiGuard để driver guard áp dụng cho các API admin còn lại.
//
// A3 — Audit Log: ghi nhật ký tự động cho mọi thao tác MUTATION.
// Mount TRƯỚC mọi route API (kể cả Driver Portal) để không bỏ sót thao tác
// của tài xế. Middleware đọc `req.user` trong callback 'finish' (chạy SAU khi
// requireAuth đã gán) → không cần optionalAuth ở trước.
app.use('/api', require('./middleware/auditLog'));

app.use('/api/driver', requireAuth, require('./routes/api/driver'));
// API proxy cho module SALE của Admin — chạy NGUYÊN public/js/sales.js gốc.
// Shim (public/js/driver/api-shim.js) rewrite /sale/* & /api/sales/* → /api/driver/sale/*.
app.use('/api/driver/sale', requireAuth, require('./routes/api/driverSale'));

// Web Push cho tài xế — mount TRƯỚC apiGuard vì driver cần gọi /api/push/*
// (subscribe/unsubscribe/status). Phần admin dùng requireAdmin trong file.
app.use('/api/push', requireAuth, require('./routes/api/push'));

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
app.use('/api', optionalAuth, apiGuard, attachSanitizer, requireApiSession);

app.use('/api/customers', require('./routes/api/customers'));
app.use('/api/geocode', require('./routes/api/geocode'));
app.use('/api/products', require('./routes/api/products'));
app.use('/api/sales', require('./routes/api/sales'));
app.use('/api/orders', require('./routes/api/orders'));
app.use('/api/payments', require('./routes/api/payments'));
app.use('/api/stock', require('./routes/api/stock'));
app.use('/api/kegs', require('./routes/api/kegs'));
app.use('/api/analytics', require('./routes/api/analytics'));
app.use('/api/purchases', require('./routes/api/purchases'));
app.use('/api/backup', require('./routes/api/backup'));
app.use('/api/settings', require('./routes/api/settings'));
app.use('/api/devices', require('./routes/api/devices'));
app.use('/api/expenses', require('./routes/api/expenses'));
app.use('/api/session', require('./routes/api/session'));
app.use('/api/sync', require('./routes/api/sync'));
app.use('/api/state', require('./routes/api/state'));
app.use('/api/routing', require('./routes/api/routing'));

// Business Features APIs
app.use('/api/batch', require('./routes/api/batch'));
app.use('/api/debts', require('./routes/api/debts'));
// Sổ Công nợ Gia Huy — module quản lý công nợ (ledger append-only + đối soát)
// Sepay — gạch nợ công nợ tự động (webhook public đã mount ở /webhook/sepay)
// Mount TRƯỚC /api/debt-ledger để không bị router chung "nuốt" path.
app.use('/api/debt-ledger/sepay', require('./routes/api/sepay'));
// Phase 2K — Catalog + Mapping của BeerZaloHub (ADDITIVE, không đụng
// endpoint cũ /notify/customer-groups*).
app.use('/api/debt-ledger/phase2k', require('./routes/api/debtLedgerPhase2K'));
app.use('/api/debt-ledger', require('./routes/api/debtLedger'));
app.use('/api/promotions', require('./routes/api/promotions'));
// Đặt hàng trước (pre-order) — chỉ Admin. Đơn chờ 07:00 ngày giao mới được
// đẩy vào giao hàng (ghi nhận doanh thu + gán tài xế).
app.use('/api/preorders', require('./routes/api/preorders'));
app.use('/api/segments', require('./routes/api/segments'));
app.use('/api/sales-staff', require('./routes/api/sales-staff'));

// Báo cáo tự động qua Zalo/Telegram — requireAdmin nằm trong file
app.use('/api/report-notify', require('./routes/api/reportNotify'));

// A4 — Quản lý phiên đăng nhập (xem / huỷ phiên từ xa). requireAdmin trong file.
app.use('/api/sessions', require('./routes/api/sessions'));

// A3 — Nhật ký thao tác (ai làm gì, lúc nào). requireAdmin trong file.
app.use('/api/audit-log', require('./routes/api/auditLog'));

// Admin-only APIs — hồ sơ tài xế + lương tháng (mount TRƯỚC /api/admin để
// các path /api/admin/driver-staff/* được router riêng xử lý trước)
app.use('/api/admin/driver-staff', require('./routes/api/driverStaff'));
// Admin-only APIs — quản lý khu vực giao hàng & phân công tài xế
app.use('/api/admin/regions', require('./routes/api/regions'));
// Admin-only APIs — quản lý tài khoản tài xế (requireAdmin trong file)
app.use('/api/admin', require('./routes/api/admin'));

// Danh mục khu vực (đọc — dùng cho form khách hàng + bộ lọc + Driver Portal)
app.use('/api/regions', require('./routes/api/regionCatalog'));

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

// ==================== AUTH CHECK ====================
app.get('/api/auth/me', (req, res) => {
  const cookieToken = req.cookies?.[AUTH_CONFIG.cookieName];
  const headerToken = req.headers.authorization?.replace('Bearer ', '');
  const token = cookieToken || headerToken;
  if (!token) return res.status(401).json({ loggedIn: false });
  const session = getSession(token);
  if (!session) return res.status(401).json({ loggedIn: false });
  res.json({ loggedIn: true, username: session.username });
});

// ==================== WEBHOOK DEPLOY (moved above) ====================
// Both /deploy and /webhook/deploy are registered above (before the JSON body parser).
// See handleDeployWebhook() for the unified implementation.

// ==================== HEALTH CHECK ====================
app.get('/api/ping', (req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

// ==================== COMPREHENSIVE HEALTH CHECK ====================
app.get('/health', async (req, res) => {
  const checks = { ok: true, timestamp: new Date().toISOString(), checks: {} };
  const status = { http: 200 };

  // Đọc state deploy từ đĩa (deploy.sh ghi state sau PM2 restart, lúc này
  // process Node cũ đã chết nên không cập nhật được in-memory).
  await refreshDeployStateFromDisk();

  // DB check
  try {
    const row = db.prepare('SELECT 1 as ping').get();
    checks.checks.database = { ok: row && row.ping === 1, mode: db.pragma('journal_mode')[0].journal_mode };
  } catch (e) {
    checks.checks.database = { ok: false, error: e.message };
    checks.ok = false;
    status.http = 503;
  }

  // WAL size check (should be < 5MB under normal operation)
  try {
    const walPath = path.join(__dirname, 'database.sqlite-wal');
    if (fs.existsSync(walPath)) {
      const walSize = fs.statSync(walPath).size;
      checks.checks.wal = { ok: walSize < 5 * 1024 * 1024, size_bytes: walSize };
    } else {
      checks.checks.wal = { ok: true, note: 'no WAL file' };
    }
  } catch (e) {
    checks.checks.wal = { ok: false, error: e.message };
  }

  // Backup check — most recent backup age
  // Supports both legacy backup/ (pattern: backup-*.db) and current backups/ (pattern: database_*.sqlite.gz)
  try {
    const projectRoot = __dirname;
    const candidateDirs = [
      path.join(projectRoot, 'backups'),
      path.join(projectRoot, 'backup'),
    ];
    const allFiles = [];
    for (const dir of candidateDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        const full = path.join(dir, f);
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) continue;
          // Accept legacy pattern (backup-YYYY-MM-DD-HHMM.db) or current pattern (database_YYYYMMDD_HHMMSS.sqlite.gz)
          const isLegacy = f.startsWith('backup-') && f.endsWith('.db');
          const isCurrent = f.startsWith('database_') && (f.endsWith('.sqlite') || f.endsWith('.sqlite.gz') || f.endsWith('.db'));
          if (isLegacy || isCurrent) {
            allFiles.push({ name: f, dir, time: st.mtime });
          }
        } catch (_) {}
      }
    }
    allFiles.sort((a, b) => b.time - a.time);
    if (allFiles.length > 0) {
      const latest = allFiles[0];
      const ageHours = (Date.now() - latest.time.getTime()) / (1000 * 60 * 60);
      checks.checks.backup = {
        ok: ageHours < 26,
        last_file: latest.name,
        last_dir: path.basename(latest.dir),
        age_hours: Math.round(ageHours * 10) / 10,
      };
      if (ageHours > 26) { checks.ok = false; status.http = 503; }
    } else {
      checks.checks.backup = { ok: false, note: 'no backup files found' };
      checks.ok = false;
    }
  } catch (e) {
    checks.checks.backup = { ok: false, error: e.message };
    checks.ok = false;
  }

  // Auto-deploy info (for monitoring)
  checks.checks.deploy = {
    status: deployState.status,
    last_at: deployState.last_deploy_at,
    last_commit: deployState.commit,
    trigger: deployState.trigger,
    rate_limit_active: deployState.rate_limit_until ? Date.now() < deployState.rate_limit_until : false,
  };

  // Memory usage
  const mem = process.memoryUsage();
  checks.checks.memory = {
    heapUsed_mb: Math.round(mem.heapUsed / 1024 / 1024),
    heapTotal_mb: Math.round(mem.heapTotal / 1024 / 1024),
    rss_mb: Math.round(mem.rss / 1024 / 1024),
  };

  res.status(status.http).json(checks);
});

// ==================== CLOUD DISCOVERY ====================
app.get('/api/discover', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);

  const { deviceId } = req.query;
  const isCloudServer = process.env.IS_CLOUD_SERVER === 'true' || process.env.CLOUD_MODE === 'true';

  const interfaces = os.networkInterfaces();
  const lanIPs = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        lanIPs.push(iface.address);
      }
    }
  }

  if (isCloudServer && deviceId) {
    try {
      db.prepare(`INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)`)
        .run(`device_last_seen_${deviceId}`, new Date().toJSON());
    } catch {}
  }

  const cloudDomain = process.env.CLOUD_DOMAIN || null;
  const primaryUrl = cloudDomain || (lanIPs.length > 0 ? `http://${lanIPs[0]}:${PORT}` : null);

  res.json({
    cloud: true,
    name: DISTRIBUTOR_NAME,
    lanIPs,
    url: primaryUrl,
    domain: cloudDomain,
    isCloudServer,
    serverTime: new Date().toISOString()
  });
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

// Load deploy state from previous run (if any)
loadDeployState().then(() => {
  logger.info('Deploy state loaded', { status: deployState.status });
}).catch((e) => {
  logger.warn('Deploy state load failed', { error: e.message });
});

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
