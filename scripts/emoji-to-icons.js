/**
 * ============================================================
 * BeerPOS — Emoji → SVG icon transformer
 * ------------------------------------------------------------
 * Thay emoji bằng icon nội bộ từ sprite SVG.
 *
 * Ngữ cảnh được phân tích bằng scanner thật (không regex thô):
 *   - Text node trong HTML        → <svg class="ico">…</svg>
 *   - Giá trị attribute HTML      → bỏ emoji (không hợp lệ trong attr)
 *   - Chuỗi JS chứa HTML         → <svg class="ico">…</svg>
 *   - Chuỗi JS thuần text        → bỏ emoji
 *   - Comment JS/HTML/CSS         → bỏ emoji
 *   - CSS content: '…'            → bỏ emoji
 *
 * Usage:
 *   node scripts/emoji-to-icons.js --dry   # chỉ báo cáo
 *   node scripts/emoji-to-icons.js         # ghi file
 * ============================================================ */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/* ── Load map ─────────────────────────────────────────────────────────────── */
function loadMap() {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'icon-map.js'), 'utf8');
  const sandbox = { window: {} };
  // eslint-disable-next-line no-new-func
  new Function('window', src)(sandbox.window);
  return sandbox.window.ICON_MAP;
}
const MAP = loadMap();

/* ── Emoji detection ──────────────────────────────────────────────────────── */
// Extended_Pictographic + các symbol cụ thể (✅ ❌ ⚠ …) + emoticon cơ bản.
const PICTO_EXTRA = '\u{2705}\u{274C}\u{26A0}\u{2717}\u{2715}\u{2713}\u{23F3}\u{23F0}\u{23F1}\u{2B50}\u{2B06}\u{2B07}\u{267B}\u{2699}\u{26A1}\u{2601}\u{2615}\u{26FD}\u{2708}\u{2709}\u{270B}\u{2611}\u{2610}\u{2716}\u{27A4}\u{2B50}\u{231B}\u{2328}\u{270D}\u{270F}\u{2712}';

const EMOJI_RE = new RegExp(
  '(?:' +
    '\\p{Extended_Pictographic}' +
    '|[' + PICTO_EXTRA + ']' +
    '|\\u{1F3FB}-\\u{1F3FF}' + // skin tone
  ')(?:\\uFE0F|\\uFE0E)?',
  'gu'
);

// Ký hiệu thuần chữ (mũi tên, bullet) → giữ nguyên, KHÔNG phải icon.
const SYMBOLIC = new Set([
  '\u{2190}', '\u{2191}', '\u{2192}', '\u{2193}', '\u{2194}',
  '\u{21BA}', '\u{21A9}', '\u{21C4}', '\u{2713}',
  '\u{25B8}', '\u{25BE}', '\u{25B6}', '\u{25BC}',
  '\u{2500}', '\u{2501}', '\u{2502}', '\u{2503}', '\u{2504}', '\u{2505}',
  '\u{2506}', '\u{2507}', '\u{2508}', '\u{2509}', '\u{250A}', '\u{250B}',
  '\u{250C}', '\u{250D}', '\u{250E}', '\u{250F}',
  '\u{2510}', '\u{2511}', '\u{2512}', '\u{2513}', '\u{2514}', '\u{2515}',
  '\u{2516}', '\u{2517}', '\u{2518}', '\u{2519}', '\u{251A}', '\u{251B}',
  '\u{251C}', '\u{251D}', '\u{251E}', '\u{251F}',
  '\u{2520}', '\u{2521}', '\u{2522}', '\u{2523}', '\u{2524}', '\u{2525}',
  '\u{2526}', '\u{2527}', '\u{2528}', '\u{2529}', '\u{252A}', '\u{252B}',
  '\u{252C}', '\u{252D}', '\u{252E}', '\u{252F}',
  '\u{2530}', '\u{2531}', '\u{2532}', '\u{2533}', '\u{2534}', '\u{2535}',
  '\u{2536}', '\u{2537}', '\u{2538}', '\u{2539}', '\u{253A}', '\u{253B}',
  '\u{253C}', '\u{253D}', '\u{253E}', '\u{253F}',
  '\u{2540}', '\u{2541}', '\u{2542}', '\u{2543}', '\u{2544}', '\u{2545}',
  '\u{2546}', '\u{2547}', '\u{2548}', '\u{2549}', '\u{254A}', '\u{254B}',
  '\u{2550}', '\u{2551}', '\u{2552}', '\u{2553}', '\u{2554}', '\u{2555}',
  '\u{2556}', '\u{2557}', '\u{2558}', '\u{2559}', '\u{255A}', '\u{255B}',
  '\u{255C}', '\u{255D}', '\u{255E}', '\u{255F}',
  '\u{2560}', '\u{2561}', '\u{2562}', '\u{2563}', '\u{2564}', '\u{2565}',
  '\u{2566}', '\u{2567}', '\u{2568}', '\u{2569}', '\u{256A}', '\u{256B}',
  '\u{256C}', '\u{256D}', '\u{256E}', '\u{256F}',
  '\u{2570}', '\u{2571}', '\u{2572}', '\u{2573}', '\u{2574}', '\u{2575}',
  '\u{2576}', '\u{2577}', '\u{2578}', '\u{2579}', '\u{257A}', '\u{257B}',
  '\u{257C}', '\u{257D}', '\u{257E}', '\u{257F}',
]);

