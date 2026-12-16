/**
 * Chạy trực tiếp các hàm của views/debts.html trong một sandbox, với
 * state giả, để chứng minh tab SePay render được (không ReferenceError).
 *
 * Bắt lỗi 2026-12-06:
 *   `renderSepay()` đọc `n` — biến thuộc về `renderNotify()` →
 *   `ReferenceError: n is not defined` → tab SePay chết.
 *
 * Cách kiểm tra: nạp script của view vào một vm context, dựng `state`
 * tối thiểu, rồi GỌI renderSepay() và renderNotify().
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const VIEW = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, '..', '..', 'views', 'debts.html');
const html = fs.readFileSync(VIEW, 'utf8');

const scripts = [];
const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
let m;
while ((m = re.exec(html)) !== null) {
  if (/\bsrc\s*=/i.test(m[1] || '')) continue;
  if ((m[2] || '').trim()) scripts.push(m[2]);
}
const inline = scripts.sort((a, b) => b.length - a.length)[0] || '';
// Chỉ nhận file được tách ra từ chính view (đánh dấu "Tách từ views/").
// Không kéo public/js/customers.js vào — file đó dùng global từ script khác.
function extractedCompanion(viewFile) {
  const companionPath = path.join(__dirname, '..', '..', 'public', 'js', `${path.basename(viewFile, '.html')}.js`);
  if (!fs.existsSync(companionPath)) return '';
  const text = fs.readFileSync(companionPath, 'utf8');
  return text.includes('Tách từ views/') ? text : '';
}
const companion = extractedCompanion(VIEW);
const src = companion.length > inline.length ? companion : inline;

/**
 * The view's script is an IIFE, so its functions are NOT on the global
 * object. To call them, the harness opens the IIFE and exposes them.
 *
 * The injection is done by replacing the IIFE's closing `})();` with an
 * export + the closing. If that marker is not found, the test fails loudly
 * rather than silently reporting "not defined".
 */
const CLOSER = '})();';
const closeAt = src.lastIndexOf(CLOSER);
if (closeAt < 0) throw new Error('could not find the IIFE closer in the view script');

const EXPORTS = [
  'renderSepay',
  'renderNotify',
  'renderGroups',
  'renderPhase2K',
  'renderOverview',
  'renderCustomers',
  'renderPermissions',
  'renderReconciliation',
  'renderBridge',
  'renderJobQueue',
  'render',
  'esc',
];

const injection =
  'window.__harness = { ' +
  EXPORTS.map((n) => n + ': ' + n).join(', ') +
  ', __setState: function (s) { state = s; } };\n' +
  CLOSER;

const patched = src.slice(0, closeAt) + injection + src.slice(closeAt + CLOSER.length);

/** State tối thiểu mà các hàm render cần. */
function makeState() {
  return {
    tab: 'sepay',
    isAdmin: true,
    quickSign: '+',
    customers: [],
    sepay: {
      summary: { total: 3, matched: 1, manual: 1, pending: 1, credit: 50000 },
      hasApiToken: true,
      hasWebhookSecret: true,
      autoSettle: true,
      autoPollEnabled: true,
      autoPollIntervalMin: 5,
      webhookUrl: '/webhook/sepay',
    },
    sepayTx: [],
    sepayFilter: '',
    notify: {
      enabled: true,
      hasApiKey: true,
      channel: 'omicall_zalo_personal',
      baseUrl: 'https://example.invalid',
      summary: { total: 10, sent: 7, failed: 2, skipped: 1 },
      provider: 'beer_zalo_hub_with_fallback',
      isFallback: true,
      fallbackChain: ['beer_zalo_hub', 'omicall'],
    },
    notifyHistory: [],
    notifyMissing: [],
    notifyJobs: null,
    notifyJobSummary: null,
    notifyProviderStatus: {
      available: true,
      simulated: false,
      configuredProvider: 'beer_zalo_hub_with_fallback',
    },
    notifyFallbackStatus: {
      isFallback: true,
      reachability: [{ provider: 'beer_zalo_hub', reachable: true }],
    },
  };
}

const noop = () => {};
const sandbox = {
  console,
  setTimeout: noop,
  clearTimeout: noop,
  setInterval: noop,
  clearInterval: noop,
  fetch: () => Promise.reject(new Error('no network in the sandbox')),
  location: { origin: 'http://localhost:3000', href: 'http://localhost:3000/debts' },
  document: {
    // Trả về một element giả để `render()` gán innerHTML được.
    getElementById: () => ({
      innerHTML: '',
      value: '',
      dataset: {},
      style: {},
      classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
      addEventListener: noop,
      appendChild: noop,
      setAttribute: noop,
      removeAttribute: noop,
      getAttribute: () => null,
      focus: noop,
      remove: noop,
    }),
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
  JSON,
  Object,
  Array,
  String,
  Number,
  Boolean,
  Date,
  Math,
  RegExp,
  Error,
  TypeError,
  Promise,
  Map,
  Set,
  isNaN,
  isFinite,
  parseInt,
  parseFloat,
  encodeURIComponent,
  decodeURIComponent,
  setTimeout_: noop,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;

const ctx = vm.createContext(sandbox);
vm.runInContext(patched, ctx, { filename: 'debts.html' });

const harness = sandbox.window.__harness;
if (!harness) throw new Error('the harness was not injected — the IIFE shape changed');

// `state` lives inside the IIFE, so the harness must swap it from in there.
harness.__setState(makeState());

const results = [];
const targets = EXPORTS.filter((n) => n !== 'esc' && n !== '__setState');

for (const fn of targets) {
  try {
    const out = harness[fn]();
    const len = typeof out === 'string' ? out.length : 0;
    results.push({ fn, ok: true, len });
  } catch (e) {
    results.push({ fn, ok: false, err: e.message });
  }
}

let failed = 0;
for (const r of results) {
  if (r.ok) {
    console.log('OK   ' + r.fn.padEnd(22) + ' (' + r.len + ' chars)');
  } else {
    failed++;
    console.log('FAIL ' + r.fn.padEnd(22) + ' -> ' + r.err);
  }
}

console.log(failed === 0 ? '\nALL RENDER FUNCTIONS OK' : '\n' + failed + ' RENDER FUNCTION(S) FAILED');
process.exit(failed === 0 ? 0 : 1);
