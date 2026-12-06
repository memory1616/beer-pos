/**
 * Mọi hàm render của views/debts.html phải chạy được — không ném lỗi.
 * ─────────────────────────────────────────────────────────────────────────────
 * Bắt lỗi 2026-12-06:
 *   Tab "SePay" chết với `ReferenceError: n is not defined`.
 *
 *   Khối "chọn kênh gửi (provider)" bị chèn NHẦM vào `renderSepay()`, nhưng
 *   nó đọc biến `n` — biến thuộc về `renderNotify()`. Hệ quả:
 *     - `renderSepay()` ném ReferenceError → tab SePay không render;
 *     - `renderNotify()` ném ReferenceError → tab Thông báo cũng chết
 *       (vì `providerSwitchHtml` được khai báo trong hàm kia).
 *     - `render()` chết → KHÔNG tab nào mở được.
 *
 *   Đây là lỗi RUNTIME, không phải lỗi cú pháp, nên:
 *     - `node --check` / ESLint `no-undef` bắt được phần "biến mồ côi",
 *       nhưng KHÔNG bắt được "khối code nằm sai hàm";
 *     - test inline `onclick` hiện có cũng bỏ sót;
 *     - lỗi chỉ lộ ra khi người dùng BẤM vào tab.
 *
 *   Harness này nạp script của view vào một vm sandbox, dựng `state` giả,
 *   rồi GỌI từng hàm render. Nếu hàm nào ném lỗi → test fail.
 */
const { execFileSync } = require('child_process');
const path = require('path');

const CHECKER = path.join(__dirname, '..', 'scripts', 'cp11', 'render-check.js');

/**
 * @param {string} viewPath
 * @returns {{failed: number, lines: string[]}}
 */
function runRenderCheck(viewPath) {
  try {
    const out = execFileSync(process.execPath, [CHECKER, viewPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { failed: 0, lines: out.split('\n') };
  } catch (e) {
    const out = (e.stdout || '') + (e.stderr || '');
    const lines = out.split('\n');
    const failed = lines.filter((l) => l.startsWith('FAIL ')).length;
    return { failed, lines };
  }
}

describe('views/debts.html — các hàm render không ném lỗi', () => {
  const VIEW = path.join(__dirname, '..', 'views', 'debts.html');

  test('mọi hàm render chạy được với state giả', () => {
    const { failed, lines } = runRenderCheck(VIEW);
    if (failed) {
      console.error(lines.join('\n'));
    }
    expect(failed).toBe(0);
  });

  test('harness thật sự bắt được lỗi (tự kiểm tra)', () => {
    // Nếu harness im lặng vì hỏng, test này sẽ fail — chống "xanh giả".
    // ⚠️ Tên hàm phải KHỚP với danh sách EXPORTS của harness, nếu không
    //    harness sẽ không inject được (và test sẽ "xanh giả").
    const broken = `
      (function () {
        var state = { tab: 'overview' };
        function renderSepay() { return notDeclaredAnywhere.value; }
        function renderNotify() { return 'ok'; }
        function renderGroups() { return 'ok'; }
        function renderPhase2K() { return 'ok'; }
        function renderOverview() { return 'ok'; }
        function renderCustomers() { return 'ok'; }
        function renderPermissions() { return 'ok'; }
        function renderReconciliation() { return 'ok'; }
        function renderBridge() { return 'ok'; }
        function renderJobQueue() { return 'ok'; }
        function render() { return 'ok'; }
        function esc(s) { return s; }
        window.__harness = {
          renderSepay: renderSepay,
          renderNotify: renderNotify,
          renderGroups: renderGroups,
          renderPhase2K: renderPhase2K,
          renderOverview: renderOverview,
          renderCustomers: renderCustomers,
          renderPermissions: renderPermissions,
          renderReconciliation: renderReconciliation,
          renderBridge: renderBridge,
          renderJobQueue: renderJobQueue,
          render: render,
          esc: esc,
          __setState: function (s) { state = s; },
        };
      })();
    `;
    const fakeView = path.join(__dirname, '..', 'scripts', 'cp11', '.tmp-broken-render.html');
    require('fs').writeFileSync(
      fakeView,
      '<html><body><script>\n' + broken + '\n</script></body></html>',
      'utf8'
    );
    try {
      const { failed, lines } = runRenderCheck(fakeView);
      expect(failed).toBeGreaterThan(0);
      expect(lines.join(' ')).toMatch(/notDeclaredAnywhere/);
    } finally {
      try {
        require('fs').unlinkSync(fakeView);
      } catch (_) {
        /* ignore */
      }
    }
  });
});
