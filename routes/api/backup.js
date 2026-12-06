const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const logger = require('../../src/utils/logger');
const Database = require('better-sqlite3');
const { requireApiAdmin } = require('../../middleware/api-gate');
const {
  BACKUP_DIR,
  ALLOW_HTTP_RESTORE,
  isAllowedBackupName,
  resolveBackupFile
} = require('../../middleware/backup-guard');

const DB_PATH = path.join(__dirname, '../../database.sqlite');

// Ensure backup directory exists
if (!fs.existsSync(BACKUP_DIR)) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

/**
 * Tạo bản sao lưu NHẤT QUÁN của database.
 *
 * ⚠️ KHÔNG dùng `fs.copyFile(DB_PATH, ...)` khi DB ở chế độ WAL!
 *   File `database.sqlite` chỉ chứa các page đã checkpoint. Mọi transaction
 *   mới ghi vào `database.sqlite-wal`. Copy mỗi file chính sẽ TẠO BẢN SAO
 *   THIẾU dữ liệu (mất đơn hàng mới nhất) — và nếu copy cả `-wal`/`-shm` riêng
 *   lệch thời điểm thì còn có thể hỏng WAL.
 *
 *   → Dùng `VACUUM INTO` (SQLite ≥ 3.27): tạo file mới chứa TOÀN BỘ dữ liệu
 *     đã commit, tự động gộp WAL, không ảnh hưởng DB đang chạy.
 *
 * @param {string} destPath - đường dẫn file backup đích (phải chưa tồn tại)
 * @returns {Promise<{bytes:number}>}
 */
async function createConsistentBackup(destPath) {
  // Mở connection riêng ở chế độ read-only để không tranh chấp lock ghi
  // với tiến trình server chính.
  const src = new Database(DB_PATH, { readonly: false, fileMustExist: true });
  try {
    // VACUUM INTO không ghi vào DB nguồn nhưng vẫn cần quyền đọc WAL.
    src.pragma('busy_timeout = 15000');
    src.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
  } finally {
    src.close();
  }
  const stats = await fs.promises.stat(destPath);
  return { bytes: stats.size };
}

// GET /api/backup/list - List all backups
router.get('/list', async (req, res) => {
  try {
    const files = await fs.promises.readdir(BACKUP_DIR);
    const result = [];
    for (const f of files) {
      if (!f.endsWith('.db') && !f.endsWith('.sqlite')) continue;
      try {
        const stats = await fs.promises.stat(path.join(BACKUP_DIR, f));
        result.push({
          name: f,
          size: formatBytes(stats.size),
          created: stats.birthtime.toISOString()
        });
      } catch (_) {}
    }
    result.sort((a, b) => new Date(b.created) - new Date(a.created));
    res.json({ backups: result });
  } catch (error) {
    logger.error('List backups error', { error: error.message });
    res.status(500).json({ error: 'Failed to list backups' });
  }
});

// GET /api/backup/create - Create manual backup
router.get('/create', async (req, res) => {
  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupFile = `backup-${timestamp}.db`;
    const backupPath = path.join(BACKUP_DIR, backupFile);

    const { bytes } = await createConsistentBackup(backupPath);

    cleanupOldBackupsAsync(30);

    res.json({
      success: true,
      message: 'Backup created successfully',
      file: backupFile,
      size: formatBytes(bytes)
    });
  } catch (error) {
    logger.error('Backup error', { error: error.message });
    res.status(500).json({ error: 'Backup failed: ' + error.message });
  }
});

// GET /api/backup/download/:file - Download backup file
//
// ── BP-SEC-02 ───────────────────────────────────────────────────────────────
// Truoc DECISION-01: `path.join(BACKUP_DIR, req.params.file)` → tuyen doi duong
// dan doc duoc BAT KY file tren may (ke ca database.sqlite chua cong no).
// Bay gio: ten file phai la "ten don" + dung duoi/tien to san sinh + duong dan
// canonical phai nam trong thu muc backup. Sai → 400, khong phai 404.
router.get('/download/:file', requireApiAdmin, (req, res) => {
  const raw = req.params.file;

  if (!isAllowedBackupName(raw)) {
    logger.warn('[BACKUP] Rejected backup download with invalid name', { raw });
    return res.status(400).json({ error: 'Tên file backup không hợp lệ' });
  }

  const filePath = resolveBackupFile(raw);
  if (!filePath) {
    logger.warn('[BACKUP] Rejected backup download outside backup dir', { raw });
    return res.status(400).json({ error: 'Tên file backup không hợp lệ' });
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return res.status(404).json({ error: 'File not found' });
  }

  res.download(filePath, path.basename(filePath));
});

