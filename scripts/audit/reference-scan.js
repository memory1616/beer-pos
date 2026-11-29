/* eslint-disable */
// Audit helper: check which JS files under a directory are referenced by any
// other tracked file (require/import/path reference). NOT a decision tool - only
// collects evidence for docs/audit/REPOSITORY_AUDIT.md.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
const tracked = execSync('git ls-files', { cwd: root, encoding: 'utf8' })
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean);

const textFiles = tracked.filter(
  (f) => /\.(js|cjs|html|json|md|sh|bat|ps1|py|yml|yaml|txt|conf)$/i.test(f)
);

const corpus = new Map();
for (const f of textFiles) {
  try {
    corpus.set(f, fs.readFileSync(path.join(root, f), 'utf8'));
  } catch (_) {}
}

// build index of basenames
const byBase = new Map();
for (const f of tracked) {
  const b = path.basename(f);
  if (!byBase.has(b)) byBase.set(b, []);
  byBase.get(b).push(f);
}

const results = [];
for (const f of tracked) {
  if (!/\.(js|cjs)$/i.test(f)) continue;
  const base = path.basename(f);
  const self = corpus.get(f) || '';
  let refs = 0;
  const refFiles = new Set();
  for (const [other, txt] of corpus) {
    if (other === f) continue;
    // reference by relative path or by basename
    const rel = f.replace(/\\/g, '/');
    const relNoExt = rel.replace(/\.js$/i, '');
    const needle = path.basename(relNoExt);
    if (
      txt.includes(rel) ||
      txt.includes(relNoExt) ||
      new RegExp("['\"`]" + needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "['\"`]").test(txt)
    ) {
      refs++;
      refFiles.add(other);
    }
  }
  results.push({ file: f, refs, refFiles: [...refFiles] });
}

results.sort((a, b) => a.refs - b.refs);
const out = results.filter((r) => r.refs === 0);
console.log('JS files with ZERO textual references elsewhere:', out.length);
for (const r of out) console.log('  ' + r.file);
fs.writeFileSync(
  path.join(root, 'docs', 'audit', 'js-reference-map.json'),
  JSON.stringify(results, null, 2)
);
