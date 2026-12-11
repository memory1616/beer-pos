/**
 * Health check + cloud discovery routes.
 *
 * Tách khỏi `server.js` (audit vòng 4). Gọi từ server.js:
 *   require('./routes/health')(app, {
 *     db, deployState: () => deployState, refreshDeployStateFromDisk,
 *     DISTRIBUTOR_NAME, PORT, getSession, AUTH_CONFIG,
 *   });
 *
 * Lưu ý: `deployState` trong server.js là biến `let` được gán lại, nên phải
 * truyền dạng GETTER (hàm) để luôn đọc giá trị mới nhất, không bị "đóng băng"
 * giá trị lúc require.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = function installHealthRoutes(
  app,
  {
    db,
    deployState: getDeployState,
    refreshDeployStateFromDisk,
    DISTRIBUTOR_NAME,
    PORT,
    getSession,
    AUTH_CONFIG,
  }
) {
  const ROOT = path.join(__dirname, '..');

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
      checks.checks.database = {
        ok: row && row.ping === 1,
        mode: db.pragma('journal_mode')[0].journal_mode,
      };
    } catch (e) {
      checks.checks.database = { ok: false, error: e.message };
      checks.ok = false;
      status.http = 503;
    }

    // WAL size check (should be < 5MB under normal operation)
    try {
      const walPath = path.join(ROOT, 'database.sqlite-wal');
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
      const candidateDirs = [path.join(ROOT, 'backups'), path.join(ROOT, 'backup')];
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
            const isCurrent =
              f.startsWith('database_') &&
              (f.endsWith('.sqlite') || f.endsWith('.sqlite.gz') || f.endsWith('.db'));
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
        if (ageHours > 26) {
          checks.ok = false;
          status.http = 503;
        }
      } else {
        checks.checks.backup = { ok: false, note: 'no backup files found' };
        checks.ok = false;
      }
    } catch (e) {
      checks.checks.backup = { ok: false, error: e.message };
      checks.ok = false;
    }

    // Auto-deploy info (for monitoring)
    const deployState = getDeployState();
    checks.checks.deploy = {
      status: deployState.status,
      last_at: deployState.last_deploy_at,
      last_commit: deployState.commit,
      trigger: deployState.trigger,
      rate_limit_active: deployState.rate_limit_until
        ? Date.now() < deployState.rate_limit_until
        : false,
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
    const isCloudServer =
      process.env.IS_CLOUD_SERVER === 'true' || process.env.CLOUD_MODE === 'true';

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
        db.prepare(`INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)`).run(
          `device_last_seen_${deviceId}`,
          new Date().toJSON()
        );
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
      serverTime: new Date().toISOString(),
    });
  });
};
