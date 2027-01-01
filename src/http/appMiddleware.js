/**
 * HTTP middleware chung + static/PWA asset routes.
 *
 * Tách khỏi `server.js` (audit vòng 6). Gọi từ server.js:
 *   require('./src/http/appMiddleware')(app, { APP_VERSION, BUILD_ID });
 *
 * Thứ tự mount quan trọng (giữ nguyên như cũ):
 *   body parser → no-cache JSON/HTML → /version.json → cache-busting redirect
 *   → brand redirect → express.static → favicon/openapi/docs/sw/manifest
 *   → HTML injection (APP_MODE, ?v=, icon sprite, SW update) → slow-request log
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const compression = require('compression');

const logger = require('../utils/logger');
const { assetVersion } = require('../utils/assetVersion');
const { injectIconSprite } = require('../utils/iconSprite');
const { getAppMode } = require('../utils/appMode');

module.exports = function installAppMiddleware(app, { APP_VERSION, BUILD_ID }) {
  const ROOT = path.join(__dirname, '..', '..');
  const PUBLIC = path.join(ROOT, 'public');

  // Express 4.18+ đã có sẵn express.json()/express.urlencoded() — không cần body-parser.
  // Giữ nguyên limit 10mb (payload bán hàng / import lớn).
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));
  app.use(compression());

  // Dynamic JSON "page data" — must not be cached by browsers/CDN (PWA SW used to cache these)
  app.use((req, res, next) => {
    const fullPath = req.baseUrl ? req.baseUrl + req.path : req.path;
    // /data endpoints + all /api/* routes must never be cached
    if (req.method === 'GET' && (fullPath.endsWith('/data') || fullPath.startsWith('/api/'))) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  // B20: Auto no-cache cho HTML pages để browser không giữ bản cũ.
  //     Hook res.writeHead để set headers NGAY KHI response bắt đầu ghi (trước cả sendFile).
  //     Tránh trường hợp user phải hard reload (Ctrl+F5) mỗi lần deploy code mới.
  //     Áp dụng cho: HTML pages + JS/CSS được load trực tiếp (không qua /public).
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    const p = req.path;
    const isHtml =
      /\.html?$/.test(p) || (!path.extname(p) && !p.startsWith('/api/') && !p.startsWith('/data'));
    if (isHtml) {
      const origWriteHead = res.writeHead.bind(res);
      res.writeHead = function (statusCode, statusMessage, headers) {
        try {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        } catch (e) {
          /* ignore */
        }
        return origWriteHead(statusCode, statusMessage, headers);
      };
    }
    next();
  });

  // ── /version.json — phục vụ ĐỘNG (dynamic) ───────────────────────────────
  // Lý do: trước đây deploy.sh ghi đè `public/version.json` (file ĐANG được
  // git track) mỗi lần deploy → working tree trên server luôn "dirty" →
  // `git pull --ff-only` bị chặn với lỗi "Cannot fast-forward your working tree".
  //
  // Nay: file trên đĩa là nguồn chuẩn cho `version` + `changelog` (do dev
  // bump qua `npm run bump:version`), còn `build`/`date` do server tự sinh
  // lúc runtime → KHÔNG file nào trên đĩa bị sửa → git tree luôn sạch.
  //
  // Route này phải được đăng ký TRƯỚC `express.static` để thắng static.
  app.get('/version.json', (req, res) => {
    let meta = { version: '1.0.0', changelog: [] };
    try {
      const raw = fs.readFileSync(path.join(ROOT, 'public', 'version.json'), 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') meta = { ...meta, ...parsed };
    } catch (e) {
      /* file chưa tồn tại → dùng giá trị mặc định */
    }
    meta.build = BUILD_ID;
    meta.date = new Date().toISOString().slice(0, 10);
    // Content-hash của logo thương hiệu → frontend dùng làm cache-buster
    // cho <img src="/brand/logo-*.png?v=..."> (URL nằm trong JS nên server
    // KHÔNG inject được ?v= → phải lấy từ đây).
    meta.brand = assetVersion('/brand/logo-96.png') || '';
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.type('application/json');
    res.send(JSON.stringify(meta, null, 2));
  });

  // ─── Cache-busting redirect cho asset JS/CSS có ?v= cũ (2026-11-22) ────────
  // Nhiều view load script ĐỘNG bằng `loadScript('/db.js?v=20260430a')` — URL
  // nằm trong inline JS nên regex inject ?v= của server KHÔNG bắt được.
  // Hệ quả: URL giữ nguyên qua mọi lần deploy → browser dùng bản HTTP
  // cache cũ (từng `immutable` 30 ngày) → client chạy code cũ mãi mãi.
  //
  // Fix: nếu request asset local có ?v= khác hash hiện tại của file đó
  // → 302 redirect sang ?v=<hash>. URL mới → browser tải file mới.
  // 2026-11-25: đổi từ APP_VERSION (git hash) sang content-hash per-file
  // (src/utils/assetVersion.js) → deploy không cần commit, không cần restart PM2.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const p = req.path;

    // ⚠️ Service Worker script: TUYỆT ĐỐI KHÔNG redirect (2026-11-25).
    // Browser từ chối đăng ký SW nếu script URL bị redirect:
    //   "SecurityError: The script resource is behind a redirect, which is disallowed."
    // → SW mới không bao giờ được cài → SW cũ (Cache-First JS/CSS) tiếp tục
    //   trả file cũ từ cache → user phải Ctrl+F5.
    // SW tự quản lý version qua URL đăng ký (`?v=<content-hash>`), nên
    // không cần redirect: URL mới → browser tải script mới → SW mới được cài.
    if (p === '/sw.js' || p === '/sw.v2.js') return next();

    const isLocalCode =
      p.startsWith('/js/') || p.startsWith('/css/') || p.startsWith('/core/') || p.startsWith('/fonts/') || p === '/db.js' || p === '/sync.js' || p === '/sync-orders.js';
    if (!isLocalCode) return next();

    const q = req.query.v;
    // Không có ?v= → phục vụ thẳng 200 (KHÔNG 302 — audit hiệu năng 2027-01-01).
    // Trước đây redirect sang ?v=<hash> tốn thêm 1 round-trip/asset ở lần đầu
    // (dashboard ~10 asset) và response 302 là no-store nên không cache được.
    // An toàn nhờ: HTML đã được server gắn ?v=<hash> cho mọi thẻ script/link;
    // URL không-v chỉ còn từ @import trong CSS / loadScript động → static
    // handler gắn cache ngắn + must-revalidate cho nhóm này (xem setHeaders)
    // nên không bị kẹt immutable khi file đổi.
    if (q === undefined) {
      req._assetNoVersion = true;
      return next();
    }

    // Hash hiện tại của file trên đĩa (mtime+size). Nếu file không tồn tại
    // → không redirect (để express.static trả 404 bình thường).
    const current = assetVersion(p);
    if (!current) return next();
    if (String(q) === current) return next();

    const newUrl = `${req.originalUrl.split('?')[0]}?v=${current}`;
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.redirect(302, newUrl);
  });

  // ── Logo thương hiệu & app icon: LUÔN redirect sang URL có content-hash ──────
  // Vì sao riêng? Ảnh logo nằm trong URL của JS/HTML, có thể không kèm `?v=`.
  // Nếu URL không có hash mà nginx cache 30 ngày (`immutable`) → đổi logo mà
  // browser vẫn hiện ảnh cũ → phải Ctrl+F5.
  // Ở đây: URL không có `?v=` (hoặc sai) → 302 sang `?v=<hash>`.
  // URL có hash đúng → express.static phục vụ, `immutable` an toàn vì
  // nội dung file không đổi khi hash không đổi.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const p = req.path;
    const isBrandAsset = p.startsWith('/brand/') || p.startsWith('/icons/');
    if (!isBrandAsset) return next();

    const current = assetVersion(p);
    if (!current) return next(); // file không tồn tại → 404 bình thường
    if (String(req.query.v) === current) return next(); // đã đúng hash

    const newUrl = `${req.originalUrl.split('?')[0]}?v=${current}`;
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.redirect(302, newUrl);
  });

  app.use(express.static(path.join(ROOT, 'public'), {
      setHeaders(res, filePath) {
        // Asset có content-hash trong tên (vd. hero-freezer.edbb3639.webp)
        // → URL thay đổi mỗi khi nội dung đổi → cache immutable 1 năm là an toàn.
        // File KHÔNG có hash (vd. video-poster.svg) → cache ngắn hơn để cập nhật kịp.
        if (/\.[0-9a-f]{8}\.(webp|png|jpg|jpeg|mp4|svg|woff2?)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (/[\\/](landing-assets|icons|brand)[\\/]/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
        } else if (/[\\/]fonts[\\/].*\.woff2$/i.test(filePath)) {
          // Font self-host (Be Vietnam Pro): tên file đã content-addressed sẵn từ Google
          // → immutable an toàn, không bao giờ đổi nội dung.
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (/[\\/]fonts[\\/]/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
        } else if (/\.(js|css)$/i.test(filePath)) {
          // ⚠️ Service Worker script: TUYỆT ĐỐI KHÔNG cache.
          // Lý do (2026-11-25): SW tự quản lý version qua URL đăng ký
          // (`/sw.v2.js?v=<version>`). Nếu server cache script 1 năm
          // (`immutable`), browser sẽ KHÔNG bao giờ tải lại script để so sánh
          // byte → SW mới (chứa fix cache-busting) KHÔNG BAO GIỜ được cài →
          // SW cũ cứ tiếp tục cache JS/CSS kiểu Cache-First → user phải Ctrl+F5.
          // `no-store` buộc browser luôn hỏi server → luôn thấy bản mới.
          if (/[\\/]sw(\.v\d+)?\.js$/i.test(filePath)) {
            res.setHeader(
              'Cache-Control',
              'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0'
            );
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          } else if (res.req && res.req._assetNoVersion) {
            // URL không ?v= (từ @import / loadScript động): KHÔNG immutable —
            // cache ngắn 1h + must-revalidate để file đổi vẫn cập nhật kịp
            // mà không tốn thêm round-trip 302 như trước.
            res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
          } else {
            // JS/CSS local có ?v=<content-hash> → URL đổi mỗi khi file đổi.
            // → cache dài hạn (1 năm) là an toàn: URL mới = nội dung mới.
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        }
      },
    })
  );

  // Favicon — always serve icon
  app.get('/favicon.ico', (req, res) => {
    res.type('image/png');
    res.sendFile(path.join(PUBLIC, 'icons', 'icon-192.png'));
  });

  // OpenAPI / Swagger UI — serve doc tĩnh từ docs/openapi.yaml
  // Doc: https://swagger.io/specification/
  app.get('/api/openapi.yaml', (req, res) => {
    res.type('text/yaml');
    res.sendFile(path.join(ROOT, 'docs', 'openapi.yaml'));
  });

  app.get('/api/docs', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.type('text/html; charset=utf-8');
    res.send(`<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>Beer POS Pro+ API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-bundle.js" crossorigin></script>
  <script>
    window.onload = () => {
      window.ui = SwaggerUIBundle({
        url: '/api/openapi.yaml',
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis
        ]
      });
    };
  </script>
</body>
</html>`);
  });

  // Service Worker v2 — always fresh, never cache
  // B21: Đổi tên file từ sw.js → sw.v2.js để force browser download SW mới trên mobile.
  //      Browser cache SW theo URL, đổi path = cache miss = download mới.
  app.get('/sw.v2.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.type('application/javascript');
    res.sendFile(path.join(PUBLIC, 'sw.v2.js'));
  });

  // sw.js cũ — serve NỘI DUNG sw.v2.js (KHÔNG redirect).
  // Lý do: Service Worker script KHÔNG được phép nằm sau redirect — Chrome/Edge
  //        ném lỗi "The script resource is behind a redirect, which is disallowed",
  //        khiến SW đã đăng ký ở /sw.js KHÔNG BAO GIỜ update được.
  //        Trả 200 + nội dung mới → SW cũ tự update, cache stale được dọn.
  //        Giữ route /sw.js để tương thích ngược với các client đã cache SW cũ.
  app.get('/sw.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.type('application/javascript');
    res.sendFile(path.join(PUBLIC, 'sw.v2.js'));
  });

  // PWA manifest — add headers for installability on iOS
  app.get('/manifest.json', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.type('application/json');
    res.sendFile(path.join(PUBLIC, 'manifest.json'));
  });

  // Inject global app context into every HTML page served by Express
  // - window.APP_MODE: 'admin' | 'public' | 'driver'
  // - window.BASE_PATH: '/' (admin) | null (public)
  // - window.APP_VERSION: git hash or timestamp for cache busting
  app.use((req, res, next) => {
    const mode = getAppMode(req);
    const origSendFile = res.sendFile.bind(res);

    res.sendFile = function (filepath, options, callback) {
      if (String(filepath).endsWith('.html')) {
        // ── Driver Portal: LUÔN là mode 'driver' ───────────────────────────────
        // getAppMode() dựa vào Host header (giaohang.* / x-app-mode). Khi mở
        // trực tiếp localhost:3111/driver/... thì Host = 'localhost' → mode
        // fallback thành 'admin' → window.APP_MODE sai → socket kết nối sai
        // room (admin) → tài xế KHÔNG nhận được event cập nhật đơn.
        // → Ép 'driver' cho mọi trang /driver/* bất kể Host.
        const isDriverPage =
          /[\\/]views[\\/]driver[\\/]/.test(filepath) ||
          /[\\/]views[\\/]driver[\\/]/.test(String((options && options.root) || ''));
        const isAdmin = !isDriverPage && mode === 'admin';
        const basePath = isAdmin ? '/' : null;

        return fs.readFile(filepath, 'utf8', (err, html) => {
          if (err) return origSendFile(filepath, options, callback);

          // Inject base tag for admin (all relative links resolve correctly)
          if (isAdmin && !html.includes('<base')) {
            html = html.replace('<head>', '<head><base href="/">');
          }

          // Inject version busting: append/replace ?v=<content-hash> to JS and CSS files
          // QUY TẮC 2026-11-25: version = hash(mtime+size) của CHÍNH file đó.
          //  - Deploy ghi file mới → hash đổi → URL đổi → browser tải bản mới.
          //  - KHÔNG cần commit (git hash không đổi) và KHÔNG cần restart PM2
          //    (BUILD_ID không đổi) → không bao giờ phải Ctrl+F5.
          // Bao gồm cả /db.js (file gốc ở public/, nằm ngoài /js/).
          html = html.replace(
            /(<\s*(?:script|img|link)\s+[^>]*(?:src|href)\s*=\s*["'])(\/[^"']+)(")/gi,
            (match, prefix, path, suffix) => {
              // Chỉ bust version cho asset local: /js/, /css/, /brand/, /icons/, /db.js
              const isLocalCode =
                path.startsWith('/js/') ||
                path.startsWith('/css/') ||
                path.startsWith('/core/') ||
                path.startsWith('/fonts/') ||
                path.startsWith('/brand/') ||
                path.startsWith('/icons/') ||
                path === '/apple-touch-icon.png' ||
                path === '/db.js' ||
                path === '/sw.js' ||
                path === '/sw.v2.js';
              if (isLocalCode) {
                // Remove existing ?v= param to avoid double ?v=...&v=...
                const cleanPath = path.replace(/\?v=[^&]*/, '');
                // Hash nội dung riêng cho từng file: file nào đổi thì chỉ file
                // đó đổi URL → các file khác vẫn được cache như cũ (nhanh hơn).
                const ver = assetVersion(cleanPath);
                if (!ver) return match; // file không tồn tại → giữ nguyên
                return `${prefix}${cleanPath}?v=${ver}${suffix}`;
              }
              return match;
            }
          );

          // ── Inject icon sprite INLINE (2026-11-30) ────────────────────────
          // Vì sao inline?
          //   `<use href="/icons/sprite.svg#i-money">` (external reference) KHÔNG
          //   hoạt động trên Safari/Firefox cũ → icon không hiện.
          //   Inject inline `<symbol id="i-money">` vào <body> → mọi trình duyệt
          //   đều hỗ trợ, không cần request thêm, không phụ thuộc mạng.
          //   Cache: đọc file 1 lần, hash theo mtime → reload khi file đổi.
          html = injectIconSprite(html);

          // Inject app context globals
          const effectiveMode = isDriverPage ? 'driver' : mode;
          const brandHash = assetVersion('/brand/logo-96.png') || '';
          // Content-hash per-file cho script nạp ĐỘNG (loadScript trong view):
          // view dùng window.ASSET_VERSIONS['/js/x.js'] thay cho APP_VERSION (git hash)
          // → URL đúng hash ngay lần đầu, không bị 302, được HTTP cache immutable.
          const dynamicAssets = ['/js/utils.js', '/js/format.js', '/js/vendor/dexie.min.js',
            '/db.js', '/sync-orders.js', '/js/vendor/fuse.min.js', '/js/fuzzy-search.js',
            '/js/product-grid.js', '/js/toast.js', '/js/sales-state.js', '/js/sales-core.js',
            '/js/sales-invoice.js', '/js/sales-edit.js', '/js/sales-pos.js',
            '/js/sales-checkout.js', '/js/sales-kegs.js', '/js/sales.js', '/sync.js',
            '/js/stock.js', '/js/driver/core.js', '/js/driver/api-shim.js',
            '/js/driver/shell.js', '/js/driver/sync.js', '/js/driver/customers.js',
            '/js/driver/home.js', '/js/driver/keg-receipt.js', '/js/driver/receipt-view.js',
            '/js/driver/receipt-print.js', '/js/sw-register.js'];
          const assetVersions = {};
          dynamicAssets.forEach((p) => { const v = assetVersion(p); if (v) assetVersions[p] = v; });
          const ctxScript = `<script>
window.APP_MODE = '${effectiveMode}';
window.BASE_PATH = ${basePath ? `'${basePath}'` : 'null'};
window.APP_VERSION = '${APP_VERSION}';
window.BRAND_VERSION = '${brandHash}';
window.SW_VERSION = '${assetVersion('/sw.v2.js') || APP_VERSION}';
window.ASSET_VERSIONS = ${JSON.stringify(assetVersions)};
</script>`;

          if (!html.includes('window.APP_MODE')) {
            // ⚠️ Phải inject NGAY SAU <head> (trước mọi <script src>) để
            // window.BRAND_VERSION có sẵn khi layout.js chạy.
            // Nếu inject cuối </head> mà layout.js nằm trong <head> → layout.js
            // đọc BRAND_VERSION lúc init → rỗng → logo không có ?v= → cache cũ.
            html = html.replace(/<head(\s[^>]*)?>/i, (m) => m + ctxScript);
          }

          // ── Ép SW update trên MỌI trang (2026-11-25) ────────────────────────
          // Vì sao inject ở đây thay vì chỉ dựa vào layout.js:
          //   layout.js có thể đang bị SW cache bản CŨ (Cache-First) → trong bản
          //   cũ đó chưa có logic đăng ký SW → SW mới không bao giờ được cài →
          //   SW cũ tiếp tục cache JS/CSS → user phải Ctrl+F5.
          //   Script inline này KHÔNG phụ thuộc file nào → chạy được ở mọi trang.
          //
          //   `?v=<content-hash của sw.v2.js>`: URL đổi mỗi khi SW code đổi →
          //   browser tải script mới → so sánh byte → cài SW mới.
          //   `updateViaCache:'none'`: bypass HTTP cache khi tải script SW.
          //   `reg.update()`: ép kiểm tra ngay cả khi SW đang active.
          const swVer = assetVersion('/sw.v2.js');
          if (swVer) {
            const swUpdateScript = `<script>
(function(){
  if (!('serviceWorker' in navigator)) return;
  if (window.__beerSWUpdateInjected) return;
  window.__beerSWUpdateInjected = true;
  var RELOAD_FLAG = 'swReloadedForUpdate';
  var RELOAD_TTL = 60 * 1000;
  function canReload() {
    try {
      var last = parseInt(sessionStorage.getItem(RELOAD_FLAG) || '0', 10);
      return !(last && (Date.now() - last) < RELOAD_TTL);
    } catch (e) { return true; }
  }
  function markReloaded() {
    try { sessionStorage.setItem(RELOAD_FLAG, String(Date.now())); } catch (e) {}
  }
  function activateAndReload(sw) {
    if (!sw || !canReload()) return;
    // SW khong tu skipWaiting() (tranh vong lap reload) → client yeu cau.
    try { if (sw.postMessage) sw.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
    var done = function () {
      if (!canReload()) return;
      markReloaded();
      window.location.reload();
    };
    if (sw.state === 'activated') { done(); return; }
    sw.addEventListener('statechange', function () {
      if (sw.state === 'activated') done();
    });
  }
  try {
    navigator.serviceWorker.register('/sw.v2.js?v=${swVer}', { updateViaCache: 'none' })
      .then(function (reg) {
        if (reg && typeof reg.update === 'function') reg.update().catch(function(){});
        if (reg && reg.waiting) {
          activateAndReload(reg.waiting);
        }
        if (reg && typeof reg.addEventListener === 'function') {
          reg.addEventListener('updatefound', function () {
            var sw = reg.installing;
            if (!sw) return;
            sw.addEventListener('statechange', function () {
              if (sw.state === 'installed' && navigator.serviceWorker.controller) {
                activateAndReload(sw);
              }
            });
          });
        }
      })
      .catch(function(){});
  } catch (e) { /* im lặng */ }
})();
</script>`;
            if (!html.includes('__beerSWUpdateInjected')) {
              html = html.replace('</head>', swUpdateScript + '</head>');
            }
          }

          // No-cache for HTML to ensure fresh content on refresh
          res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.set('Pragma', 'no-cache');
          res.set('Expires', '0');
          res.type('text/html').send(html);
        });
      }
      return origSendFile(filepath, options, callback);
    };
    next();
  });

  // Request logger — log slow requests (>500ms) or errors
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - start;
      if (ms > 500 || res.statusCode >= 400) {
        logger.http(`${req.method} ${req.url} ${res.statusCode} ${ms}ms`);
      }
    });
    next();
  });
};
