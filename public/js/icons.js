/* ============================================================
   BeerPOS — Icon helper
   ------------------------------------------------------------
   Dùng sprite SVG nội bộ: /icons/sprite.svg (117 symbol line 1.5px).
   Không dùng emoji, không dùng thư viện icon ngoài.

   API:
     icon('i-money')                 → '<svg class="ico">...</svg>'
     icon('i-money', 'ico-lg')       → kèm class size
     icon('i-truck', { size:'lg', cls:'ico-accent' })
     iconHtml('i-truck')             → chỉ phần <use>
   ============================================================ */
(function (global) {
  'use strict';

  var SPRITE_BASE = '/icons/sprite.svg';
  var SPRITE_ID = 'beerpos-icon-sprite';
  var spriteInjected = false;

  /** Đảm bảo sprite có mặt trong DOM (fallback khi server chưa inject). */
  function ensureSprite() {
    if (spriteInjected) return;
    spriteInjected = true;
    if (document.getElementById(SPRITE_ID)) return;
    var holder = document.createElement('div');
    holder.id = SPRITE_ID;
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;';
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('style', 'display:none');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    holder.appendChild(svg);
    document.body.insertBefore(holder, document.body.firstChild);
    // Nạp sprite ngoài rồi chèn vào holder (chỉ khi thiếu inline sprite).
    fetch(SPRITE_BASE, { credentials: 'same-origin' })
      .then(function (r) { return r.text(); })
      .then(function (txt) {
        var doc = new DOMParser().parseFromString(txt, 'image/svg+xml');
        var inner = doc.querySelector('svg');
        if (!inner) return;
        while (inner.firstChild) svg.appendChild(inner.firstChild);
      })
      .catch(function () { /* im lặng: icon sẽ rỗng nhưng app vẫn chạy */ });
  }

  /** Bỏ tiền tố "i-" nếu người gọi truyền "money" thay vì "i-money". */
  function normalize(name) {
    if (!name) return 'i-dot';
    var n = String(name).trim();
    if (n.charAt(0) === '#') n = n.slice(1);
    if (n.indexOf('i-') !== 0) n = 'i-' + n;
    return n;
  }

  function buildUse(name, extraClass) {
    var id = normalize(name);
    // Ưu tiên symbol inline (server inject) → hoạt động mọi trình duyệt.
    return '<use href="#' + id + '"></use>';
  }

  /**
   * Trả về chuỗi HTML icon.
   * @param {string} name - tên icon, ví dụ 'i-money' hoặc 'money'
   * @param {string|object} [opts] - class bổ sung, hoặc { size, cls, title }
   * @returns {string}
   */
  function icon(name, opts) {
    if (typeof opts === 'string') opts = { cls: opts };
    opts = opts || {};

    var classes = ['ico'];
    if (opts.size) classes.push('ico-' + opts.size);
    if (opts.cls) classes.push(opts.cls);

    var attrs = 'class="' + classes.join(' ') + '" aria-hidden="true"';
    if (opts.title) {
      attrs = 'class="' + classes.join(' ') + '" role="img" aria-label="' +
        String(opts.title).replace(/"/g, '&quot;') + '"';
    }

    return '<svg ' + attrs + '>' + buildUse(name) + '</svg>';
  }

  /** Chỉ phần <use> (dùng khi tự quản lý <svg>). */
  function iconUse(name) {
    return buildUse(name);
  }

  /** Chuyển toàn bộ emoji trong 1 chuỗi HTML sang icon (map tuỳ biến). */
  function replaceEmoji(html, map) {
    if (!html) return html;
    return String(html).replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, function (ch) {
      var target = map && map[ch];
      return target ? icon(target) : '';
    });
  }

  global.icon = icon;
  global.iconUse = iconUse;
  global.iconSpriteBase = SPRITE_BASE;
  global.replaceEmojiInHtml = replaceEmoji;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', ensureSprite);
    } else {
      ensureSprite();
    }
  }
})(typeof window !== 'undefined' ? window : this);
