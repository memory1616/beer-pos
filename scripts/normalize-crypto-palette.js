/**
 * Dọn palette crypto hardcode còn sót → dùng token.
 *
 * Binance yellow cũ  rgba(252, 213, 53, X)  → accent hiện tại
 * Binance green    rgba(14, 203, 129, X)   → success
 * Binance red      rgba(246, 70, 93, X)    → danger
 * Binance blue     rgba(59, 122, 254, X)   → info
 * Binance purple   rgba(182, 108, 255, X)  → color-promotion
 *
 * Giữ nguyên alpha. Không đụng vào biến trong :root (tokens.css).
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

const MAP = [
  { from: /rgba\(252,\s*213,\s*53,\s*([\d.]+)\)/g, to: (a) => `rgba(242, 169, 59, ${a})` },
  { from: /rgba\(14,\s*203,\s*129,\s*([\d.]+)\)/g, to: (a) => `rgba(63, 179, 124, ${a})` },
  { from: /rgba\(246,\s*70,\s*93,\s*([\d.]+)\)/g, to: (a) => `rgba(242, 85, 90, ${a})` },
  { from: /rgba\(59,\s*122,\s*254,\s*([\d.]+)\)/g, to: (a) => `rgba(76, 141, 217, ${a})` },
  { from: /rgba\(182,\s*108,\s*255,\s*([\d.]+)\)/g, to: (a) => `rgba(149, 105, 220, ${a})` },
  // Không có alpha
  { from: /#FCD535\b/g, to: () => '#F2A93B' },
  { from: /#F0B90B\b/g, to: () => '#C97612' },
  { from: /#0ECB81\b/g, to: () => '#3FB37C' },
  { from: /#F6465D\b/g, to: () => '#F2555A' },
  { from: /#3B7AFE\b/g, to: () => '#4C8DD9' },
  { from: /#B66CFF\b/g, to: () => '#9569DC' },
  // Nền crypto cũ
  { from: /#0B0E11\b/g, to: () => '#141413' },
  { from: /#161A1E\b/g, to: () => '#1C1B1A' },
  { from: /#1E2329\b/g, to: () => '#24221F' },
  { from: /#EAECEF\b/g, to: () => '#E8E4DE' },
  { from: /#2B3139\b/g, to: () => '#302E2C' },
];

let total = 0;
for (const file of files) {
  // Bỏ qua tokens.css — đó là nơi khai báo token chuẩn
  if (file.endsWith('tokens.css')) continue;
  const src = fs.readFileSync(file, 'utf8');
  let out = src;
  let n = 0;
  for (const m of MAP) {
    out = out.replace(m.from, (...args) => { n++; return m.to(args[1]); });
  }
  if (n) {
    fs.writeFileSync(file, out, 'utf8');
    total += n;
    console.log(`  ${path.relative(ROOT, file)}: ${n}`);
  }
}
console.log('crypto hardcode → token, tổng:', total);
