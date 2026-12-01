/**
 * Kiểm tra toàn bộ symbol được tham chiếu có tồn tại trong sprite,
 * và mọi view có nhúng sprite script.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const sprite = fs.readFileSync(path.join(ROOT, 'public/icons/sprite.svg'), 'utf8');
const ids = new Set([...sprite.matchAll(/<symbol\s+id="(i-[a-z0-9-]+)"/g)].map(m => m[1]));

function walk(dir, exts, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '.worktrees') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, out);
    else if (exts.some(x => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

const files = [
  ...walk(path.join(ROOT, 'views'), ['.html']),
  ...walk(path.join(ROOT, 'public/js'), ['.js']),
];

const missing = new Map();
let totalRefs = 0;
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  const refs = [...s.matchAll(/href="#(i-[a-z0-9-]+)"/g)].map(m => m[1]);
  const calls = [...s.matchAll(/\bicon\(\s*'(i-[a-z0-9-]+)'/g)].map(m => m[1]);
  const calls2 = [...s.matchAll(/\bicon\('(i-[a-z0-9-]+)'\)/g)].map(m => m[1]);
  const all = [...refs, ...calls, ...calls2];
  totalRefs += all.length;
  for (const id of all) {
    if (!ids.has(id)) {
      if (!missing.has(id)) missing.set(id, []);
      missing.get(id).push(path.relative(ROOT, f));
    }
  }
}

console.log('symbol trong sprite:', ids.size);
console.log('tổng tham chiếu:', totalRefs);
console.log('thiếu symbol:', missing.size);
for (const [id, where] of missing) {
  console.log('  ✗', id, '→', [...new Set(where)].join(', '));
}
