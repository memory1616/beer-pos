/**
 * Inject /js/icon-map.js into every view that loads /js/layout.js,
 * so window.ICON_MAP is available to page scripts.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const VIEWS = path.join(ROOT, 'views');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

let n = 0;
for (const file of walk(VIEWS)) {
  let src = fs.readFileSync(file, 'utf8');
  if (src.includes('/js/icon-map.js') && src.includes('/js/icons.js')) continue;
  // find the layout.js script tag and insert before it
  const re = /([ \t]*)<script src="\/js\/layout\.js[^"]*"><\/script>/;
  if (!re.test(src)) { console.log('  SKIP (no layout.js):', path.relative(ROOT, file)); continue; }
  src = src.replace(re, (m, indent) =>
    `${indent}<script src="/js/icon-map.js?v=20261130a"></script>\n` +
    `${indent}<script src="/js/icons.js?v=20261130a"></script>\n${m}`);
  fs.writeFileSync(file, src, 'utf8');
  n++;
}
console.log('injected ->', n);
