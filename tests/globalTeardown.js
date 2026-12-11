/**
 * Jest global teardown — dọn các file DB test tạm.
 *
 * Dọn TẤT CẢ các thư mục test DB có thể dùng (không chỉ `os.tmpdir()`),
 * vì `tests/setup.js` chọn ổ nhiều dung lượng trống nhất — có thể là
 * `D:\beer-tests` thay vì `%TEMP%\beer-tests`.
 *
 * Trên Windows, worker Jest còn giữ file handle → cần retry thay vì xoá 1 lần.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const { candidateDirs, removeTestDbsRetry } = require('./helpers/testDbDir');

module.exports = async () => {
  const repoRoot = path.join(__dirname, '..');
  for (const dir of candidateDirs(repoRoot)) {
    await removeTestDbsRetry(dir);
  }

  // Dọn thư mục log test theo PID (src/utils/logger.js) của các tiến trình đã thoát.
  try {
    const tmp = os.tmpdir();
    for (const name of fs.readdirSync(tmp)) {
      const m = /^beerpos-test-logs-(\d+)$/.exec(name);
      if (!m) continue;
      const pid = Number(m[1]);
      const alive = (() => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (e) {
          return e.code === 'EPERM';
        }
      })();
      if (!alive) {
        fs.rmSync(path.join(tmp, name), { recursive: true, force: true, maxRetries: 3 });
      }
    }
  } catch (_) {
    /* dọn log tạm là best-effort, không được làm fail test */
  }
};
