/**
 * Kiểm kê emoji (kể cả BMP symbols) dùng trong views + js.
 * Chạy: node scripts/emoji-inventory.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(html|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

// Emoji + BMP pictographs
// ⚠️ Tách `U+FE0F` (variation selector — combining char) ra khỏi character
//    class: ESLint `no-misleading-character-class` không cho phép combining
//    char trong class nếu không dùng `v` flag (chưa hỗ trợ ở đây).
const RE = new RegExp(
  '[\\u{1F000}-\\u{1FAFF}\\u{2600}-\\u{27BF}\\u{2B00}-\\u{2BFF}' +
    '\\u{2190}-\\u{21FF}\\u{2B50}\\u{23E9}-\\u{23FA}]|\\u{FE0F}',
  'gu'
);

const files = [
  ...walk(path.join(ROOT, 'views')),
  ...walk(path.join(ROOT, 'public', 'js')),
];

const counts = new Map();
const where = new Map();
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  for (const m of s.matchAll(RE)) {
    const ch = m[0];
    counts.set(ch, (counts.get(ch) || 0) + 1);
    if (!where.has(ch)) where.set(ch, new Set());
    where.get(ch).add(path.relative(ROOT, f).replace(/\\/g, '/'));
  }
}

const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
let total = 0;
for (const [ch, n] of sorted) {
  total += n;
  const files_ = [...where.get(ch)];
  const cps = [...ch].map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join(' ');
  console.log(
    `${String(n).padStart(4)}  ${ch}  ${cps.padEnd(14)}  ${files_.slice(0, 3).join(', ')}${files_.length > 3 ? ` +${files_.length - 3}` : ''}`
  );
}
console.log(`\nDISTINCT: ${sorted.length}   TOTAL: ${total}`);
