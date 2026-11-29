/* eslint-disable */
// Audit helper: tim code TRUNG LAP trong backend (function body trung nhau).
// Chi bao cao — KHONG sua. Dung de quyet dinh commit "refactor(backend)".
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const SRC_DIRS = ['src', 'routes', 'middleware', 'database'];
const IGNORE = new Set(['node_modules', '.git', 'backups', 'beerpos-zalo-gateway']);

function normalizeBody(body) {
  return body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// Regex dung regex literal de tranh loi escape khi ghi file.
const RE_FUNC = /function\s+([A-Za-z0-9_$]+)\s*\(/g;
const RE_CONST = /(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s+)?(?:function\s*)?\(/g;
const RE_METHOD = /(?:async\s+)?([A-Za-z0-9_$]+)\s*\([^)]*\)\s*\{/g;

function findBodyEnd(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractBlocks(src) {
  const blocks = [];
  const seen = new Set();

  const consider = (name, bodyStart) => {
    // bodyStart troi den dau dau '{'
    let i = bodyStart;
    while (i < src.length && src[i] !== '{' && src[i] !== ';') i++;
    if (i >= src.length || src[i] !== '{') return;
    const openIdx = i;
    const end = findBodyEnd(src, openIdx);
    if (end === -1) return;
    const body = src.slice(openIdx + 1, end);
    if (body.length < 120) return;
    if (seen.has(openIdx)) return;
    seen.add(openIdx);
    blocks.push({ name, body: normalizeBody(body), start: openIdx, len: body.length });
  };

  let m;
  RE_FUNC.lastIndex = 0;
  while ((m = RE_FUNC.exec(src)) !== null) consider(m[1], m.index + m[0].length);

  RE_CONST.lastIndex = 0;
  while ((m = RE_CONST.exec(src)) !== null) consider(m[1], m.index + m[0].length);

  RE_METHOD.lastIndex = 0;
  while ((m = RE_METHOD.exec(src)) !== null) consider(m[1], m.index + m[0].length);

  return blocks;
}

const files = [];
SRC_DIRS.forEach((d) => walk(path.join(root, d), files));

const all = [];
files.forEach((f) => {
  const src = fs.readFileSync(f, 'utf8');
  extractBlocks(src).forEach((b) => all.push({ file: path.relative(root, f), ...b }));
});

const groups = new Map();
all.forEach((b) => {
  const k = b.body;
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(b);
});

const dupes = [...groups.entries()].filter(([, v]) => v.length > 1).sort((a, b) => b[1][0].len - a[1][0].len);

console.log('=== Nhom function TRUNG LAP (body giong het) - ' + dupes.length + ' nhom ===\n');
dupes.forEach(([body, list]) => {
  console.log('--- ' + list.length + ' ban, ' + list[0].len + ' ky tu');
  list.forEach((b) => console.log('    ' + b.file + '  ->  ' + b.name));
  console.log('    body: ' + body.slice(0, 160) + '...');
  console.log('');
});