/* ── Stats ────────────────────────────────────────────────────────────────── */
const stats = {
  replaced: 0,
  stripped: 0,
  unmapped: new Map(),
  unmappedSamples: [],
};
let currentFile = '';

function noteUnmapped(emoji, line) {
  stats.unmapped.set(emoji, (stats.unmapped.get(emoji) || 0) + 1);
  if (stats.unmappedSamples.length < 60) {
    const cp = [...emoji]
      .map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0'))
      .join(' ');
    stats.unmappedSamples.push(
      path.relative(ROOT, currentFile) + ' :: ' + cp + '  |  ' + line.trim().slice(0, 90)
    );
  }
}

/** Thay 1 emoji. Trả về chuỗi thay thế. */
function replaceEmoji(emoji, allowMarkup, line) {
  if (SYMBOLIC.has(emoji)) return emoji; // giữ nguyên
  // Bỏ variation selector khi tra map (map dùng dạng bare)
  const bare = emoji.replace(/[\uFE0F\uFE0E]$/u, '');
  let id = MAP[bare];
  if (!id) id = MAP[emoji];
  if (!id) {
    noteUnmapped(emoji, line);
    return ''; // strip
  }
  if (!allowMarkup) {
    stats.stripped++;
    return '';
  }
  stats.replaced++;
  return '<svg class="ico" aria-hidden="true"><use href="#' + id + '"></use></svg>';
}

/**
 * Quét 1 chuỗi văn bản, thay emoji theo `allowMarkup`.
 * @param {string} text
 * @param {boolean} allowMarkup
 * @param {string} line - dòng gốc (để báo cáo)
 */
function replaceInText(text, allowMarkup, line) {
  if (!text) return text;
  let out = '';
  let last = 0;
  EMOJI_RE.lastIndex = 0;
  let m;
  while ((m = EMOJI_RE.exec(text))) {
    const emoji = m[0];
    if (emoji.length === 0) continue;
    const rep = replaceEmoji(emoji, allowMarkup, line);
    out += text.slice(last, m.index) + rep;
    last = m.index + emoji.length;
  }
  out += text.slice(last);
  return out;
}

/* ── JS scanner ───────────────────────────────────────────────────────────── */
/**
 * Xác định `/` tại vị trí `i` có bắt đầu một regex literal hay không.
 * Heuristic chuẩn: sau `(`, `,`, `=`, `:`, `[`, `!`, `&`, `|`, `?`, `{`,
 * `;`, `return`, `typeof`, `case`, `in`, `of`, `do`, `else`, `yield`.
 */
