/**
 * Mọi view phải không có biến "mồ côi".
 * ─────────────────────────────────────────────────────────────────────────────
 * Bắt lỗi 2026-12-06:
 *   Tab "SePay" chết với `ReferenceError: n is not defined`.
 *
 *   Nguyên nhân: khối "chọn kênh gửi (provider)" được chèn vào
 *   `renderSepay()` nhưng lại đọc biến `n` — biến này thuộc về
 *   `renderNotify()`. JavaScript không báo lỗi lúc PARSE, chỉ báo lúc
 *   RUNTIME, nên:
 *     - kiểm tra cú pháp bắt KHÔNG được;
 *     - test inline `onclick` hiện có cũng bỏ sót;
 *     - tab chỉ chết khi người dùng BẤM vào nó.
 *
 *   `no-undef` của ESLint làm đúng việc này: nó phân tích SCOPE.
 *
 * Cách chạy:
 *   node scripts/cp11/check-view-scope.js views/debts.html
 *
 * Test này gọi chính script đó, nên test và công cụ không thể lệch nhau.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHECKER = path.join(__dirname, '..', 'scripts', 'cp11', 'check-view-scope.js');

/**
 * Chạy checker trên 1 view và trả về các lỗi `no-undef`.
 *
 * @param {string} viewPath
 * @returns {string[]}
 */
function runScopeCheck(viewPath) {
  try {
    execFileSync(process.execPath, [CHECKER, viewPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return [];
  } catch (e) {
    const out = (e.stdout || '') + (e.stderr || '');
    // Chỉ giữ các dòng báo lỗi `no-undef`.
    return out
      .split('\n')
      .filter((l) => /error\s+'[^']+' is not defined/.test(l))
      .map((l) => l.trim());
  }
}

describe('view — không có biến mồ côi (no-undef)', () => {
  const VIEWS = fs
    .readdirSync(path.join(__dirname, '..', 'views'))
    .filter((f) => f.endsWith('.html'))
    .map((f) => path.join(__dirname, '..', 'views', f));

  test('có ít nhất một view để kiểm tra', () => {
    expect(VIEWS.length).toBeGreaterThan(0);
  });

  test.each(VIEWS)('%s không có biến chưa khai báo', (viewPath) => {
    const problems = runScopeCheck(viewPath);
    expect(problems).toEqual([]);
  });

  test('checker thật sự bắt được lỗi (tự kiểm tra)', () => {
    // Nếu checker im lặng vì hỏng, test này sẽ fail — đảm bảo test
    // không "xanh giả".
    const broken = `
      function renderA() {
        var x = 1;
        return y.provider;   // 'y' thuộc về function khác
      }
      function renderB() {
        var y = { provider: 'omicall' };
        return y.provider;
      }
    `;
    const fakeView = path.join(__dirname, '..', 'scripts', 'cp11', '.tmp-broken-view.html');
    require('fs').writeFileSync(
      fakeView,
      '<html><body><script>\n' + broken + '\n</script></body></html>',
      'utf8'
    );
    try {
      const problems = runScopeCheck(fakeView);
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.join(' ')).toMatch(/'y' is not defined/);
    } finally {
      try {
        require('fs').unlinkSync(fakeView);
      } catch (_) {
        /* ignore */
      }
    }
  });
});
