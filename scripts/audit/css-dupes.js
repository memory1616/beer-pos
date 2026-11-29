/* eslint-disable */
// Audit helper: find the SAME selector declared more than once in a stylesheet
// with an IDENTICAL body (safe-to-merge duplicates). Read-only evidence collector.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const files = process.argv.slice(2);
const targets = files.length
  ? files
  : fs
      .readdirSync(path.join(root, 'public', 'css'))
      .filter((f) => f.endsWith('.css'))
      .map((f) => path.join('public', 'css', f));

for (const rel of targets) {
  const txt = fs.readFileSync(path.join(root, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  const seen = new Map(); // selector -> Map(body -> count)
  let m;
  while ((m = ruleRe.exec(txt))) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    const body = m[2].trim().replace(/\s+/g, ' ');
    if (!sel || !body) continue;
    if (!seen.has(sel)) seen.set(sel, new Map());
    const bodies = seen.get(sel);
    bodies.set(body, (bodies.get(body) || 0) + 1);
  }
  const exact = [];
  for (const [sel, bodies] of seen) {
    for (const [body, n] of bodies) {
      if (n > 1) exact.push({ sel, body, n });
    }
  }
  console.log(`\n### ${rel}: ${exact.length} exact-duplicate rules (same selector + same body)`);
  exact
    .sort((a, b) => b.n - a.n)
    .slice(0, 40)
    .forEach((e) => console.log(`  x${e.n}  ${e.sel}   { ${e.body.slice(0, 90)} }`));
}
