/**
 * Backup Guard — path canonicalization & safe-restore gate (BP-SEC-02, BP-SEC-03)
 * -----------------------------------------------------------------------------
 * ## BP-SEC-02 — Path traversal qua /api/backup/download/:file
 *
 * Code cu: `path.join(BACKUP_DIR, req.params.file)` — khai bao tam duong dan
 * nhu `../../etc/passwd` se tro ra ngoai thu muc backup va doc duoc bat ky file
 * nao tren may chu (ke ca `database.sqlite` chua toan bo du lieu cong no).
 *
 * Fix: KHONG bao gio ghep path tu user input ma khong kiem tra. Quy trinh:
 *   1. ten file phai la "ten don" — khong chua separator, khong chua null byte,
 *      khong phai `.` hoac `..`;
 *   2. ten file phai khop whitelist duoi phai (`allowlist`, khong phai blacklist);
 *   3. `path.resolve` + kiem tra `resolved` nam trong `path.resolve(BACKUP_DIR)`;
 *   4. `fs.realpath` neu file ton tai, de chan symlink tro ra ngoai.
 *
 * ## BP-SEC-03 — Restore khong xac thuc
 *
 * Restore ghi de database dang chay → mat du lieu cong no. Fix theo nguyen tac
 * "fail-closed": mac dinh KHONG cho phep restore qua HTTP. Chi khi
 * `ALLOW_HTTP_RESTORE=true` moi bat. Mac dinh tra 403 kem runbook offline.
 */
const fs = require('fs');
const path = require('path');

const BACKUP_DIR = path.join(__dirname, '..', 'backup');

/**
 * Duoi file duoc phep download. KHONG dung mo rong duoi (vi du `.db.gz`)
 * neu khong can — moi duoi them = mot duong sang moi.
 */
const ALLOWED_BACKUP_EXTENSIONS = Object.freeze(['.db', '.sqlite']);

/**
 * Tien to ten file backup duoc phep. Chi nhung file do chinh he thong BACKUP
 * tao ra moi download duoc — tranh viec attacker doi ten file lai.
 *
 * - `backup-<timestamp>.db`       — backup tu dong + backup thu cong
 * - `pre-restore-<timestamp>.db`  — ban sao luu truoc khi restore
 * - `database_<timestamp>.sqlite` — backup theo lich (may tao rieng)
 */
const ALLOWED_BACKUP_PREFIXES = Object.freeze([
  'backup-',
  'pre-restore-',
  'database_'
]);

/**
 * Gate restore qua HTTP. Mac dinh OFF.
 * Chi bat khi chay doi voi muc dich khoan cua, co backup truoc, va co rollback.
 */
const ALLOW_HTTP_RESTORE = process.env.ALLOW_HTTP_RESTORE === 'true';

/**
 * Ten file co hop le (khong duyet duong dan)?
 *
 * @param {string} name
 * @returns {boolean}
 */
function isAllowedBackupName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (trimmed.length > 255) return false;

  // Khong chua null byte.
  if (trimmed.includes('\0')) return false;

  // Khong chua separator nao (phai la "ten file don").
  if (trimmed.includes('/') || trimmed.includes('\\')) return false;
  if (path.sep && trimmed.includes(path.sep)) return false;
  if (path.posix.sep && trimmed.includes(path.posix.sep)) return false;

  // Khong phai "." / "..".
  if (trimmed === '.' || trimmed === '..') return false;

  // Ten file phai bat dau bang ky tu hop le (Windows: khong ky tu dac biet).
  if (!/^[A-Za-z0-9._-]+$/.test(trimmed)) return false;

  // Phai co duoi hop le.
  const ext = path.extname(trimmed).toLowerCase();
  if (!ALLOWED_BACKUP_EXTENSIONS.includes(ext)) return false;

  // Phai co tien to san sinh boi he thong backup.
  if (!ALLOWED_BACKUP_PREFIXES.some((p) => trimmed.startsWith(p))) return false;

  return true;
}

/**
 * Resolve ten file backup thanh duong dan tuyet doi, hoac null neu khong an toan.
 *
 * @param {string} name
 * @param {string} [baseDir]
 * @returns {string|null}
 */
function resolveBackupFile(name, baseDir = BACKUP_DIR) {
  if (!isAllowedBackupName(name)) return null;

  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, name.trim());

  // Phai nam ngay trong thu muc backup.
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;

  // Chan symlink tro ra ngoai (neu file ton tai).
  try {
    if (fs.existsSync(resolved)) {
      const real = fs.realpathSync(resolved);
      const realBase = fs.existsSync(base) ? fs.realpathSync(base) : base;
      if (real !== realBase && !real.startsWith(realBase + path.sep)) return null;
    }
  } catch (_) {
    return null;
  }

  return resolved;
}

module.exports = {
  BACKUP_DIR,
  ALLOWED_BACKUP_EXTENSIONS,
  ALLOWED_BACKUP_PREFIXES,
  ALLOW_HTTP_RESTORE,
  isAllowedBackupName,
  resolveBackupFile
};
