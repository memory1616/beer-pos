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

const { candidateDirs, removeTestDbsRetry } = require('./helpers/testDbDir');

module.exports = async () => {
  const repoRoot = path.join(__dirname, '..');
  for (const dir of candidateDirs(repoRoot)) {
    await removeTestDbsRetry(dir);
  }
};