function isRegexPosition(src, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j--;
  if (j < 0) return true;
  const ch = src[j];
  if ('([{,;:=!&|?+-*%<>~^'.includes(ch)) return true;
  const before = src.slice(Math.max(0, j - 12), j + 1);
  if (/\b(return|typeof|case|in|of|do|else|yield|await|new|delete|void|instanceof)$/.test(before))
    return true;
  return false;
}

/**
 * Phân tích source JS, trả về mảng các đoạn: {type, start, end, html}
 * type: 'code' | 'string' | 'comment' | 'regex'
 */
function scanJs(src) {
  const segs = [];
  const n = src.length;
  let i = 0;
  let codeStart = 0;

  const pushCode = (end) => {
    if (end > codeStart) segs.push({ type: 'code', start: codeStart, end });
  };

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];

    // Line comment
    if (c === '/' && d === '/') {
      pushCode(i);
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      segs.push({ type: 'comment', start: i, end: j });
      i = j;
      codeStart = i;
      continue;
    }

    // Block comment
    if (c === '/' && d === '*') {
      pushCode(i);
      const j = src.indexOf('*/', i + 2);
      const end = j === -1 ? n : j + 2;
      segs.push({ type: 'comment', start: i, end });
      i = end;
      codeStart = i;
      continue;
    }

    // Regex literal — phải nhận biết TRƯỚC string, vì `/'/g` chứa dấu nháy đơn.
    if (c === '/' && isRegexPosition(src, i) && d !== '/' && d !== '*') {
      pushCode(i);
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const ch = src[j];
        if (ch === '\\') { j += 2; continue; }
        if (ch === '\n') break; // không phải regex hợp lệ → dừng
        if (ch === '[') inClass = true;
        else if (ch === ']') inClass = false;
        else if (ch === '/' && !inClass) { j++; break; }
        j++;
      }
      // flags
      while (j < n && /[a-z]/.test(src[j])) j++;
      segs.push({ type: 'regex', start: i, end: j });
      i = j;
      codeStart = i;
      continue;
    }

    // String (single / double / template)
    if (c === '"' || c === "'" || c === '`') {
      pushCode(i);
      const quote = c;
      let j = i + 1;
      let hasTag = false;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === quote) break;
        if (quote === '`' && src[j] === '$' && src[j + 1] === '{') {
          // template expression → skip balanced braces (nested strings handled)
          let depth = 1;
          j += 2;
          while (j < n && depth > 0) {
            const ch = src[j];
            if (ch === '\\') { j += 2; continue; }
            if (ch === '{') { depth++; j++; continue; }
            if (ch === '}') { depth--; j++; continue; }
            if (ch === '"' || ch === "'" || ch === '`') {
              // skip nested string fully (respect escapes)
              const q = ch;
              j++;
              while (j < n) {
                if (src[j] === '\\') { j += 2; continue; }
                if (src[j] === q) { j++; break; }
                j++;
              }
              continue;
            }
            if (ch === '/' && isRegexPosition(src, j) && src[j + 1] !== '/' && src[j + 1] !== '*') {
              // skip regex literal inside template expression
              j++;
              let inClass = false;
              while (j < n) {
                const rch = src[j];
                if (rch === '\\') { j += 2; continue; }
                if (rch === '\n') break;
                if (rch === '[') inClass = true;
                else if (rch === ']') inClass = false;
                else if (rch === '/' && !inClass) { j++; break; }
                j++;
              }
              while (j < n && /[a-z]/.test(src[j])) j++;
              continue;
            }
            j++;
          }
          continue;
        }
        if (!hasTag && src[j] === '<' && /[a-zA-Z/]/.test(src[j + 1] || '')) hasTag = true;
        j++;
      }
      const end = Math.min(j + 1, n);
      segs.push({ type: 'string', start: i, end, quote, hasTag });
      i = end;
      codeStart = i;
      continue;
    }

    i++;
  }
  pushCode(n);
  return segs;
}

