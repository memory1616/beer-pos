/**
 * P2 — Bỏ blur lớn (>= 8px) trên header / bottom nav / filter bar / quick bar.
 * Giữ blur nhỏ (<= 6px) cho overlay modal — cần tách nền.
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

let total = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  let n = 0;
  // blur >= 8px → xoá cả 2 dòng (backdrop-filter + -webkit-)
  const out = src.replace(
    /[ \t]*backdrop-filter:\s*blur\((?:8|9|1[0-9]|2[0-9])px\)[^;]*;\r?\n[ \t]*-webkit-backdrop-filter:[^;]*;\r?\n/g,
    () => { n++; return ''; }
  ).replace(
    /[ \t]*-webkit-backdrop-filter:\s*blur\((?:8|9|1[0-9]|2[0-9])px\)[^;]*;\r?\n/g,
    () => { n++; return ''; }
  ).replace(
    /[ \t]*backdrop-filter:\s*blur\((?:8|9|1[0-9]|2[0-9])px\)[^;]*;/g,
    () => { n++; return ''; }
  );
  if (n) {
    fs.writeFileSync(file, out, 'utf8');
    total += n;
    console.log(`  ${path.relative(ROOT, file)}: ${n}`);
  }
}
console.log('large blur removed:', total);
