/**
 * Một lần: gắn design-system.css sau unified/driver CSS
 * và đổi theme-color cũ #0B0E11 sang navy thương hiệu.
 * Không đụng script nghiệp vụ.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const link = '  <link rel="stylesheet" href="/css/design-system.css?v=20261216a">';

function walk(dir, acc = []) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) walk(file, acc);
    else if (name.endsWith('.html')) acc.push(file);
  }
  return acc;
}

const driverCss = path.join(root, 'public', 'css', 'driver-system.css');
let css = fs.readFileSync(driverCss, 'utf8');
css = css.replace(/#FCD535/gi, '#F2A93B');
css = css.replace(/#F0B90B/gi, '#E2A33A');
css = css.replace(/#F5A623/gi, '#E2A33A');
css = css.replace(/rgba\(252,\s*213,\s*53/g, 'rgba(242, 169, 59');
css = css.replace(/rgba\(240,\s*185,\s*11/g, 'rgba(226, 163, 58');
fs.writeFileSync(driverCss, css);

let linked = 0;
let themed = 0;
for (const file of walk(path.join(root, 'views'))) {
  let html = fs.readFileSync(file, 'utf8');
  const before = html;
  html = html.replace(/content="#0B0E11"/g, 'content="#0E2A47"');
  if (html !== before) themed += 1;
  if (!html.includes('design-system.css')) {
    const re = /<link rel="stylesheet" href="\/css\/(?:unified|driver-system)\.css[^"]*">/g;
    let last = null;
    let match;
    while ((match = re.exec(html))) last = match;
    if (last) {
      const idx = last.index + last[0].length;
      html = html.slice(0, idx) + '\n' + link + html.slice(idx);
      linked += 1;
    }
  }
  fs.writeFileSync(file, html);
}

console.log(JSON.stringify({ linked, themed }));
