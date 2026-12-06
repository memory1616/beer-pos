/**
 * Trang Báo cáo — nút "Xem thêm ..." không được ném lỗi.
 * ─────────────────────────────────────────────────────────────────────────────
 * Bắt lỗi 2026-12-06:
 *   `toggleMore()` đọc biến `rest`, nhưng `rest` được khai báo bên trong
 *   `renderTopProducts()` / `renderTopCustomers()` → khác scope.
 *
 *   Hệ quả: bấm nút "Xem thêm N sản phẩm ▼" để THU GỌN danh sách lại
 *   → `ReferenceError: rest is not defined` → nhãn nút không đổi được.
 *
 *   Đây là lỗi RUNTIME nên kiểm tra cú pháp bắt không được, và test inline
 *   `onclick` không thấy vì `rest` nằm trong thân hàm, không phải trong
 *   chuỗi handler.
 */
const { execFileSync } = require('child_process');
const path = require('path');

const CHECKER = path.join(__dirname, '..', 'scripts', 'cp11', 'report-toggle-check.js');

/**
 * @returns {{ok: boolean, message: string}}
 */
function runToggleCheck() {
  try {
    const out = execFileSync(process.execPath, [CHECKER], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, message: out.trim() };
  } catch (e) {
    const out = ((e.stdout || '') + (e.stderr || '')).trim();
    return { ok: false, message: out };
  }
}

describe('views/report.html — nút "Xem thêm"', () => {
  test('toggleMore() chạy được ở cả hai nhánh', () => {
    const { ok, message } = runToggleCheck();
    if (!ok) console.error(message);
    expect(message).toMatch(/^OK:/);
  });
});
