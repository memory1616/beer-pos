/**
 * Favicon sync — regression test
 * Mọi entrypoint HTML phải dùng chung một nguồn favicon.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CANONICAL = '/icons/icon-192.png';

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

function iconHrefs(source) {
  const hrefs = [];
  const tag = /<link\b[^>]*\brel\s*=\s*(?:['"]?)icon(?:['"]?)[^>]*>/gi;
  const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  for (const match of source.matchAll(tag)) {
    const value = match[0].match(href);
    if (!value) throw new Error(`rel="icon" without href: ${match[0]}`);
    hrefs.push((value[1] ?? value[2] ?? value[3]).replace(/\\'/g, "'"));
  }
  return hrefs;
}

function expectOnlyCanonicalHrefs(file, source) {
  expect(iconHrefs(source).every((href) => href === CANONICAL)).toBe(true);
}

describe('Favicon nguồn duy nhất', () => {
  test('mọi view HTML dùng favicon chuẩn', () => {
    const bad = [];
    for (const file of walk(path.join(ROOT, 'views'))) {
      const hrefs = iconHrefs(fs.readFileSync(file, 'utf8'));
      if (hrefs.length !== 1 || hrefs[0] !== CANONICAL) {
        bad.push({ file: path.relative(ROOT, file), hrefs });
      }
    }
    expect(bad).toEqual([]);
  });

  test('HTML trong route, middleware và landing dùng favicon chuẩn', () => {
    const files = [
      'routes/products.js',
      'routes/expenses.js',
      'middleware/permissions.js',
      'public/landing.html'
    ];
    for (const relative of files) {
      expectOnlyCanonicalHrefs(relative, fs.readFileSync(path.join(ROOT, relative), 'utf8'));
    }

    const landing = fs.readFileSync(path.join(ROOT, 'public/landing.html'), 'utf8');
    const tag = landing.match(/<link\b[^>]*\brel="icon"[^>]*>/i);
    expect(tag[0]).toContain('sizes="192x192"');
  });

  test('route /favicon.ico phục vụ favicon chuẩn', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/http/appMiddleware.js'), 'utf8');
    const route = source.slice(source.indexOf("app.get('/favicon.ico'"));
    expect(route).toContain("res.sendFile(path.join(PUBLIC, 'icons', 'icon-192.png'))");
  });

  test('file favicon chuẩn tồn tại', () => {
    expect(fs.existsSync(path.join(ROOT, 'public/icons/icon-192.png'))).toBe(true);
  });
});
