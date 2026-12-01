/**
 * Dedup thẻ <script src="/js/icon-map.js..."> bị lặp trong views.
 *
 * Vấn đề: `scripts/inject-icon-map.js` chạy nhiều lần → mỗi lần thêm 1 thẻ
 * mới, không kiểm tra thẻ đã có → file HTML bị load icon-map.js 2–3 lần.
 *
 * Quy tắc: trong mỗi file, giữ lại DUY NHẤT 1 thẻ có `src` chứa
 * `/js/icon-map.js`, xóa các thẻ trùng còn lại (giữ nguyên thứ tự).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VIEWS = path.join(ROOT, 'views');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

const RE_TAG = /^[ \t]*<script\s+src="[^"]*\/js\/icon-map\.js[^"]*"[^>]*>\s*<\/script>\r?\n?/gm;

let changedFiles = 0;
let removedTags = 0;

for (const file of walk(VIEWS)) {
  const src = fs.readFileSync(file, 'utf8');
  const matches = src.match(RE_TAG);
  if (!matches || matches.length < 2) continue;

  let seen = false;
  const out = src.replace(RE_TAG, (m) => {
    if (!seen) {
      seen = true;
      return m;
    }
    removedTags++;
    return '';
  });

  if (out !== src) {
    fs.writeFileSync(file, out);
    changedFiles++;
    console.log(`  fixed: ${path.relative(ROOT, file)} (-${matches.length - 1})`);
  }
}

console.log(`\nDone: ${changedFiles} files, ${removedTags} duplicate tags removed`);
