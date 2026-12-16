/**
 * Cấm màu Binance / tím crypto quay lại CSS và view.
 * Không fail vì hex cũ còn nợ trong landing hoặc file in.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FORBIDDEN = [
  { re: /#FCD535/i, name: '#FCD535' },
  { re: /#F0B90B/i, name: '#F0B90B' },
  { re: /#B66CFF/i, name: '#B66CFF' },
  { re: /#0f0f1a/i, name: '#0f0f1a' },
];

const SKIP_DIR = new Set(['node_modules', 'vendor', 'landing-assets']);

function walk(dir, acc) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const file = path.join(dir, name);
    const st = fs.statSync(file);
    if (st.isDirectory()) walk(file, acc);
    else if (/\.(css|html|js)$/.test(name)) acc.push(file);
  }
}

const files = [];
walk(path.join(ROOT, 'public', 'css'), files);
walk(path.join(ROOT, 'public', 'js'), files);
walk(path.join(ROOT, 'views'), files);

const hits = [];
for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
    for (const rule of FORBIDDEN) {
      if (rule.re.test(line)) {
        hits.push(`${path.relative(ROOT, file)}:${i + 1} ${rule.name}`);
      }
    }
  });
}

if (hits.length) {
  console.error('lint:ui — màu cấm (dùng token --brand-* / --accent):\n' + hits.join('\n'));
  process.exit(1);
}

console.log('lint:ui ok — không còn #FCD535, #F0B90B, #B66CFF, #0f0f1a trong css/js/views.');
