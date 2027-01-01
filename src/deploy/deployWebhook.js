/**
 * Deploy webhook (GitHub HMAC + token) + deploy status/log APIs.
 *
 * Tách khỏi `server.js` (audit vòng 5). Gọi từ server.js:
 *   const deploy = require('./src/deploy/deployWebhook')(app);
 *   // deploy.getState() / deploy.refreshFromDisk() dùng cho /health.
 *
 * ============================================================
 * DEPLOY WEBHOOK - Gộp cả 2 endpoint (/deploy và /webhook/deploy)
 * ============================================================
 * - GitHub webhook: POST /deploy  (verify HMAC SHA256 + x-hub-signature-256)
 * - Custom token:  POST /webhook/deploy  (Bearer token)
 * - Status:        GET /deploy/status  (trạng thái deploy hiện tại)
 * - Log tail:      GET /deploy/log     (xem 100 dòng log gần nhất)
 *
 * Tính năng:
 *   - Lock file chống concurrent deploy (PID tracking)
 *   - Idempotency: cùng X-Deploy-ID bỏ qua trong vòng 5 phút
 *   - Rate limit: 1 deploy / 30 giây
 *   - Tự động chạy deploy.sh ở background, trả lời webhook ngay
 *   - Log deploy ra logs/deploy-webhook.log
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { spawn } = require('child_process');

const logger = require('../utils/logger');

const ROOT = path.join(__dirname, '..', '..');
const fsPromises = fs.promises;

const GITHUB_WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET || '';
const DEPLOY_WEBHOOK_SECRET = process.env.DEPLOY_WEBHOOK_SECRET || null;
const DEPLOY_LOCK_FILE = '/tmp/beerpos-deploy.lock';
const DEPLOY_STATE_FILE = path.join(ROOT, 'logs', 'deploy-state.json');
const DEPLOY_LOG_FILE = path.join(ROOT, 'logs', 'deploy-webhook.log');
const DEPLOY_IDEMPOTENCY_TTL_MS = 5 * 60 * 1000; // 5 phút
const DEPLOY_RATE_LIMIT_MS = 30 * 1000; // 30 giây

// ── Deploy state (in-memory + persisted to file) ────────────────
let deployState = {
  status: 'idle', // idle | running | success | failed
  pid: null,
  started_at: null,
  finished_at: null,
  trigger: null, // github | token | manual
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
    await fsPromises.appendFile(DEPLOY_LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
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
  const deployScript = path.join(ROOT, 'deploy', 'deploy.sh');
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
    // ── Detach deploy.sh khỏi process tree của Node ──────────────────────
    // deploy.sh kết thúc bằng `pm2 restart beer-pos` → giết CHÍNH process Node
    // đang chạy webhook này. Nếu deploy.sh là con trực tiếp (execFile), PM2
    // gửi SIGTERM/SIGINT cho cả nhóm process → deploy.sh chết giữa chừng với
    // "Script interrupted by SIGINT" và app có thể dừng ở trạng thái dở dang.
    //
    // → Dùng `setsid` tạo session/process group MỚI + nohup + stdio ra file:
    //   deploy sống độc lập, chạy hết kể cả khi Node bị restart.
    // → Trạng thái cuối do chính deploy.sh ghi (write_deploy_state).
    const logFile = path.join(ROOT, 'logs', 'deploy-runner.log');
    let fd = 'ignore';
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fd = fs.openSync(logFile, 'a');
    } catch (e) {
      logger.warn('Cannot open deploy runner log', { error: e.message });
    }

    const hasSetsid = fs.existsSync('/usr/bin/setsid') || fs.existsSync('/bin/setsid');
    const cmd = hasSetsid ? 'setsid' : 'nohup';
    const args = hasSetsid
      ? ['bash', deployScript]
      : [deployScript];

    try {
      const child = spawn(cmd, args, {
        cwd: ROOT,
        detached: true,
        stdio: ['ignore', fd, fd],
        env: { ...process.env, DEPLOY_TRIGGER: trigger, DEPLOY_ID: deployId },
      });
      child.unref();
      // Chặn deploy dồn dập: đặt rate limit ngay khi dispatch (deploy chạy
      // detached nên Node không biết lúc kết thúc; lock file vẫn chặn song song).
      deployState.rate_limit_until = Date.now() + DEPLOY_RATE_LIMIT_MS;
      saveDeployState();
      logger.info('Deploy detached', { pid: child.pid, via: cmd, deployId });
      appendDeployLog(`DEPLOY DISPATCHED (detached) pid=${child.pid} via=${cmd} id=${deployId}`);
      return resolve({ success: true, detached: true, pid: child.pid });
    } catch (e) {
      deployState.status = 'failed';
      deployState.error = e.message;
      deployState.finished_at = new Date().toISOString();
      saveDeployState();
      logger.error('Detached deploy spawn failed', { error: e.message });
      return resolve({ success: false, error: e.message });
    }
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
    // Fail closed: nếu chưa cấu hình secret thì TỪ CHỐI, không cho deploy ẩn danh.
    if (!DEPLOY_WEBHOOK_SECRET) {
      logger.warn('Token deploy rejected: DEPLOY_WEBHOOK_SECRET not configured');
      return res.status(503).json({ error: 'NO_SECRET', message: 'DEPLOY_WEBHOOK_SECRET not configured' });
    }
    if (token !== DEPLOY_WEBHOOK_SECRET) {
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
  const message = payload.message || payload.head_commit?.message || null;
  // Idempotency theo commit SHA khi có: replay cùng webhook (cùng commit)
  // trong TTL bị bỏ qua thay vì tạo deployId ngẫu nhiên vô hiệu hoá chống replay.
  const deployId =
    payload.after ||
    payload.head_commit?.id ||
    payload.deploy_id ||
    req.get('x-deploy-id') ||
    `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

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

module.exports = function installDeployWebhook(app) {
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
    const token = authHeader?.replace(/^Bearer\s+/i, '') || req.body?.token;
    await handleDeployWebhook(req, res, { trigger: 'token', token });
  });

  // ── Sepay webhook: POST /webhook/sepay ──────────────────────────
  // Nhận giao dịch ngân hàng → gạch nợ công nợ tự động.
  // PUBLIC (không cần đăng nhập) nhưng BẮT BUỘC xác thực HMAC/API key.
  // Mount ở đây (trước auth guard + rate limit /api) vì Sepay gọi từ ngoài.
  app.use('/webhook/sepay', require('../../routes/sepayWebhook'));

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

  // Load deploy state from previous run (if any)
  loadDeployState()
    .then(() => {
      logger.info('Deploy state loaded', { status: deployState.status });
    })
    .catch((e) => {
      logger.warn('Deploy state load failed', { error: e.message });
    });

  return {
    getState: () => deployState,
    refreshFromDisk: refreshDeployStateFromDisk,
  };
};
