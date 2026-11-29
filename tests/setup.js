/**
 * Jest setup for Beer POS tests
 *
 * QUAN TRỌNG: mỗi test file chạy trên một BẢN SAO của database.sqlite.
 * Trước đây test require('../database') → ghi thẳng vào DB thật, khiến
 * dữ liệu test lẫn vào dữ liệu vận hành (đơn giá, công nợ, keg tx...).
 * Nay mỗi file có DB riêng trong thư mục tạm → DB thật không bị ảnh hưởng.
 *
 * ⚠️ FAIL-CLOSED (2026-11-29):
 *   Trước đây khi copy DB thất bại (ví dụ `ENOSPC: no space left on device`),
 *   `DB_PATH` KHÔNG được set → `database.js` mở đúng `database.sqlite` THẬT
 *   → test GHI ĐÈ dữ liệu vận hành mà không ai hay biết.
 *   Nay: không tạo được DB riêng → THROW, dừng test ngay, KHÔNG bao giờ chạm
 *   vào DB thật.
 *
 * ⚠️ VỊ TRÍ THƯ MỤC TẠM (2026-11-29):
 *   Mặc định `os.tmpdir()` thường nằm trên Ổ C: — trên máy dev ổ C: chỉ còn
 *   ~2 GB, trong khi mỗi test file tạo 1 bản copy `database.sqlite` và các bản
 *   copy cũ tích tụ lại gây `ENOSPC`.
 *   Nay: chọn Ổ ĐĨA có nhiều dung lượng trống nhất (ưu tiên ổ đang chứa repo),
 *   dọn file cũ quá 24h, và kiểm tra free-space tối thiểu trước khi copy.
 *   Xem `tests/helpers/testDbDir.js`. Ghi đè bằng `BEER_TEST_DB_DIR` nếu cần.
 */

const fs = require('fs');
const path = require('path');

const {
  MIN_FREE_BYTES,
  resolveTestDbDir,
  purgeStaleTestDbs,
} = require('./helpers/testDbDir');

// Set test environment
process.env.NODE_ENV = 'test';

// Tắt các cron job nền (backup 2AM...) trong test: cron giữ event loop sống
// khiến `jest` không tự thoát sau khi chạy xong.
process.env.DISABLE_BACKGROUND_JOBS = '1';

// Increase timeout for database tests
jest.setTimeout(10000);

const SRC_DB = path.join(__dirname, '..', 'database.sqlite');
const REPO_ROOT = path.join(__dirname, '..');

function fail(msg, cause) {
  const err = new Error(
    `[jest setup] KHÔNG THỂ tạo DB test riêng — ĐÃ DỪNG TEST để bảo vệ DB vận hành.\n` +
      `  Lý do: ${msg}\n` +
      `  Hành động cần làm: giải phóng dung lượng ổ đĩa (xem thư mục test DB bên dưới) rồi chạy lại.\n` +
      `  TUYỆT ĐỐI KHÔNG bỏ qua bước này — nếu không, test sẽ ghi vào ` +
      `database.sqlite THẬT và làm hỏng dữ liệu vận hành.` +
      (cause ? `\n  Chi tiết: ${cause.message}` : '')
  );
  err.code = 'JEST_TEST_DB_SETUP_FAILED';
  throw err;
}

let TEST_DIR;
try {
  TEST_DIR = resolveTestDbDir(REPO_ROOT).dir;
} catch (e) {
  fail('Không tìm được thư mục lưu DB test.', e);
}

purgeStaleTestDbs(TEST_DIR);

function newDbPath(prefix) {
  return path.join(
    TEST_DIR,
    `${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sqlite`
  );
}

if (fs.existsSync(SRC_DB)) {
  try {
    // Kiểm tra free-space tối thiểu TRƯỚC khi copy — copy thất bại giữa chừng
    // sẽ để lại file rỗng/corrupt và đốt thêm dung lượng.
    const srcSize = fs.statSync(SRC_DB).size;
    const { freeBytes } = require('./helpers/testDbDir');
    const free = freeBytes(TEST_DIR);
    if (free !== -1 && free < srcSize + MIN_FREE_BYTES) {
      fail(
        `Dung lượng trống tại "${TEST_DIR}" không đủ để copy DB ` +
          `(${Math.round(srcSize / (1024 * 1024))} MB + ` +
          `${Math.round(MIN_FREE_BYTES / (1024 * 1024))} MB dự phòng, ` +
          `còn ${Math.round(free / (1024 * 1024))} MB).`
      );
    }

    const testDb = newDbPath('test');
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
    if (e && e.code === 'JEST_TEST_DB_SETUP_FAILED') throw e;
    fail('Không copy được database.sqlite sang thư mục tạm.', e);
  }
} else {
  // Không có DB nguồn → để database.js tự tạo DB MỚI (rỗng) trong thư mục tạm.
  // Tuyệt đối KHÔNG để DB_PATH trỏ về DB thật.
  try {
    process.env.DB_PATH = newDbPath('empty');
  } catch (e) {
    fail('Không tạo được DB test rỗng trong thư mục tạm.', e);
  }
}
