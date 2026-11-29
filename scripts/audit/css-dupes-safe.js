/* eslint-disable */
// Audit helper: tim rule CSS trung lap AN TOAN de xoa (safety-checked).
//
// Rule CSS trung cung selector + cung body KHONG luon an toan de xoa. De
// chung minh an toan, script nay kiem tra 3 dieu kien:
//
//   1. CUNG ngu canh @media — rule trong @media (max-width: 640px) CHI ap dung
//      khi viewport nho; rule ngoai @media ap dung luon -> KHONG tuong duong.
//   2. KHONG co rule nao CUNG selector + KHAC body nam GIUA hai ban sao
//      (neu co, ban cuoi dang thang → xoa ban do se doi ket qua).
//   3. KHONG co rule nao cung selector + khac body trong cung ngu canh @media
//      (truong hop nay rule khac luon thang o moi ngu canh → van OK, nhung
//      se bao cao de review).
//
// Ket qua: chi nhom dat ca 3 dieu kien moi duoc xoa.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const cssDir = path.join(root, 'public', 'css');

/**
 * Tach CSS thanh cac rule, kem ngu canh @media.
 * @returns {Array<{selector,body,ctx,start,end}>}
 */
function parseRules(css) {
  const rules = [];
  let i = 0;
  let ctx = [];
  let pending = '';

  while (i < css.length) {
    const ch = css[i];

    // Comment
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 2;
      continue;
    }

    // @media ... { ... }
    if (ch === '@') {
      const m = /^@media([^{]*)\{/.exec(css.slice(i));
      if (m) {
        const header = '@media' + m[1].trim();
        const bodyStart = i + m[0].length;
        const bodyEnd = matchBrace(css, bodyStart - 1);
        ctx.push(header);
        const inner = parseRules(css.slice(bodyStart, bodyEnd));
        inner.forEach((r) => rules.push({ ...r, ctx: ctx.slice() }));
        ctx.pop();
        i = bodyEnd + 1;
        continue;
      }
    }

    // Rule selector { body }
    if (ch === '{') {
      const selector = pending.trim().replace(/\s+/g, ' ');
      const bodyStart = i + 1;
      const bodyEnd = matchBrace(css, i);
      const body = css.slice(bodyStart, bodyEnd).trim().replace(/\s+/g, ' ');
      if (selector && body && !selector.startsWith('@')) {
        rules.push({
          selector,
          body,
          ctx: ctx.slice(),
          start: i,
          end: bodyEnd,
        });
      }
      pending = '';
      i = bodyEnd + 1;
      continue;
    }

    if (ch !== '}') pending += ch;
    i++;
  }

  return rules;
}

/** Tra ve index cua dau ngoac } tuong ung voi { tai vi tri openIdx. */
function matchBrace(css, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return css.length;
}

const files = fs.readdirSync(cssDir).filter((f) => f.endsWith('.css'));
let totalRemovable = 0;

files.forEach((file) => {
  const css = fs.readFileSync(path.join(cssDir, file), 'utf8');
  const rules = parseRules(css);

  // Nhom theo selector + body + ngu canh @media
  const groups = new Map();
  rules.forEach((r, idx) => {
    const key = r.ctx.join(' > ') + ' || ' + r.selector + ' || ' + r.body;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...r, idx });
  });

  const safe = [];
  const review = [];

  groups.forEach((list, key) => {
    if (list.length < 2) return;
    const sel = list[0].selector;
    const ctx = list[0].ctx.join(' > ');

    // Dieu kien 2: co rule CUNG selector + KHAC body nam giua cac ban sao?
    const between = rules.filter(
      (r) =>
        r.selector === sel &&
        r.body !== list[0].body &&
        r.ctx.join(' > ') === ctx &&
        r.start > list[0].start &&
        r.start < list[list.length - 1].end
    );

    if (between.length) {
      review.push({ key, list, why: 'co rule cung selector khac body chen giua' });
      return;
    }

    // Dieu kien 3: co rule cung selector + khac body o BAT KY ngu canh nao khac?
    const elsewhere = rules.filter(
      (r) => r.selector === sel && r.body !== list[0].body
    );

    if (elsewhere.length) {
      review.push({ key, list, why: 'cung selector co body khac o ngu canh @media khac' });
      return;
    }

    safe.push({ key, list, why: 'an toan' });
  });

  if (!safe.length && !review.length) return;

  console.log('\n### public/css/' + file + ': ' + safe.length + ' nhom AN TOAN, ' + review.length + ' nhom REVIEW');
  safe.forEach(({ key, list }) => {
    totalRemovable += list.length - 1;
    console.log('  [XOA AN TOAN ' + (list.length - 1) + '] ' + key.split(' || ')[1]);
  });
  review.forEach(({ key, list, why }) => {
    console.log('  [REVIEW x' + list.length + '] ' + key.split(' || ')[1] + ' — ' + why);
  });
});

console.log('\n==> Tong so ban sao CSS co the xoa AN TOAN: ' + totalRemovable);
