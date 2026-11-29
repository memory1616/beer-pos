/* eslint-disable */
// Audit helper: XOA cac rule CSS trung lap an toan (co kiem chung).
//
// Chi xoa ban sao DUY NHAT cua nhom trung, GIU LAI ban CUOI (rule sau cung
// specificity se thang trong cascade).
//
// De an toan tuy triyet doi, sau khi sua file script KIEM CHUNG lai:
//   1. KHONG duoc xuat hien rule MOI (moi rule sau khi sua phai ton tai truoc).
//   2. Moi nhom bi rut gon phai VAN con it nhat 1 ban sao.
//   3. Cac rule CON LAI phai giong het rule da co truoc do
//      (selector + body + ngu canh @media).
//   4. Thu tu cac rule con lai phai giong thu tu cu (chi dung rule bi xoa).
// Neu bat ky sai lech -> KHONG ghi file, bao loi.
//
// Luu y parser: phai tach selector tu vi tri dau selector den truoc dau `{`,
// vi nhieu rule nam cung mot dong (vd `.a { } .b { }`).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const cssDir = path.join(root, 'public', 'css');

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

function parseRules(css) {
  const rules = [];
  let i = 0;
  let ctx = [];
  let pendingStart = -1;

  while (i < css.length) {
    const ch = css[i];

    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 2;
      continue;
    }

    if (ch === '@') {
      const m = /^@media([^{]*)\{/.exec(css.slice(i));
      if (m) {
        const bodyStart = i + m[0].length;
        const bodyEnd = matchBrace(css, bodyStart - 1);
        ctx.push('@media' + m[1].trim());
        parseRules(css.slice(bodyStart, bodyEnd)).forEach((r) =>
          rules.push({ ...r, ctx: ctx.slice() })
        );
        ctx.pop();
        i = bodyEnd + 1;
        pendingStart = -1;
        continue;
      }
    }

    if (ch === '{') {
      const selectorStart = pendingStart === -1 ? i : pendingStart;
      const selector = css.slice(selectorStart, i).trim().replace(/\s+/g, ' ');
      const bodyStart = i + 1;
      const bodyEnd = matchBrace(css, i);
      const body = css.slice(bodyStart, bodyEnd).trim().replace(/\s+/g, ' ');
      if (selector && body && !selector.startsWith('@')) {
        rules.push({
          selector,
          body,
          ctx: ctx.join(' > '),
          selStart: selectorStart,
          start: i,
          end: bodyEnd,
        });
      }
      i = bodyEnd + 1;
      pendingStart = -1;
      continue;
    }

    if (pendingStart === -1 && !/\s/.test(ch) && ch !== '}') {
      pendingStart = i;
    } else if (pendingStart !== -1 && /[;}]/.test(ch)) {
      pendingStart = -1;
    }

    i++;
  }

  return rules;
}

const keyOf = (r) => r.ctx + ' || ' + r.selector + ' || ' + r.body;

const files = fs.readdirSync(cssDir).filter((f) => f.endsWith('.css'));
let totalRemoved = 0;

files.forEach((file) => {
  const full = path.join(cssDir, file);
  const css = fs.readFileSync(full, 'utf8');
  const beforeRules = parseRules(css);
  const rules = beforeRules;

  const groups = new Map();
  rules.forEach((r) => {
    const k = keyOf(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(keyOf(r)).push(r);
  });

  const toRemove = [];
  let groupCount = 0;

  groups.forEach((list) => {
    if (list.length < 2) return;
    const sel = list[0].selector;
    const body = list[0].body;

    const conflicting = rules.some((r) => r.selector === sel && r.body !== body);
    if (conflicting) return;

    for (let i = 0; i < list.length - 1; i++) toRemove.push(list[i]);
    groupCount++;
  });

  if (!toRemove.length) return;

  toRemove.sort((a, b) => b.selStart - a.selStart);
  let out = css;
  toRemove.forEach((r) => {
    let s = r.selStart;
    while (s > 0 && /[ \t]/.test(out[s - 1])) s--;
    if (s > 0 && out[s - 1] === '\n') s--;
    out = out.slice(0, s) + out.slice(r.end + 1);
  });

  // ── KIEM CHUNG ────────────────────────────────────────────────────────────
  const afterRules = parseRules(out);
  const diffs = [];

  // 1. Moi rule sau khi sua phai ton tai truoc do
  const beforeKeys = new Set(beforeRules.map(keyOf));
  afterRules.forEach((r) => {
    if (!beforeKeys.has(keyOf(r))) diffs.push('  + RULE MOI: ' + keyOf(r));
  });

  // 2. Moi nhom bi rut gon phai VAN con it nhat 1 ban sao
  const afterCounts = new Map();
  afterRules.forEach((r) => {
    const k = keyOf(r);
    afterCounts.set(k, (afterCounts.get(k) || 0) + 1);
  });
  const removedKeys = new Map();
  toRemove.forEach((r) => {
    const k = keyOf(r);
    removedKeys.set(k, (removedKeys.get(k) || 0) + 1);
  });
  removedKeys.forEach((cnt, k) => {
    const left = afterCounts.get(k) || 0;
    if (left < 1) diffs.push('  - XOA HET nhom: ' + k);
  });

  // 3 + 4. Rule con lai phai giong het & giu nguyen thu tu
  const expectedAfter = beforeRules.filter((r) => !toRemove.includes(r)).map(keyOf);
  const actualAfter = afterRules.map(keyOf);
  if (expectedAfter.length !== actualAfter.length) {
    diffs.push('  - SO LUONG rule doi: ' + expectedAfter.length + ' -> ' + actualAfter.length);
  } else {
    for (let i = 0; i < expectedAfter.length; i++) {
      if (expectedAfter[i] !== actualAfter[i]) {
        diffs.push('  - THU TU rule doi tai ' + i + ':');
        diffs.push('      truoc: ' + expectedAfter[i]);
        diffs.push('      sau : ' + actualAfter[i]);
        break;
      }
    }
  }

  if (diffs.length) {
    console.log('!! LOI — KHONG GHI ' + file + ':');
    diffs.slice(0, 10).forEach((d) => console.log(d));
    return;
  }

  fs.writeFileSync(full, out, 'utf8');
  totalRemoved += toRemove.length;
  console.log('OK ' + file + ': xoa ' + toRemove.length + ' rule trung trong ' + groupCount + ' nhom');
});

console.log('\n==> Tong so rule CSS trung da xoa: ' + totalRemoved);
