/**
 * Đưa gradient accent (Binance) lên các nút chính còn lại:
 * .sale-btn-checkout, .pos-modal-btn-confirm, .inv-btn-primary,
 * .dashboard-quick-bar-inner .qb-primary, .btn-success/.btn-danger (giữ màu riêng).
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

function walk(dir, exts) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '.worktrees') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, exts));
    else if (exts.some(x => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

const files = [
  ...walk(path.join(ROOT, 'public', 'css'), ['.css']),
  ...walk(path.join(ROOT, 'views'), ['.html']),
];

// selector -> thay background: var(--primary) bằng gradient
const TARGETS = [
  '.sale-btn-checkout',
  '.pos-modal-btn-confirm',
  '.inv-btn-primary',
];

let total = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  let out = src;
  let n = 0;

  for (const sel of TARGETS) {
    // bắt rule block đơn giản: sel { ... background: var(--primary); ... }
    const re = new RegExp(
      `(${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{[^}]*?)background:\\s*var\\(--primary\\)`,
      'g'
    );
    out = out.replace(re, (m, head) => { n++; return head + 'background: var(--grad-accent)'; });
  }

  // hover: var(--primary-hover) -> gradient hover, chỉ trong các block trên
  for (const sel of TARGETS) {
    const re = new RegExp(
      `(${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:hover\\s*\\{[^}]*?)background:\\s*var\\(--primary-hover\\)`,
      'g'
    );
    out = out.replace(re, (m, head) => { n++; return head + 'background: var(--grad-accent-hover)'; });
  }

  // quick-bar primary
  out = out.replace(
    /(\.dashboard-quick-bar-inner \.qb-primary\s*\{[^}]*?)background:\s*var\(--primary\)/g,
    (m, head) => { n++; return head + 'background: var(--grad-accent)'; }
  );

  if (n) {
    fs.writeFileSync(file, out, 'utf8');
    total += n;
    console.log(`  ${path.relative(ROOT, file)}: ${n}`);
  }
}
console.log('gradient áp cho nút chính:', total);
