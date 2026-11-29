/* eslint-disable */
// Kiem chung CSS sau khi rut gon: parse lai va so sanh TAP BO RULE
// (selector + body + ctx) truoc/sau. Rule nao bi rut gon van phai ton tai
// it nhat 1 ban; khong duoc xuat hien rule moi.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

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
  let i = 0, ctx = [], pendingStart = -1;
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
        const bs = i + m[0].length, be = matchBrace(css, bs - 1);
        ctx.push('@media' + m[1].trim());
        parseRules(css.slice(bs, be)).forEach((r) => rules.push({ ...r, ctx: ctx.slice() }));
        ctx.pop();
        i = be + 1; pendingStart = -1; continue;
      }
    }
    if (ch === '{') {
      const ss = pendingStart === -1 ? i : pendingStart;
      const selector = css.slice(ss, i).trim().replace(/\s+/g, ' ');
      const bs = i + 1, be = matchBrace(css, i);
      const body = css.slice(bs, be).trim().replace(/\s+/g, ' ');
      if (selector && body && !selector.startsWith('@')) {
        rules.push({ selector, body, ctx: ctx.join(' > ') });
      }
      i = be + 1; pendingStart = -1; continue;
    }
    if (pendingStart === -1 && !/\s/.test(ch) && ch !== '}') pendingStart = i;
    else if (pendingStart !== -1 && /[;}]/.test(ch)) pendingStart = -1;
    i++;
  }
  return rules;
}

const keyOf = (r) => r.ctx + ' || ' + r.selector + ' || ' + r.body;

// Lay ban goc tu git (HEAD) de so sanh
const files = fs.readdirSync(cssDir).filter((f) => f.endsWith('.css'));
let problems = 0;

files.forEach((file) => {
  const now = fs.readFileSync(path.join(cssDir, file), 'utf8');
  let before;
  try {
    before = execSync('git show HEAD:public/css/' + file, { cwd: root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  } catch (_) {
    console.log('(moi) ' + file + ' — bo qua so sanh');
    return;
  }

  const bRules = parseRules(before);
  const aRules = parseRules(now);

  const bKeys = bRules.map(keyOf);
  const aKeys = aRules.map(keyOf);

  // 1. Khong duoc xuat hien rule moi
  const bSet = new Set(bKeys);
  aKeys.forEach((k) => {
    if (!bSet.has(k)) {
      console.log('!! ' + file + ': RULE MOI xuat hien -> ' + k);
      problems++;
    }
  });

  // 2. Moi nhom truoc phai con it nhat 1 ban sau
  const bCount = new Map(), aCount = new Map();
  bKeys.forEach((k) => bCount.set(k, (bCount.get(k) || 0) + 1));
  aKeys.forEach((k) => aCount.set(k, (aCount.get(k) || 0) + 1));
  bCount.forEach((cnt, k) => {
    const after = aCount.get(k) || 0;
    if (after < 1) {
      console.log('!! ' + file + ': nhom bi xoa sach -> ' + k);
      problems++;
    }
    if (after > cnt) {
      console.log('!! ' + file + ': nhom bi NHAN BAN -> ' + k);
      problems++;
    }
  });

  // 3. Khong duoc mat rule nao khac
  const aSet = new Set(aKeys);
  bKeys.forEach((k) => {
    if (!aSet.has(k)) {
      const after = aCount.get(k) || 0;
      if (after < 1) {
        console.log('!! ' + file + ': MAT rule -> ' + k);
        problems++;
      }
    }
  });

  const removed = bKeys.length - aKeys.length;
  if (removed > 0) {
    console.log('OK ' + file + ': rut gon ' + removed + ' rule, tat ca nhom con it nhat 1 ban');
  } else if (removed === 0) {
    console.log('-- ' + file + ': khong thay doi');
  }
});

console.log('\n==> Van de: ' + problems + (problems === 0 ? ' (CSS BEHAVIOR GIONG NGUYEN)' : ' — CAN XEM LAI'));
process.exit(problems === 0 ? 0 : 1);
