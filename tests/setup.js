/**
 * Jest setup for Beer POS tests
 *
 * QUAN TRỌNG: mỗi test file chạy trên một BẢN SAO của database.sqlite.
 * Trước đây test require('../database') → ghi thẳng vào DB thật, khiến
 * dữ liệu test lẫn vào dữ liệu vận hành (đơn giả, công nợ, keg tx...).
 * Nay mỗi file có DB riêng trong thư mục tạm → DB thật không bị ảnh hưởng.
 *
 * ⚠️ FAIL-CLOSED (2026-11-29):
 *   Trước đây khi copy DB thất bại (ví dụ `ENOSPC: no space left on device`),
 *   `DB_PATH` KHÔNG được set → `database.js` mở đúng `database.sqlite` THẬT
 *   → test GHI ĐÈ dữ liệu vận hành mà không ai hay biết.
 *   Nay: không tạo được DB riêng → THROW, dừng test ngay, KHÔNG bao giờ chạm
 *   vào DB thật.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// Set test environment
process.env.NODE_ENV = 'test';

// Tắt các cron job nền (backup 2AM...) trong test: cron giữ event loop sống
// khiến `jest` không tự thoát sau khi chạy xong.
process.env.DISABLE_BACKGROUND_JOBS = '1';

// Increase timeout for database tests
jest.setTimeout(10000);

const SRC_DB = path.join(__dirname, '..', 'database.sqlite');

function fail(msg, cause) {
  const err = new Error(
    `[jest setup] KHÔNG THỂ tạo DB test riêng — ĐÃ DỪNG TEST để bảo vệ DB vận hành.\n` +
      `  Lý do: ${msg}\n` +
      `  Hành động cần làm: giải phóng dung lượng ổ đĩa (${os.tmpdir()}) rồi chạy lại.\n` +
      `  TUYỆT ĐỐI KHÔNG bỏ qua bước này — nếu không, test sẽ ghi vào ` +
      `database.sqlite THẬT và làm hỏng dữ liệu vận hành.` +
      (cause ? `\n  Chi tiết: ${cause.message}` : '')
  );
  err.code = 'JEST_TEST_DB_SETUP_FAILED';
  throw err;
}

if (fs.existsSync(SRC_DB)) {
  try {
    const dir = path.join(os.tmpdir(), 'beer-tests');
    fs.mkdirSync(dir, { recursive: true });

    const testDb = path.join(
      dir,
      `test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sqlite`
    );
    fs.copyFileSync(SRC_DB, testDb);

    // Xóa các file WAL/SHM đi kèm (nếu có) để tránh đọc dữ liệu chưa checkpoint
    for (const suffix of ['-wal', '-shm']) {
      const f = testDb + suffix;
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch (e) { /* ignore */ }
      }
    }

    // Xác nhận bản sao đọc được — nếu không, KHÔNG được chạy test.
    const fsStat = fs.statSync(testDb);
    if (fsStat.size <= 0) {
      fail('Bản sao DB rỗng (0 byte).');
    }

    process.env.DB_PATH = testDb;
  } catch (e) {
    fail('Không copy được database.sqlite sang thư mục tạm.', e);
  }
} else {
  // Không có DB nguồn → để database.js tự tạo DB MỚI (rỗng) trong thư mục tạm.
  // Tuyệt đối KHÔNG để DB_PATH trỏ về DB thật.
  try {
    const dir = path.join(os.tmpdir(), 'beer-tests');
    fs.mkdirSync(dir, { recursive: true });
    const testDb = path.join(
      dir,
      `empty-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sqlite`
    );
    process.env.DB_PATH = testDb;
  } catch (e) {
    fail('Không tạo được DB test rỗng trong thư mục tạm.', e);
  }
}
