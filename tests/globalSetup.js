/**
 * Jest `globalSetup` — dọn thư mục DB test TRƯỚC khi chạy test.
 *
 * ⚠️ VÌ SAO CẦN FILE NÀY (2026-11-29):
 *   Mỗi test file tạo 1 bản copy `database.sqlite` (~11 MB) trong thư mục tạm.
 *   Worker Jest giữ file handle → trên Windows file KHÔNG xoá được ngay.
 *   Khi worker kết thúc, Jest gọi `process.exit()` → hook `exit` KHÔNG fire →
 *   file cuối cùng của worker vẫn còn sót lại.
 *
 *   Hệ quả nếu không dọn: mỗi lần chạy test tích tụ thêm ~11 MB vào ổ đĩa
 *   → nhanh chóng đầy (`ENOSPC`) → `tests/setup.js` fail-closed dừng cả suite.
 *   Đây chính là nguyên nhân gốc của tình trạng ổ C: bị đầy trong dự án.
 *
 *   Giải pháp: dọn thư mục test DB ở ĐẦU mỗi lần chạy (ở đây), kết hợp với
 *   cơ chế đóng handle trong `database.js` (giảm 83 file sót → 1 file).
 */
const path = require('path');

const { candidateDirs, removeTestDbs } = require('./helpers/testDbDir');

module.exports = async () => {
  const repoRoot = path.join(__dirname, '..');
  for (const dir of candidateDirs(repoRoot)) {
    removeTestDbs(dir);
  }
};
