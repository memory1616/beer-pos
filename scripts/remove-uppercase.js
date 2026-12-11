/**
 * P4 — Bỏ uppercase + letter-spacing trên NHÃN (label).
 * Giữ nguyên table header (th) — quy ước bảng dữ liệu.
 */
const fs = require('fs');
const p = 'public/css/unified.css';
const s = fs.readFileSync(p, 'utf8');

// Các selector được phép giữ uppercase
const KEEP = /\bth\b/;

let changed = 0;
const lines = s.split(/\r?\n/);

for (let i = 0; i < lines.length; i++) {
  if (!/text-transform:\s*uppercase/.test(lines[i])) continue;
  // tìm selector (dòng trước kết thúc bằng '{')
  let j = i - 1;
  while (j >= 0 && !/\{\s*$/.test(lines[j])) j--;
  const selector = (lines[j] || '').trim();
  if (KEEP.test(selector)) continue;

  lines[i] = lines[i].replace(/text-transform:\s*uppercase;\s*/, '').trimEnd();
  if (!lines[i]) lines[i] = '';
  changed++;

  // Bỏ letter-spacing đi kèm trong cùng block (nếu có)
  for (let k = i; k < Math.min(i + 6, lines.length); k++) {
    if (/^\s*\}/.test(lines[k])) break;
    if (/letter-spacing:\s*0?\.0\d+em/.test(lines[k])) {
      lines[k] = lines[k].replace(/letter-spacing:\s*0?\.0\d+em;\s*/, '').trimEnd();
      if (!lines[k]) lines[k] = '';
    }
  }
}

fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('uppercase rules removed:', changed);
