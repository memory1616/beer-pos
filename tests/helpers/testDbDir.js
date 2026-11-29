/**
 * Cơ chế dùng chung để chọn & dọn thư mục chứa DB test tạm.
 *
 * Bối cảnh: `os.tmpdir()` thường nằm trên Ổ C: — trên máy dev ổ C: chỉ còn
 * ~2 GB, trong khi mỗi test file tạo 1 bản copy `database.sqlite` và các bản
 * copy cũ tích tụ lại gây `ENOSPC` → test fail-closed, dừng cả suite.
 *
 * Giải pháp: chọn Ổ ĐĨA có nhiều dung lượng trống nhất (ưu tiên ổ đang chứa
 * repo), dọn file cũ quá 24h, và kiểm tra free-space tối thiểu trước khi copy.
 *
 * Ghi đè bằng biến môi trường `BEER_TEST_DB_DIR` nếu cần.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// Dung lượng trống tối thiểu cần có để copy DB + WAL/SHM + journal phụ.
const MIN_FREE_BYTES = 1024 * 1024 * 1024; // 1 GB

// Xoá bản copy cũ hơn mốc này (ms) để tránh tích tụ vô hạn.
const STALE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

/** Dung lượng trống của ổ đĩa chứa `p` (bytes). Trả về -1 nếu không xác định được. */
function freeBytes(p) {
  try {
    const st = fs.statfsSync(p);
    return st.bsize * st.bavail;
  } catch (_) {
    return -1;
  }
}

/** Thử tạo thư mục và ghi file thử → trả về true nếu ghi được. */
function isWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Các thư mục có thể chứa DB test, theo thứ tự ưu tiên:
 * 1. `BEER_TEST_DB_DIR` (ghi đè thủ công)
 * 2. Ổ chứa repo (thường là ổ dữ liệu, nhiều dung lượng hơn ổ hệ thống)
 * 3. `os.tmpdir()`
 */
function candidateDirs(repoRoot) {
  const override = process.env.BEER_TEST_DB_DIR;
  if (override) return [path.resolve(override)];

  const repoDrive = path.parse(repoRoot).root; // ví dụ "D:\"
  return [
    path.join(repoDrive, 'beer-tests'),
    path.join(os.tmpdir(), 'beer-tests'),
  ];
}

/**
 * Chọn thư mục chứa DB test: ổ nhiều dung lượng trống nhất.
 * Trả về { dir, free }. Ném lỗi nếu không vị trí nào dùng được / đủ dung lượng.
 */
function resolveTestDbDir(repoRoot) {
  const dirs = candidateDirs(repoRoot);
  const candidates = [];

  for (const dir of dirs) {
    if (!isWritableDir(dir)) continue;
    candidates.push({ dir, free: freeBytes(dir) });
  }

  if (candidates.length === 0) {
    throw new Error(
      `Không tạo được thư mục tạm cho DB test ở bất kỳ vị trí nào (${dirs.join(', ')}).`
    );
  }

  // Nhiều dung lượng trống nhất thắng; nếu không đọc được thì giữ thứ tự ưu tiên.
  candidates.sort(
    (a, b) => (b.free === -1 ? -1 : b.free) - (a.free === -1 ? -1 : a.free)
  );

  for (const c of candidates) {
    if (c.free === -1 || c.free >= MIN_FREE_BYTES) return c;
  }

  const best = candidates[0];
  const freeMb = Math.round(best.free / (1024 * 1024));
  throw new Error(
    `Dung lượng trống không đủ ở mọi vị trí test DB (tối đa ${freeMb} MB tại "${best.dir}", ` +
      `cần ≥ ${Math.round(MIN_FREE_BYTES / (1024 * 1024))} MB).`
  );
}

/** Xoá các bản copy DB test cũ hơn STALE_TTL_MS (dọn tích tụ do process bị kill). */
function purgeStaleTestDbs(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return;
  }
  const cutoff = Date.now() - STALE_TTL_MS;
  for (const name of entries) {
    if (!/^(test|empty)-.*\.sqlite$/.test(name)) continue;
    const f = path.join(dir, name);
    try {
      const st = fs.statSync(f);
      if (st.mtimeMs < cutoff) fs.unlinkSync(f);
    } catch (_) {
      /* ignore */
    }
  }
}

/**
 * Xoá toàn bộ file DB test trong 1 thư mục (dùng cho teardown).
 *
 * Trên Windows, worker Jest còn giữ file handle khi `globalTeardown` chạy →
 * `fs.rmSync(dir, {recursive})` ném EBUSY/EPERM. Vì vậy:
 *   1. Xoá từng file (bỏ qua file đang khoá).
 *   2. Thử xoá lại thư mục (retry vài lần, chờ handle được nhả).
 */
function removeTestDbs(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return;
  }

  for (const name of entries) {
    const f = path.join(dir, name);
    try {
      fs.rmSync(f, { recursive: true, force: true });
    } catch (_) {
      /* file đang bị khoá — sẽ được dọn ở lần chạy sau */
    }
  }

  try {
    fs.rmdirSync(dir);
  } catch (_) {
    /* thư mục còn file đang khoá — không sao */
  }
}

/**
 * Xoá file DB test, retry nhiều lần (dùng cho globalTeardown).
 * Trả về true nếu thư mục đã sạch.
 *
 * KHÔNG dùng `maxRetries` của `fs.rmSync` — trên Windows mỗi file bị khoá
 * busy-wait 300ms, nhân với hàng chục file × nhiều vòng → treo hàng phút.
 * Thay vào đó: xoá từng file (bỏ qua file khoá), rồi retry toàn bộ vòng.
 */
async function removeTestDbsRetry(dir, attempts = 5, delayMs = 200) {
  for (let i = 0; i < attempts; i++) {
    removeTestDbs(dir);
    try {
      const entries = fs.readdirSync(dir);
      if (entries.length === 0) {
        try { fs.rmdirSync(dir); } catch (_) { /* ignore */ }
        return true;
      }
    } catch (_) {
      // Thư mục không còn tồn tại → đã sạch.
      return true;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

module.exports = {
  MIN_FREE_BYTES,
  STALE_TTL_MS,
  freeBytes,
  isWritableDir,
  candidateDirs,
  resolveTestDbDir,
  purgeStaleTestDbs,
  removeTestDbs,
  removeTestDbsRetry,
};
