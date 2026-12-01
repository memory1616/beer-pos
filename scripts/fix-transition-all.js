/**
 * P5 — Thay `transition: all` bằng transition cụ thể.
 *
 * Quy tắc:
 *  - transition: all <t> <ease>   → transition: color <t> <ease>, background-color <t> <ease>, border-color <t> <ease>, opacity <t> <ease>
 *  - transition: all              → transition: color, background-color, border-color, opacity
 *  - transition: all <t>          → transition: color <t>, background-color <t>, border-color <t>, opacity <t>
 *
 * Bỏ qua dạng `transition-property` / `transition-duration` riêng.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const TARGET_PROPS = 'color, background-color, border-color, opacity, box-shadow';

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
  ...walk(path.join(ROOT, 'public', 'js'), ['.js']),
];

let total = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  let n = 0;
  const out = src.replace(/transition:\s*all\s*([^;]*);/g, (m, rest) => {
    const timing = rest.trim();
    if (!timing) { n++; return `transition: ${TARGET_PROPS};`; }
    // rest có thể là "0.15s ease" hoặc "0.15s"
    const parts = timing.split(/\s+/).filter(Boolean);
    const dur = parts[0];
    const ease = parts.slice(1).join(' ');
    const suffix = ease ? ` ${dur} ${ease}` : ` ${dur}`;
    n++;
    return `transition: color${suffix}, background-color${suffix}, border-color${suffix}, opacity${suffix};`;
  });
  if (n) {
    fs.writeFileSync(file, out, 'utf8');
    total += n;
    console.log(`  ${path.relative(ROOT, file)}: ${n}`);
  }
}
console.log('transition:all -> specific:', total);