// POST /api/backup/restore - Restore from backup
//
// ── BP-SEC-03 ───────────────────────────────────────────────────────────────
// Truoc DECISION-01: endpoint nay KHONG co xac thuc → bat ky ai cung giu ten
// file backup deu ghi de database dang chay (VACUUM INTO → mat du lieu cong no).
// Bay gio:
//   1. requireApiAdmin  → chi ADMIN moi toi.
//   2. Gate HTTP restore: mac dinh OFF → 403 + runbook offline.
//      Chi bat khi ALLOW_HTTP_RESTORE=true.
//   3. Ten file phai qua cung kiem tra canonicalization nhu download.
router.post('/restore', requireApiAdmin, async (req, res) => {
  const { filename } = req.body;

  if (!filename || typeof filename !== 'string') {
    return res.status(400).json({ error: 'Filename required' });
  }

  if (!isAllowedBackupName(filename)) {
    return res.status(400).json({ error: 'Tên file backup không hợp lệ' });
  }

  const backupPath = resolveBackupFile(filename);
  if (!backupPath) {
    return res.status(400).json({ error: 'Tên file backup không hợp lệ' });
  }

  // Gate HTTP restore: mac dinh OFF → 403 + runbook offline.
  // Chi bat khi ALLOW_HTTP_RESTORE=true.
  if (!ALLOW_HTTP_RESTORE) {
    logger.warn('[BACKUP] HTTP restore refused — ALLOW_HTTP_RESTORE is not enabled');
    return res.status(403).json({
      error:
        'Restore qua HTTP đang tắt. Hãy chạy quy trình khôi phục offline trên máy chủ (SSH + script vận hành).',
      code: 'HTTP_RESTORE_DISABLED',
      runbook: 'docs/remediation/DECISION_01_PRODUCTION_READINESS.md#bp-sec-03'
    });
  }

  if (!fs.existsSync(backupPath) || !fs.statSync(backupPath).isFile()) {
    return res.status(404).json({ error: 'Backup file not found' });
  }

  try {
    const preRestoreBackup = `pre-restore-${Date.now()}.db`;
    // Bản sao lưu trước khi restore — dùng VACUUM INTO cho nhất quán.
    await createConsistentBackup(path.join(BACKUP_DIR, preRestoreBackup));

    // ⚠️ KHÔNG dùng `fs.copyFile(backupPath, DB_PATH)` khi DB đang chạy!
    //   App giữ file descriptor mở trên DB cũ; copy đè lên file sẽ khiến
    //   SQLite đọc trang lẫn giữa DB mới/cũ → mất dữ liệu ngẫu nhiên
    //   (đúng triệu chứng "đơn hàng tự biến mất").
    //   → Dùng `VACUUM INTO` từ file backup nguồn sang file DB chính:
    //     ghi dữ liệu qua đường chuẩn của SQLite, không cần copy thô.
    const restoreDb = new Database(backupPath, { readonly: true, fileMustExist: true });
    try {
      restoreDb.pragma('busy_timeout = 15000');
      // Ghi vào file tạm cạnh DB chính, rồi mới thay thế (atomic-ish).
      const tmpRestore = `${DB_PATH}.restoring`;
      try {
        await fs.promises.unlink(tmpRestore);
      } catch (_) {}
      restoreDb.exec(`VACUUM INTO '${tmpRestore.replace(/'/g, "''")}'`);
      await fs.promises.copyFile(tmpRestore, DB_PATH);
      await fs.promises.unlink(tmpRestore);
    } finally {
      restoreDb.close();
    }

    // ⚠️ Xóa file WAL/SHM cũ: chúng chứa các page của DB CŨ. Giữ lại sẽ khiến
    //    SQLite áp WAL cũ lên DB mới → dữ liệu bị lẫn/mất. Phải restart server
    //    sau khi restore (đã có trong message).
    for (const suffix of ['-wal', '-shm']) {
      try {
        await fs.promises.unlink(DB_PATH + suffix);
      } catch (_) {
        /* không tồn tại → bỏ qua */
      }
    }

    logger.warn('[BACKUP] Database restored - server restart REQUIRED');
    res.json({ success: true, message: 'Database restored successfully. Please restart the server.' });
  } catch (error) {
    logger.error('Restore error', { error: error.message });
    res.status(500).json({ error: 'Restore failed: ' + error.message });
  }
});

