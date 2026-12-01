/**
 * Khôi phục các giá trị "chỉ-gồm-emoji" đã bị rỗng hoá bởi emoji-to-icons.
 *
 * Chiến lược: với mỗi giá trị emoji gốc, thay bằng SVG sprite markup
 * NẾU ngữ cảnh cho phép HTML (innerHTML / markup), ngược lại giữ nguyên
 * chữ (bỏ emoji) — vì trong textContent/attribute không được nhúng HTML.
 *
 * Cách làm: dùng chính scanner của emoji-to-icons để biết chuỗi nào là
 * HTML (hasTag / innerHTML) và chuỗi nào là text thuần.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

// Load icon map
const mapSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'icon-map.js'), 'utf8');
const sandbox = { window: {} };
new Function('window', mapSrc)(sandbox.window);
const MAP = sandbox.window.ICON_MAP;

const EMOJI_RE =
  /(?:\uD83C[\uDDE6-\uDDFF]{2}|\uD83D[\uDC00-\uDFFF]|\uD83E[\uDD10-\uDDFF]|[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2300}-\u{23FF}\u{2705}\u{274C}\u{26A0}\u{2717}\u{2715}\u{2713}\u{23F3}\u{23F0}\u{23F1}\u{2B50}\u{2B06}\u{267B}\u{2699}\u{26A1}\u{2601}\u{2615}\u{26FD}\u{2708}\u{2709}\u{270B}])(?:\uFE0F|\uFE0E)?/gu;

const svgFor = (emoji) => {
  const bare = emoji.replace(/[\uFE0F\uFE0E]$/u, '');
  const id = MAP[bare] || MAP[emoji];
  return id ? '<svg class="ico" aria-hidden="true"><use href="#' + id + '"></use></svg>' : null;
};

// Ký hiệu text (tick, cross) — dùng text thay vì icon để giữ nguyên ngữ nghĩa
const TEXT_ONLY = new Set(['\u2713', '\u2717', '\u2715']);

function isHtmlContext(text, before, after) {
  // biến chứa markup rõ ràng
  if (/<\s*(div|span|button|a|p|b|i|strong|em|li|td|th|h[1-6]|label|svg|input|img|option|select)\b/i.test(text))
    return true;
  // gán vào innerHTML
  if (/\.(innerHTML|outerHTML)\s*=\s*['"`]$/.test(before)) return true;
  if (/\.(innerHTML|outerHTML)\s*=\s*['"`][^'"`]*$/.test(before)) return true;
  // nối chuỗi HTML
  if (/['"`]\s*\+\s*$/.test(before)) return true;
  if (/^\s*\+\s*['"`]$/.test(after)) return true;
  return false;
}

function walk(dir, exts) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'coverage', '.git'].includes(e.name)) continue;
      out.push(...walk(p, exts));
    } else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

const files = [
  ...walk(path.join(ROOT, 'views'), ['.html']),
  ...walk(path.join(ROOT, 'public', 'js'), ['.js']),
];

const stats = { restored: 0, skipped: 0, noMap: 0 };
const noMapList = [];

for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  let changed = false;
  const out = src.replace(
    /(['"`])((?:[^'"`\\\n]|\\.)*?)\1/g,
    (match, q, body) => {
      if (!EMOJI_RE.test(body)) {
        EMOJI_RE.lastIndex = 0;
        return match;
      }
      EMOJI_RE.lastIndex = 0;
      // chỉ xử lý giá trị mà ĐÃ BỊ RỖNG trong file hiện tại? không —
      // ta xử lý trực tiếp: thay emoji trong chuỗi.
      const before = src.slice(Math.max(0, match.index - 60), match.index);
      const after = src.slice(match.index + match.length, match.index + match.length + 30);
      const html = isHtmlContext(body, before, after);
      const parts = [];
      let last = 0;
      let m;
      EMOJI_RE.lastIndex = 0;
      while ((m = EMOJI_RE.exec(body))) {
        const emoji = m[0];
        parts.push(body.slice(last, m.index));
        last = m.index + emoji.length;
        if (TEXT_ONLY.has(emoji.replace(/[\uFE0F\uFE0E]$/u, ''))) {
          // giữ ký hiệu chữ, bỏ emoji markup
          parts.push(emoji === '\u2713' ? '✓' : '✕');
          stats.skipped++;
        } else if (html) {
          const svg = svgFor(emoji);
          if (svg) {
            parts.push(svg);
            stats.restored++;
          } else {
            parts.push('');
            stats.noMap++;
            noMapList.push(path.relative(ROOT, file) + ' :: ' + emoji);
          }
        } else {
          parts.push('');
          stats.skipped++;
        }
      }
      parts.push(body.slice(last));
      const newBody = parts.join('');
      if (newBody !== body) changed = true;
      return q + newBody + q;
    }
  );
  if (changed) {
    fs.writeFileSync(file, out, 'utf8');
  }
}

console.log('restored ->', stats.restored);
console.log('skipped  ->', stats.skipped);
console.log('no-map   ->', stats.noMap);
noMapList.slice(0, 20).forEach((s) => console.log('  ' + s));