/** Chuỗi JS có chứa HTML không? Dựa trên hasTag + ngữ cảnh gán innerHTML. */
function jsStringIsHtml(segs, seg) {
  if (seg.hasTag) return true;
  // ngữ cảnh trước chuỗi
  const before = jsSourceBefore(segs, seg.start);
  if (/\.(innerHTML|outerHTML)\s*=\s*$/.test(before)) return true;
  if (/\.(insertAdjacentHTML|insertAdjacentElement)\s*\(\s*$/.test(before)) return true;
  return false;
}

let currentSrc = '';
function jsSourceBefore(segs, idx) {
  // gom text code ngay trước idx
  let acc = '';
  for (const s of segs) {
    if (s.type !== 'code') continue;
    if (s.start < idx && s.end <= idx) acc += currentSrc.slice(s.start, s.end);
  }
  // thêm phần cuối của segment code chứa idx
  for (const s of segs) {
    if (s.type === 'code' && s.start <= idx && s.end > idx) {
      acc += currentSrc.slice(s.start, idx);
    }
  }
  return acc.slice(-200);
}

function transformJs(src, rel) {
  currentSrc = src;
  currentFile = rel;
  const segs = scanJs(src);
  const edits = [];
  for (const seg of segs) {
    const raw = src.slice(seg.start, seg.end);
    if (seg.type === 'comment') {
      const line = raw.split('\n')[0] || '';
      const next = replaceInText(raw, false, line);
      if (next !== raw) edits.push([seg.start, seg.end, next]);
    } else if (seg.type === 'string') {
      const bodyStart = seg.start + 1;
      const bodyEnd = Math.max(bodyStart, seg.end - 1);
      const body = src.slice(bodyStart, bodyEnd);
      const line = src.slice(0, seg.start).split('\n').pop() || '';
      const allow = jsStringIsHtml(segs, seg);
      // Với chuỗi KHÔNG phải HTML → chỉ strip (nếu emoji có map thì vẫn strip)
      const next = replaceInText(body, allow, line);
      if (next !== body) edits.push([bodyStart, bodyEnd, next]);
    }
  }
  // áp dụng edits từ cuối về đầu
  let out = src;
  for (let i = edits.length - 1; i >= 0; i--) {
    const [s, e, rep] = edits[i];
    out = out.slice(0, s) + rep + out.slice(e);
  }
  return out;
}

/* ── HTML scanner ─────────────────────────────────────────────────────────── */
/**
 * Phân tích HTML: trả về các đoạn {type:'text'|'tag'|'script'|'style', start, end}
 */
function scanHtml(src) {
  const segs = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      segs.push({ type: 'text', start: i, end: n });
      break;
    }
    if (lt > i) segs.push({ type: 'text', start: i, end: lt });

    // comment
    if (src.startsWith('<!--', lt)) {
      const j = src.indexOf('-->', lt + 4);
      const end = j === -1 ? n : j + 3;
      segs.push({ type: 'comment', start: lt, end });
      i = end;
      continue;
    }
    // script / style
    const m = /^<(script|style)\b([^>]*)>/i.exec(src.slice(lt, lt + 200));
    if (m) {
      const tag = m[1].toLowerCase();
      const closeIdx = src.toLowerCase().indexOf('</' + tag, lt);
      const end = closeIdx === -1 ? n : closeIdx;
      segs.push({ type: tag, start: lt, end });
      i = end;
      continue;
    }
    // tag
    let j = lt + 1;
    let inQuote = null;
    while (j < n) {
      const ch = src[j];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === '>') {
        j++;
        break;
      }
      j++;
    }
    segs.push({ type: 'tag', start: lt, end: j });
    i = j;
  }
  return segs;
}

/** Trong 1 tag: các vùng attribute value. */
function htmlAttrValueRanges(tagSrc, tagStart) {
  const ranges = [];
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tagSrc))) {
    const qIdx = m.index + m[0].indexOf(m[2]);
    ranges.push([tagStart + qIdx, tagStart + qIdx + m[2].length]);
  }
  return ranges;
}

