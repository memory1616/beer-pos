/**
 * Kiểm tra: `toggleMore()` trong views/report.html dùng `rest`, nhưng `rest`
 * được khai báo bên trong `renderTopProducts()` — khác scope.
 *
 * Nếu đúng, bấm nút "Xem thêm ..." trên trang Báo cáo sẽ ném
 * `ReferenceError: rest is not defined`.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const VIEW = path.join(__dirname, '..', '..', 'views', 'report.html');
const html = fs.readFileSync(VIEW, 'utf8');

const scripts = [];
const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
let m;
while ((m = re.exec(html)) !== null) {
  if (/\bsrc\s*=/i.test(m[1] || '')) continue;
  if ((m[2] || '').trim()) scripts.push(m[2]);
}
const src = scripts.sort((a, b) => b.length - a.length)[0];

const noop = () => {};
const sandbox = {
  console,
  setTimeout: noop,
  clearTimeout: noop,
  setInterval: noop,
  clearInterval: noop,
  fetch: () => Promise.reject(new Error('no network')),
  location: { origin: 'http://localhost:3000', href: 'http://localhost:3000/report' },
  document: {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, classList: { add: noop, remove: noop } }),
    addEventListener: noop,
    body: { appendChild: noop },
  },
  localStorage: { getItem: () => null, setItem: noop },
  sessionStorage: { getItem: () => null, setItem: noop },
  navigator: { userAgent: 'node' },
  alert: noop,
  confirm: () => false,
  prompt: () => null,
  JSON, Object, Array, String, Number, Boolean, Date, Math, RegExp, Error, TypeError,
  Promise, Map, Set, isNaN, isFinite, parseInt, parseFloat,
  encodeURIComponent, decodeURIComponent,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.addEventListener = noop;
sandbox.removeEventListener = noop;
sandbox.dispatchEvent = noop;

const ctx = vm.createContext(sandbox);
vm.runInContext(src, ctx, { filename: 'report.html' });

// RPT.toggleMore được export ra window
if (!sandbox.window.RPT || typeof sandbox.window.RPT.toggleMore !== 'function') {
  console.log('SKIP: window.RPT.toggleMore khong ton tai');
  process.exit(0);
}

// Gọi toggleMore với một nút giả.
//
// ⚠️ Phải test CẢ HAI nhánh:
//   - đang mở  (display === 'none') → gán "Thu gọn"  → KHÔNG đọc `rest`
//   - đang đóng (display === '')      → gán "Xem thêm N" → ĐỌC `rest`
// Chỉ nhánh thứ hai mới chạm tới `rest`.
const attrs = { 'data-rest-count': '3' };
const moreDiv = { style: { display: '' } };
const btn = {
  parentNode: { querySelector: () => moreDiv },
  textContent: 'Xem thêm 3 san pham',
  getAttribute: (name) => (name in attrs ? attrs[name] : null),
};

try {
  sandbox.window.RPT.toggleMore(btn, 'products');
  console.log('OK: toggleMore chay duoc -> ' + btn.textContent);
  process.exit(0);
} catch (e) {
  console.log('BUG: toggleMore nem loi -> ' + e.constructor.name + ': ' + e.message);
  process.exit(1);
}
