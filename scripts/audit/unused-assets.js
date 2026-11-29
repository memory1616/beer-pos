/* eslint-disable */
// Audit helper: tim asset frontend (public/) KHONG duoc tham chieu o bat ky
// file nao (HTML, JS, CSS, service worker). Chi bao cao — KHONG xoa.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const publicDir = path.join(root, 'public');

// Thu thap tat ca file text trong repo (bo qua node_modules, .git, backups)
const IGNORE_DIRS = new Set(['node_modules', '.git', 'backups', 'beerpos-zalo-gateway', 'coverage', '.tmp']);
const textExts = new Set(['.html', '.js', '.css', '.json', '.md', '.txt', '.webmanifest']);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') && e.name !== '.well-known') continue;
    if (IGNORE_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const allFiles = walk(root);
const textFiles = allFiles.filter((f) => textExts.has(path.extname(f).toLowerCase()));
const blob = textFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');

// Asset trong public/
const assets = [];
(function walkPublic(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkPublic(full);
    else assets.push(full);
  }
})(publicDir);

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.bmp']);
const FONT_EXT = new Set(['.woff', '.woff2', '.ttf', '.otf', '.eot']);

const unused = [];
for (const a of assets) {
  const rel = '/' + path.relative(publicDir, a).split(path.sep).join('/');
  const base = path.basename(a);

  if (blob.includes(rel)) continue;
  if (blob.includes(base)) continue;
  // Service worker precache thuong ghi ten khong co dau /
  if (blob.includes(base.replace(/\.[a-z0-9]+$/i, ''))) continue;

  unused.push({ rel, ext: path.extname(a).toLowerCase(), size: fs.statSync(a).size });
}

const img = unused.filter((u) => IMAGE_EXT.has(u.ext) || FONT_EXT.has(u.ext));
console.log('=== Asset trong public/ KHONG tim thay tham chieu (' + img.length + ') ===');
img.sort((a, b) => b.size - a.size).forEach((u) => {
  console.log('  ' + u.rel + '  (' + (u.size / 1024).toFixed(1) + ' KB)');
});

const total = img.reduce((s, u) => s + u.size, 0);
console.log('\nTong dung luong co the giai phong (uoc): ' + (total / 1024).toFixed(1) + ' KB');
