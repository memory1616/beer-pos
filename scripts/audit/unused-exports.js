/* eslint-disable */
// Audit helper: find exported symbols in src/ + routes/ + middleware/ that are
// never referenced anywhere else in the tracked repo.
// NOT a deletion decision tool - evidence collector for the audit report.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
const tracked = execSync('git ls-files', { cwd: root, encoding: 'utf8' })
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean);

const textFiles = tracked.filter((f) =>
  /\.(js|cjs|html|md|json|sh|ps1|py|yml|yaml)$/i.test(f)
);
// ⚠️ Loại chính file KẾT QUẢ audit ra khỏi corpus.
//    Nếu không, file `docs/audit/unused-exports.json` (đã được commit) chứa
//    tên của chính các symbol "không dùng" → script tự tham chiếu và luôn
//    báo 0 (false negative). Đây là bug đã xảy ra thật trong repo.
const SELF_REFERENTIAL = /^docs\/audit\/(unused-exports|js-reference-map)\.json$/;
const corpus = new Map();
for (const f of textFiles) {
  if (SELF_REFERENTIAL.test(f)) continue;
  try {
    corpus.set(f, fs.readFileSync(path.join(root, f), 'utf8'));
  } catch (_) {}
}

const scanRoots = [
  'src/services',
  'src/utils',
  'src/cache',
  'src/constants',
  'src/socket',
  'routes',
  'middleware',
];
const targets = tracked.filter((f) =>
  scanRoots.some((r) => f.startsWith(r + '/')) && /\.(js|cjs)$/i.test(f)
);

const exportRe = /module\.exports\s*=\s*\{([^}]*)\}/g;
const namedRe = /exports\.([A-Za-z0-9_$]+)\s*=/g;

const unused = [];
for (const f of targets) {
  const txt = corpus.get(f) || '';
  const names = new Set();
  let m;
  while ((m = exportRe.exec(txt))) {
    m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) => {
        const name = s.split(':')[0].trim();
        if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
      });
  }
  while ((m = namedRe.exec(txt))) names.add(m[1]);

  for (const name of names) {
    if (name === 'default') continue;
    let refs = 0;
    const refFiles = new Set();
    for (const [other, otherTxt] of corpus) {
      if (other === f) continue;
      const re = new RegExp('\\b' + name.replace(/\$/g, '\\$') + '\\b');
      if (re.test(otherTxt)) {
        refs++;
        refFiles.add(other);
      }
    }
    if (refs === 0) unused.push({ file: f, symbol: name });
  }
}

console.log('Exported symbols with ZERO references outside their own file:');
for (const u of unused) console.log(`  ${u.file}  ::  ${u.symbol}`);
console.log('total', unused.length);
fs.writeFileSync(
  path.join(root, 'docs', 'audit', 'unused-exports.json'),
  JSON.stringify(unused, null, 2)
);
