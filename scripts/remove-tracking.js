/**
 * P4 — Bỏ letter-spacing ÂM (tracking-tight) trên số tiền / số liệu.
 * Thay bằng font-variant-numeric: tabular-nums (số thẳng hàng, dễ so sánh).
 *
 * Quy tắc:
 *  - letter-spacing âm  → xoá, thêm tabular-nums nếu block có số.
 *  - letter-spacing dương nhỏ (0.02em trở lên) trên label → xoá.
 */
const fs = require('fs');
const p = 'public/css/unified.css';
const s = fs.readFileSync(p, 'utf8');

const lines = s.split(/\r?\n/);
let removed = 0;
let addedTabular = 0;

for (let i = 0; i < lines.length; i++) {
  const m = lines[i].match(/letter-spacing:\s*(-?[\d.]+)(px|em|rem);?/);
  if (!m) continue;
  const val = parseFloat(m[1]);
  const isNeg = val < 0;
  const isSmallPos = !isNeg && val <= 0.02 && m[2] === 'em';

  if (!isNeg && !isSmallPos) continue;

  // Tìm selector
  let j = i - 1;
  while (j >= 0 && !/\{\s*$/.test(lines[j])) j--;
  const selector = (lines[j] || '').trim();

  // Bỏ letter-spacing
  lines[i] = lines[i].replace(/letter-spacing:\s*(-?[\d.]+)(px|em|rem);?\s*/, '').trimEnd();
  if (!lines[i]) lines[i] = '';
  removed++;

  // Thêm tabular-nums nếu selector liên quan số liệu
  const isNumeric = /money|profit|loss|value|num|stat|kpi|amount|price|total|deposit|balance|count|qty|liters|score/i.test(selector);
  if (isNumeric) {
    // tìm dòng chứa '}' kết thúc block
    let k = i;
    while (k < lines.length && !/^\s*\}/.test(lines[k])) k++;
    // chèn trước dấu '}' hoặc ngay sau selector
    const insertAt = Math.min(k, lines.length - 1);
    if (!lines.slice(j, insertAt).some(l => /tabular-nums/.test(l))) {
      lines.splice(insertAt, 0, '  font-variant-numeric: tabular-nums;');
      addedTabular++;
      i = insertAt;
    }
  }
}

fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('letter-spacing removed:', removed, '| tabular-nums added:', addedTabular);
