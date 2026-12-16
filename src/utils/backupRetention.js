/**
 * Giữ backup trong 7 ngày gần nhất (tính theo ngày Việt Nam).
 * Ngày lấy từ tên file (db_2026-12-15.sqlite, database_20261215_030001.sqlite.gz,
 * backup-2026-12-15T...). Không có ngày trong tên thì dùng mtime.
 */
const fs = require('fs');
const path = require('path');

const KEEP_DAYS = 7;

function vnDay(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

function shiftDay(iso, delta) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function cutoffDay(now = new Date()) {
  return shiftDay(vnDay(now), -(KEEP_DAYS - 1));
}

function fileDay(name, mtimeMs) {
  const m = String(name).match(/(20\d{2})[-_]?(\d{2})[-_]?(\d{2})/);
  if (m) {
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${m[1]}-${m[2]}-${m[3]}`;
    }
  }
  return vnDay(new Date(mtimeMs));
}

/**
 * Xóa file backup cũ hơn mốc 7 ngày. Không đụng `database.sqlite` đang chạy.
 * @returns {{cutoff: string, removed: string[]}}
 */
function pruneBackupDir(dir, now = new Date()) {
  const cutoff = cutoffDay(now);
  const removed = [];
  if (!dir || !fs.existsSync(dir)) return { cutoff, removed };

  for (const name of fs.readdirSync(dir)) {
    if (name === 'database.sqlite') continue;
    const full = path.join(dir, name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch (_) {
      continue;
    }
    if (!stat.isFile()) continue;
    const day = fileDay(name, stat.mtimeMs);
    if (day < cutoff) {
      fs.unlinkSync(full);
      removed.push(name);
    }
  }
  return { cutoff, removed };
}

module.exports = {
  KEEP_DAYS,
  vnDay,
  cutoffDay,
  fileDay,
  pruneBackupDir
};
