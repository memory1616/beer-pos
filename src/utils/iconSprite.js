/**
 * ============================================================
 * Inline SVG icon sprite
 * ============================================================
 * Đọc `public/icons/sprite.svg` 1 lần, cache theo mtime+size, rồi trả về
 * markup `<symbol>` để nhúng inline vào trang HTML.
 *
 * ⚠️ VÌ SAO INLINE?
 *   `<use href="/icons/sprite.svg#i-money">` (external reference) KHÔNG
 *   hoạt động trên Safari / Firefox cũ → icon không hiện.
 *   Nhúng inline `<symbol id="i-money">` vào <body> → mọi trình duyệt đều
 *   hỗ trợ, không cần request thêm, không phụ thuộc mạng.
 *
 * ⚠️ VÌ SAO TÁCH MODULE?
 *   `server.js` override `res.sendFile` để inject sprite cho MỌI trang HTML.
 *   Nhưng một số route đọc template thủ công rồi `res.send(html)` (vd
 *   `routes/delivery.js`) → KHÔNG đi qua `res.sendFile` → không có sprite.
 *   → Route đó gọi `injectIconSprite(html)` trực tiếp.
 *
 * Cache: đọc file 1 lần, hash theo mtime+size → tự reload khi file đổi
 * (không cần restart server).
 */

const fs = require('fs');
const path = require('path');

const SPRITE_PATH = path.join(__dirname, '..', '..', 'public', 'icons', 'sprite.svg');
const SPRITE_MARKER = 'id="beerpos-icon-sprite"';

let _cache = { key: '', html: '' };

/**
 * @returns {string} markup chứa toàn bộ `<symbol>` (rỗng nếu không đọc được).
 */
function getInlineSprite() {
  try {
    const st = fs.statSync(SPRITE_PATH);
    const key = `${st.mtimeMs}:${st.size}`;
    if (_cache.key === key) return _cache.html;

    const raw = fs.readFileSync(SPRITE_PATH, 'utf8');
    // Chỉ lấy phần <symbol>...</symbol> — bỏ comment + thẻ svg gốc.
    const symbols = raw.match(/<symbol\b[\s\S]*?<\/symbol>/g);
    if (!symbols || !symbols.length) return '';

    const html =
      '<svg xmlns="http://www.w3.org/2000/svg" style="display:none" fill="none" ' +
      'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
      'stroke-linejoin="round">' +
      symbols.join('') +
      '</svg>';

    _cache = { key, html };
    return html;
  } catch (e) {
    return '';
  }
}

/**
 * Nhúng sprite inline vào ngay sau thẻ `<body>` (nếu chưa có).
 *
 * @param {string} html - markup trang
 * @returns {string} markup đã nhúng sprite
 */
function injectIconSprite(html) {
  if (typeof html !== 'string') return html;
  if (html.includes(SPRITE_MARKER)) return html;

  const sprite = getInlineSprite();
  if (!sprite) return html;

  return html.replace(/<body([^>]*)>/i, (m) =>
    m +
    `<div ${SPRITE_MARKER} aria-hidden="true" ` +
    'style="position:absolute;width:0;height:0;overflow:hidden">' +
    sprite +
    '</div>'
  );
}

module.exports = { getInlineSprite, injectIconSprite, SPRITE_PATH, SPRITE_MARKER };
