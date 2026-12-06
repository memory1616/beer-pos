/**
 * Extract the <script> bodies from an HTML view and syntax-check them.
 *
 * The view is one big inline script; a browser reports "n is not defined" at
 * RUNTIME, not parse time, so a syntax check alone would not have caught the
 * bug. This checks the syntax of every inline script separately.
 */
const fs = require('fs');
const vm = require('vm');
const path = process.argv[2] || 'views/debts.html';
const html = fs.readFileSync(path, 'utf8');

const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
let m;
let n = 0;
let failed = 0;

while ((m = re.exec(html)) !== null) {
  const attrs = m[1] || '';
  const body = m[2] || '';
  n++;

  // Skip external scripts (src=...) - they have no inline body worth checking.
  if (/\bsrc\s*=/i.test(attrs)) {
    console.log('script #' + n + ': SKIP (external src)');
    continue;
  }
  if (!body.trim()) {
    console.log('script #' + n + ': SKIP (empty)');
    continue;
  }

  try {
    new vm.Script(body, { filename: path + ' (script #' + n + ')' });
    console.log('script #' + n + ': OK (' + body.split('\n').length + ' lines)');
  } catch (e) {
    failed++;
    console.log('script #' + n + ': SYNTAX ERROR -> ' + e.message);
    const stack = (e.stack || '').split('\n').slice(0, 6).join('\n');
    console.log(stack);
  }
}

console.log(failed === 0 ? 'ALL SCRIPTS PARSE OK' : failed + ' SCRIPT(S) FAILED');
process.exit(failed === 0 ? 0 : 1);
