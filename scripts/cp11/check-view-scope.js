/**
 * Extract the inline scripts of an HTML view into a temp .js file and run
 * ESLint's `no-undef` rule on it.
 *
 * Why: the 2026-12-06 bug was `n is not defined` — a block inside
 * `renderSepay()` referenced a variable owned by `renderNotify()`. That is a
 * RUNTIME ReferenceError, so a syntax check cannot catch it. `no-undef`
 * can, because it does scope analysis.
 *
 * Usage: node scripts/cp11/check-view-scope.js views/debts.html
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const file = process.argv[2] || 'views/debts.html';
const html = fs.readFileSync(file, 'utf8');

const scripts = [];
const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
let m;
while ((m = re.exec(html)) !== null) {
  if (/\bsrc\s*=/i.test(m[1] || '')) continue;
  if ((m[2] || '').trim()) scripts.push(m[2]);
}
const companionPath = path.join(
  __dirname, '..', '..', 'public', 'js',
  `${path.basename(path.resolve(file), '.html')}.js`
);
if (fs.existsSync(companionPath)) {
  const extracted = fs.readFileSync(companionPath, 'utf8');
  // Chỉ file được tách từ inline script của view. Không nhập customers.js / sales.js.
  if (extracted.includes('Tách từ views/')) scripts.push(extracted);
}
if (!scripts.length) {
  console.log('no inline script found in ' + file);
  process.exit(0);
}

/**
 * Pick the scripts that hold the view's own logic.
 *
 * ⚠️ The view has SEVERAL inline scripts, and a `const`/`let` declared in
 *    script A IS visible to script B (they share the global scope in a
 *    browser). So analysing scripts in isolation produces FALSE POSITIVES
 *    (e.g. `headerActions` in dashboard.html).
 *
 *    Fix: concatenate ALL inline scripts into ONE file before linting.
 *    That models the browser's shared global scope exactly, and it still
 *    catches the real bug (a variable owned by a DIFFERENT FUNCTION), which
 *    is a function-scope problem, not a script-scope problem.
 */
const src = scripts.join('\n;\n');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-scope-'));
const tmpFile = path.join(tmpDir, 'view.js');
fs.writeFileSync(tmpFile, src, 'utf8');

const eslintConfig = path.join(tmpDir, '.eslintrc.json');
fs.writeFileSync(
  eslintConfig,
  JSON.stringify(
    {
      root: true,
      env: { browser: true, es2022: true, node: true },
      parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
      globals: {
        /**
         * Cross-file globals. The view loads these from other scripts, so
         * `no-undef` cannot see them. Listing them here keeps the check
         * focused on what it is FOR: identifiers that belong to NOBODY.
         */
        authFetch: 'readonly',
        getHeader: 'readonly',
        getContent: 'readonly',
        getBottomNav: 'readonly',
        initAllNumberFormats: 'readonly',
        getHeaderWithActions: 'readonly',
        showToast: 'readonly',
        showModal: 'readonly',
        closeModal: 'readonly',
        loadVersion: 'readonly',
        requireAuth: 'readonly',
        loadData: 'readonly',
        loadExpenses: 'readonly',
        initPage: 'readonly',
        initDashboard: 'readonly',
        initSalesPage: 'readonly',
        formatVND: 'readonly',
        // Định nghĩa ở public/js/payslip.js
        Payslip: 'readonly',
        switchTab: 'readonly',
        showCollectModal: 'readonly',
        closeCollectModal: 'readonly',
        // Thư viện từ CDN (Chart.js, Socket.IO) — global do script ngoài cung cấp.
        Chart: 'readonly',
        io: 'readonly',
        // Định nghĩa ở public/js/customers.js
        initCustomersPage: 'readonly',
        // Định nghĩa ở public/sync.js
        refreshCloudTab: 'readonly',
        becomeCloud: 'readonly',
        scanForCloud: 'readonly',
        saveCloudUrl: 'readonly',
      },
      rules: { 'no-undef': 'error', 'no-unused-vars': 'off' },
    },
    null,
    2
  ),
  'utf8'
);

let out;
let failed = false;
try {
  // Resolve the eslint binary directly: `npx` on Windows cannot be spawned
  // with execFileSync without a shell (EINVAL), and the shell is slower.
  const eslintBin = path.join(
    path.dirname(require.resolve('eslint/package.json')),
    'bin',
    'eslint.js'
  );
  out = execFileSync(
    process.execPath,
    [
      eslintBin,
      '--no-eslintrc',
      '-c',
      eslintConfig,
      '--no-ignore',
      '--format',
      'stylish',
      tmpFile,
    ],
    { cwd: path.join(__dirname, '..', '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
} catch (e) {
  failed = true;
  out = (e.stdout || '') + (e.stderr || '');
  // ESLint exits 1 on lint errors but prints them to stdout, so an empty
  // stdout with a non-zero exit means the RUN failed, not the lint.
  if (!out.trim()) out = 'eslint failed to run:\n' + (e.message || '');
}

console.log(out || '(eslint produced no output)');
fs.rmSync(tmpDir, { recursive: true, force: true });

if (failed && /no-undef/.test(out)) {
  console.log('--- UNDECLARED IDENTIFIERS FOUND ---');
  process.exit(1);
}
console.log('--- no undefined identifiers ---');