function transformHtml(src, rel) {
  currentFile = rel;
  const segs = scanHtml(src);
  const edits = [];

  for (const seg of segs) {
    const raw = src.slice(seg.start, seg.end);
    const line = src.slice(0, seg.start).split('\n').pop() || '';

    if (seg.type === 'comment') {
      const next = replaceInText(raw, false, line);
      if (next !== raw) edits.push([seg.start, seg.end, next]);
      continue;
    }

    if (seg.type === 'script') {
      // inner script content
      const openEnd = raw.indexOf('>') + 1;
      const closeStart = raw.toLowerCase().lastIndexOf('</script');
      const bodyStart = seg.start + openEnd;
      const bodyEnd = closeStart > 0 ? seg.start + closeStart : seg.end;
      const body = src.slice(bodyStart, bodyEnd);
      const next = transformJs(body, rel);
      if (next !== body) edits.push([bodyStart, bodyEnd, next]);
      continue;
    }

    if (seg.type === 'style') {
      const next = replaceInText(raw, false, line);
      if (next !== raw) edits.push([seg.start, seg.end, next]);
      continue;
    }

    if (seg.type === 'tag') {
      const attrRanges = htmlAttrValueRanges(raw, seg.start);
      // text outside attribute values inside tag → strip
      const ranges = attrRanges.slice().sort((a, b) => a[0] - b[0]);
      let cursor = seg.start;
      const pieces = [];
      for (const [s, e] of ranges) {
        const before = src.slice(cursor, s);
        const nb = replaceInText(before, false, line);
        if (nb !== before) pieces.push([cursor, s, nb]);
        // attribute value: strip emoji
        const av = src.slice(s, e);
        const nav = replaceInText(av, false, line);
        if (nav !== av) pieces.push([s, e, nav]);
        cursor = e;
      }
      const tail = src.slice(cursor, seg.end);
      const ntail = replaceInText(tail, false, line);
      if (ntail !== tail) pieces.push([cursor, seg.end, ntail]);
      pieces.forEach((p) => edits.push(p));
      continue;
    }

    // text node → markup OK
    const next = replaceInText(raw, true, line);
    if (next !== raw) edits.push([seg.start, seg.end, next]);
  }

  let out = src;
  for (let i = edits.length - 1; i >= 0; i--) {
    const [s, e, rep] = edits[i];
    out = out.slice(0, s) + rep + out.slice(e);
  }
  return out;
}

/* ── Runner ───────────────────────────────────────────────────────────────── */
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

// File cần xử lý tay (hệ thống icon riêng, không phải emoji rải rác)
const SKIP = new Set([
  path.join(ROOT, 'public', 'js', 'icon-map.js'),
  path.join(ROOT, 'public', 'js', 'icons.js'),
  path.join(ROOT, 'public', 'js', 'expenses.js'),
  path.join(ROOT, 'views', 'expenses.html'),
]);

const DRY = process.argv.includes('--dry');
const targets = [
  ...walk(path.join(ROOT, 'views'), ['.html']),
  ...walk(path.join(ROOT, 'public', 'js'), ['.js']),
].filter((f) => !SKIP.has(f));

let changed = 0;
for (const f of targets) {
  const src = fs.readFileSync(f, 'utf8');
  const rel = path.relative(ROOT, f);
  const next = f.endsWith('.html') ? transformHtml(src, rel) : transformJs(src, rel);
  if (next !== src) {
    changed++;
    console.log((DRY ? '  [dry] ' : '  ok    ') + rel);
    if (!DRY) fs.writeFileSync(f, next, 'utf8');
  }
}

console.log('\nfiles changed     :', changed);
console.log('emoji -> <svg>    :', stats.replaced);
console.log('emoji stripped    :', stats.stripped);
console.log('unmapped distinct :', stats.unmapped.size);
if (stats.unmappedSamples.length) {
  console.log('\nunmapped samples:');
  stats.unmappedSamples.forEach((s) => console.log('  ' + s));
}
