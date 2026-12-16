const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  KEEP_DAYS,
  cutoffDay,
  fileDay,
  pruneBackupDir
} = require('../src/utils/backupRetention');

describe('backup retention — 7 ngày gần nhất', () => {
  const now = new Date('2026-12-16T08:00:00+07:00');

  test('mốc giữ là hôm nay lùi 6 ngày (đủ 7 ngày)', () => {
    expect(KEEP_DAYS).toBe(7);
    expect(cutoffDay(now)).toBe('2026-12-10');
  });

  test('ngày lấy từ tên file, không lấy từ mtime', () => {
    const copiedLater = new Date('2026-12-16T00:00:00+07:00').getTime();
    expect(fileDay('db_2026-08-31.sqlite', copiedLater)).toBe('2026-08-31');
    expect(fileDay('database_20261215_030001.sqlite.gz', copiedLater)).toBe('2026-12-15');
    expect(fileDay('backup-2026-12-12T02-00-00.db', copiedLater)).toBe('2026-12-12');
  });

  test('xóa bản cũ hơn 10/12, giữ database.sqlite và bản trong cửa sổ 7 ngày', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beer-backup-'));
    const keep = ['database.sqlite', 'db_2026-12-10.sqlite', 'db_2026-12-15.sqlite', 'backup-2026-12-12T01-00-00.db'];
    const drop = ['db_2026-12-09.sqlite', 'database_20260831_030027.sqlite.gz', 'server-backup-2026-11-23.db'];
    for (const name of [...keep, ...drop]) {
      fs.writeFileSync(path.join(dir, name), 'x');
    }

    const { cutoff, removed } = pruneBackupDir(dir, now);

    expect(cutoff).toBe('2026-12-10');
    expect(removed.sort()).toEqual(drop.sort());
    for (const name of keep) {
      expect(fs.existsSync(path.join(dir, name))).toBe(true);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