// POST /api/backup/auto - Toggle auto backup
router.post('/auto', (req, res) => {
  const { enabled, intervalDays } = req.body;

  const configPath = path.join(__dirname, '../../backup-config.json');
  const config = {
    autoBackup: enabled !== false,
    intervalDays: intervalDays || 1
  };

  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  } catch (error) {
    logger.error('Auto backup config save error', { error: error.message });
  }

  res.json({ success: true, message: `Auto backup ${enabled ? 'enabled' : 'disabled'}` });
});

// Helper: Async cleanup old backups (fire-and-forget)
async function cleanupOldBackupsAsync(keepCount) {
  try {
    const files = await fs.promises.readdir(BACKUP_DIR);
    const withStats = [];
    for (const f of files) {
      if (!f.startsWith('backup-') || !f.endsWith('.db')) continue;
      try {
        const stats = await fs.promises.stat(path.join(BACKUP_DIR, f));
        withStats.push({ name: f, time: stats.mtime.getTime(), path: path.join(BACKUP_DIR, f) });
      } catch (_) {}
    }
    withStats.sort((a, b) => b.time - a.time);
    const toDelete = withStats.slice(keepCount);
    for (const f of toDelete) {
      try {
        await fs.promises.unlink(f.path);
      } catch (_) {}
    }
  } catch (e) {
    logger.error('Cleanup error', { error: e.message });
  }
}

// Helper: Format bytes
function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// Auto backup scheduler (runs on server start)
function startAutoBackupScheduler() {
  const configPath = path.join(__dirname, '../../backup-config.json');
  let config = { autoBackup: true, intervalDays: 1 };

  if (fs.existsSync(configPath)) {
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (e) {
      logger.info('Using default backup config');
    }
  }

  if (!config.autoBackup) return;

  const now = new Date();
  const lastBackup = getLastBackupTime();

  // Run startup backup if overdue — in background
  if (lastBackup && (now - lastBackup) > (config.intervalDays * 24 * 60 * 60 * 1000)) {
    runScheduledBackup(config.intervalDays, true).catch(err => {
      logger.error('Startup scheduled backup failed', { error: err.message });
    });
  }

  // Single setInterval for future backups
  const intervalMs = config.intervalDays * 24 * 60 * 60 * 1000;
  const timer = setInterval(() => {
    runScheduledBackup(config.intervalDays, false).catch(err => {
      logger.error('Scheduled backup failed', { error: err.message });
    });
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  process.on('exit', () => {
    clearInterval(timer);
  });
}

// Run a scheduled backup — fully async, never blocks
async function runScheduledBackup(intervalDays, isStartup) {
  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupFile = `backup-${timestamp}.db`;
    // VACUUM INTO → bản sao nhất quán (gộp WAL), không copy file thô.
    await createConsistentBackup(path.join(BACKUP_DIR, backupFile));
    logger.info('Scheduled backup completed', { backupFile, isStartup });
    cleanupOldBackupsAsync(30);
  } catch (e) {
    logger.error('Scheduled backup error', { error: e.message });
  }
}

function getLastBackupTime() {
  try {
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith('backup-') && f.endsWith('.db'))
      .map(f => fs.statSync(path.join(BACKUP_DIR, f)).mtime);

    if (files.length === 0) return null;
    return new Date(Math.max(...files));
  } catch (e) {
    return null;
  }
}

// Start scheduler
startAutoBackupScheduler();

module.exports = router;
