// ============================================================
// Utility & layout functions — all declared before any calls
// ============================================================

let appVersion = '1.0.0';
// Content-hash của logo thương hiệu → cache-buster cho
// <img src="/brand/logo-*.png"> (URL nằm trong JS nên server không inject
// được ?v=). Server inject sẵn `window.BRAND_VERSION` vào HTML → đọc đồng
// bộ, không phụ thuộc thứ tự load. Fallback: fetch('/version.json').
let brandVersion = (typeof window !== 'undefined' && window.BRAND_VERSION) || '';

// ── Global shared state (used by stock.js, sales.js, customers.js, etc.) ──────
// Must be declared before any page-specific scripts that reference window.store
window.store = {};

// Load version from server for cache-busting and display
async function loadVersion() {
  try {
    const res = await fetch('/version.json');
    const data = await res.json();
    appVersion = data.version || '1.0.0';
    if (!brandVersion) brandVersion = data.brand || '';
  } catch (e) {
    appVersion = '1.0.0';
    if (!brandVersion) brandVersion = '';
  }
}

// ── Icon helper ─────────────────────────────────────────────────────────────
// Dùng sprite SVG nội bộ (server inject inline vào mọi trang HTML).
// `window.icon()` đến từ /js/icons.js; fallback tại đây để layout.js luôn
// chạy được dù file đó chưa tải xong.
function svgIcon(name, cls) {
  if (typeof window !== 'undefined' && typeof window.icon === 'function') {
    return window.icon(name, cls ? { cls: cls } : undefined);
  }
  var id = String(name || 'i-dot');
  if (id.indexOf('i-') !== 0) id = 'i-' + id;
  var classes = 'ico' + (cls ? ' ' + cls : '');
  return '<svg class="' + classes + '" aria-hidden="true"><use href="#' + id + '"></use></svg>';
}

// ============================================================
// Page structure builders
// ============================================================
function getHeader(title, icons) {
  if (icons === undefined) icons = '';
  return getHeaderWithActions(title, icons, '<a href="/" class="header-home-btn" title="Dashboard" aria-label="Dashboard">' + svgIcon('i-home') + '</a>');
}

// Generate header with custom actions
function getHeaderWithActions(title, icons, actions) {
  if (icons === undefined) icons = '';
  if (actions === undefined) actions = '';
  return `
    <a class="ds-skip" href="#main">Bỏ qua menu</a>
    <header class="topbar app-header" role="banner">
      <div class="header-logo">
        <img class="header-logo-icon" src="/brand/logo-96.png${brandVersion ? '?v=' + brandVersion : ''}" alt="" width="30" height="30" decoding="async">
        <div class="header-logo-text">
          <span class="header-title-text">${title}</span>
          <span class="header-version-text">v${appVersion}</span>
        </div>
      </div>
      <div class="header-actions" role="navigation" aria-label="Header actions">
        <span id="syncStatus" class="sync-status" role="status" aria-live="polite"></span>
        <button id="themeToggle" onclick="window.__darkMode && window.__darkMode.cycle()" title="Đổi chế độ sáng/tối" class="theme-toggle-btn touch-target"
          aria-label="Chuyển đổi chế độ sáng tối" aria-pressed="false">
          <svg id="themeToggleSun" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
          <svg id="themeToggleMoon" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:none" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
        </button>
        ${actions}
      </div>
    </header>
  `;
}

// Generate main content wrapper
function getContent(content) {
  return `
    <main id="main" class="page-content page-enter app-main">
      ${content}
    </main>
  `;
}

// Generate bottom navigation
// Supports: /dashboard, /, /customers, /sale, /stock, /report,
//           /kegs, /delivery, /purchases, /backup, /customer-detail, /expenses,
//           /devices, /analytics
function getBottomNav(currentPage) {
  const navItems = [
    { path: '/', name: 'home', icon: 'i-home', label: 'Home', isHome: true },
    { path: '/customers', name: 'kh', icon: 'i-users', label: 'KH' },
    { path: '/sale', name: 'ban', icon: 'i-beer', label: 'Bán' },
    { path: '/stock', name: 'kho', icon: 'i-box', label: 'Kho' },
    { path: '/report', name: 'baocao', icon: 'i-chart', label: 'Báo Cáo' }
  ];

  const isActive = (item) => {
    if (item.isHome) {
      return currentPage === '/dashboard' || currentPage === '/';
    }
    return currentPage === item.path;
  };

  const navHtml = navItems.map(item => {
    const active = isActive(item);
    const homeAttr = item.isHome ? ' data-nav-home="1"' : '';
    return '<a href="' + item.path + '" class="nav-item' + (active ? ' active' : '') + '" data-path="' + item.path + '" data-name="' + item.name + '"' + homeAttr + ' aria-current="' + (active ? 'page' : 'false') + '">' +
      '<span class="nav-item-icon" aria-hidden="true">' + svgIcon(item.icon) + '</span>' +
      '<span class="nav-item-label">' + item.label + '</span>' +
    '</a>';
  }).join('');

  return '<nav class="bottomnav app-bottom-nav" role="navigation" aria-label="Main navigation">' + navHtml + '</nav>';
}

// Update active nav item - call this on page load/navigation
function updateActiveNav(currentPath) {
  const normalizedPath = currentPath.replace(/\/$/, '') || '/';
  const navItems = document.querySelectorAll('.bottomnav .nav-item');
  
  navItems.forEach(item => {
    const itemPath = item.dataset.path;
    let isActive = false;
    
    if (itemPath === '/') {
      isActive = normalizedPath === '/dashboard' || normalizedPath === '/' || normalizedPath === '/index.html';
    } else {
      isActive = normalizedPath === itemPath;
    }
    
    item.classList.toggle('active', isActive);
  });
}

// Generate skeleton loading
function getSkeleton(lines = 3) {
  return Array(lines).fill(0).map(() => `
    <div class="animate-pulse mb-3">
      <div class="h-4 bg-muted rounded w-3/4 mb-2"></div>
      <div class="h-4 bg-muted rounded w-1/2"></div>
    </div>
  `).join('');
}

// Generate card skeleton
function getCardSkeleton() {
  return `
    <div class="card mb-3 animate-pulse">
      <div class="h-4 bg-muted rounded w-1/3 mb-3"></div>
      <div class="h-8 bg-muted rounded w-1/2"></div>
    </div>
  `;
}

// Auto-load version on script load
loadVersion();

// ── Global Error Boundary ─────────────────────────────────────────────────────
window.addEventListener('error', function(e) {
  // Ignore resource loading errors (favicon, etc.)
  if (e.target && (e.target.tagName === 'LINK' || e.target.tagName === 'SCRIPT' || e.target.tagName === 'IMG')) return;
});

window.addEventListener('unhandledrejection', function(e) {
  const reason = e.reason;
  // IgnoreAbortError are common and harmless
  if (reason && reason.name === 'AbortError') return;
});

// Auto-populate bottom nav on static HTML pages (report, expenses, delivery, etc.)
// These pages have <div id="bottomNavContainer"></div> and inject nav via JS after layout.js loads.
function autoInjectBottomNav() {
  if (typeof getBottomNav !== 'function') return;
  const container = document.getElementById('bottomNavContainer');
  if (!container || container.innerHTML.trim()) return;

  // Detect page from URL or body class for correct active state
  const path = window.location.pathname.replace(/\/$/, '') || '/';
  const pageMap = {
    '/expenses': '/expenses',
    '/delivery': '/delivery',
    '/report':   '/report',
    '/purchases': '/purchases',
    '/kegs':     '/kegs',
    '/customers': '/customers',
    '/preorders': '/preorders',
    '/regions':  '/regions',
  };
  const activePage = pageMap[path] || '/';
  container.innerHTML = getBottomNav(activePage);
  updateActiveNav(path);
}

// Fix PWA/Chrome standalone nav: intercept home link click and use assign()
function installBottomNavHomeNavigationFix() {
  document.addEventListener('click', function (e) {
    const a = e.target.closest && e.target.closest('.bottomnav a[data-nav-home]');
    if (!a) return;
    if (e.defaultPrevented || e.button !== 0) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    window.location.assign(a.href || '/');
  }, true);
}

/* Chiều cao thật của quick bar / thanh nhập kho.
   Vùng cuộn lùi đúng bằng số này, nên không còn khe giữa thanh và menu. */
/* iOS cắt position:fixed nếu nó nằm trong main đang overflow.
   Đưa thanh ra body khi đang cố định; bàn phím hiện thì trả về form. */
function placeDockedBar(bar) {
  if (!bar._dockHome && bar.parentElement && bar.parentElement !== document.body) {
    bar._dockHome = { parent: bar.parentElement, next: bar.nextSibling };
  }
  var fixed = window.getComputedStyle(bar).position === 'fixed';
  if (fixed) {
    if (bar.parentElement !== document.body) document.body.appendChild(bar);
    return true;
  }
  var home = bar._dockHome;
  if (home && home.parent && bar.parentElement === document.body) {
    home.parent.insertBefore(bar, home.next && home.next.parentElement === home.parent ? home.next : null);
  }
  return false;
}

function syncDockedBar() {
  var vv = window.visualViewport;
  var covered = 0;
  if (vv) {
    covered = window.innerHeight - vv.height - vv.offsetTop;
    if (covered < 80) covered = 0;
  }
  covered = Math.max(0, Math.round(covered));

  var bars = document.querySelectorAll('.quick-bar, .import-footer');
  var height = 0;
  for (var i = 0; i < bars.length; i++) {
    if (placeDockedBar(bars[i])) height = Math.max(height, bars[i].offsetHeight);
  }

  var el = document.activeElement;
  var field = null;
  var frame = null;
  var scroller = null;
  if (el && el.closest && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
    if (!el.closest('.modal-overlay-v2')) {
      scroller = el.closest('.page-content.app-main');
      if (scroller) {
        field = el.getBoundingClientRect();
        frame = scroller.getBoundingClientRect();
      }
    }
  }

  document.documentElement.style.setProperty('--keyboard-inset', covered + 'px');
  document.documentElement.classList.toggle('keyboard-open', covered > 0);
  document.documentElement.style.setProperty('--docked-bar-height', height + 'px');

  if (!scroller || !field || !frame) return;
  var pad = 12;
  if (field.bottom > frame.bottom - pad) {
    scroller.scrollTop += field.bottom - (frame.bottom - pad);
  } else if (field.top < frame.top + pad) {
    scroller.scrollTop -= (frame.top + pad) - field.top;
  }
}

function installDockedBarSync() {
  var syncScheduled = false;
  var schedule = function () {
    if (syncScheduled) return;
    syncScheduled = true;
    requestAnimationFrame(function () {
      syncScheduled = false;
      syncDockedBar();
    });
  };
  var resizeObserver = null;
  var sectionObserver = null;
  var watch = function () {
    schedule();
    if (typeof ResizeObserver !== 'undefined') {
      if (resizeObserver) resizeObserver.disconnect();
      resizeObserver = new ResizeObserver(schedule);
      document.querySelectorAll('.quick-bar, .import-footer, #contentSection').forEach(function (el) {
        resizeObserver.observe(el);
      });
    }
    var section = document.getElementById('contentSection');
    if (typeof MutationObserver !== 'undefined' && section) {
      if (sectionObserver) sectionObserver.disconnect();
      sectionObserver = new MutationObserver(schedule);
      sectionObserver.observe(section, { attributes: true, attributeFilter: ['class', 'style'] });
    }
  };
  watch();
  if (document.body && typeof MutationObserver !== 'undefined') {
    new MutationObserver(watch).observe(document.body, { childList: true, subtree: true });
  }
  window.addEventListener('app:ready', watch);
  window.addEventListener('resize', watch);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', watch);
  document.addEventListener('focusin', function () {
    setTimeout(watch, 50);
    setTimeout(watch, 350);
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      installBottomNavHomeNavigationFix();
      autoInjectBottomNav();
      installDockedBarSync();
    });
  } else {
    installBottomNavHomeNavigationFix();
    autoInjectBottomNav();
    installDockedBarSync();
  }
}

// ── Đăng ký Service Worker (global) ─────────────────────────────────────────
// Đặt ở layout.js vì file này được load ở MỌI trang (admin + driver).
// Nhờ đó mọi lần mở app đều kích hoạt kiểm tra SW update → SW mới luôn
// được cài, không bị kẹt bản cũ (bản cũ cache JS/CSS kiểu Cache-First
// → trả file cũ từ cache → user phải Ctrl+F5).
//
//  KHÔNG dùng guard `if (!navigator.serviceWorker.controller)`:
//    SW cũ đang active sẽ khiến guard bỏ qua → SW mới không bao giờ
//    được cài. Xem public/js/sw-register.js để hiểu chi tiết.
(function () {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (window.__beerSWRegistered) return; // tránh đăng ký trùng trong 1 trang
  window.__beerSWRegistered = true;

  var swUrl = '/sw.v2.js?v=' + (window.SW_VERSION || window.APP_VERSION || '38');
  // Co han 1 phut: reload 1 lan / 1 phut, du de tranh vong lap.
  var RELOAD_FLAG = 'swReloadedForUpdate';
  var RELOAD_TTL = 60 * 1000;

  function reloadOnce(sw) {
    if (!sw) return;
    try {
      var last = parseInt(sessionStorage.getItem(RELOAD_FLAG) || '0', 10);
      if (last && (Date.now() - last) < RELOAD_TTL) return;
    } catch (e) { /* im lặng */ }
    // SW khong tu skipWaiting() (tranh vong lap) → client yeu cau.
    try {
      if (sw.postMessage) sw.postMessage({ type: 'SKIP_WAITING' });
    } catch (e) { /* im lặng */ }
    function doReload() {
      try { sessionStorage.setItem(RELOAD_FLAG, String(Date.now())); } catch (e) { /* im lặng */ }
      window.location.reload();
    }
    if (sw.state === 'activated') { doReload(); return; }
    sw.addEventListener('statechange', function () {
      if (sw.state === 'activated') doReload();
    });
  }

  // updateViaCache:'none' → browser bypass HTTP cache (Nginx cache .js 30 ngày)
  navigator.serviceWorker.register(swUrl, { updateViaCache: 'none' })
    .then(function (reg) {
      // Ép kiểm tra bản mới ngay, kể cả khi SW đang active.
      if (reg && typeof reg.update === 'function') {
        reg.update().catch(function () { /* im lặng */ });
      }
      if (reg && reg.waiting) reloadOnce(reg.waiting);
      if (reg && typeof reg.addEventListener === 'function') {
        reg.addEventListener('updatefound', function () {
          var sw = reg.installing;
          if (!sw) return;
          sw.addEventListener('statechange', function () {
            if (sw.state === 'installed' && navigator.serviceWorker.controller) {
              reloadOnce(sw);
            }
          });
        });
      }
    })
    .catch(function () { /* đăng ký thất bại → im lặng, app vẫn chạy */ });

  // Khi tab quay lại foreground → kiểm tra update thêm lần nữa
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (reg && typeof reg.update === 'function') {
        reg.update().catch(function () { /* im lặng */ });
      }
    }).catch(function () { /* im lặng */ });
  });
})();

// ── Button loading state helpers ─────────────────────────────────────────────
// Used by stock.js, sales.js, purchases.js, expenses.js, and others.
// Defined early so they're available before realtime.js loads (which is deferred).

/**
 * Set button to loading state.
 * @param {HTMLButtonElement} button
 * @param {string} [loadingText] - optional text to show while loading
 * @returns {object|null} state object for restoreButtonLoading(), or null if no button
 */
function setButtonLoading(button, loadingText) {
  if (!button) return null;
  var originalText = button.innerHTML;
  button.disabled = true;
  button.dataset.originalText = originalText;
  if (loadingText) {
    button.innerHTML = loadingText + '…';
  } else {
    button.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg>…';
  }
  return { button: button };
}

/**
 * Restore button from loading state.
 * @param {object|null} btnState - state object returned by setButtonLoading()
 */
function restoreButtonLoading(btnState) {
  if (!btnState || !btnState.button) return;
  var button = btnState.button;
  button.disabled = false;
  button.innerHTML = button.dataset.originalText || button.innerHTML;
}

// ── Real-time WebSocket (Socket.IO) ────────────────────────────────────────────
// Load realtime.js after layout.js initializes.
// Uses MULTIPLE guards to prevent double-loading:
//   1. window.__BEERPOS_REALTIME__ — set by realtime.js itself (guard inside IIFE)
//   2. document.querySelector check — skip if already in DOM
//   3. window.__BEERPOS_REALTIME_LOADING__ — skip if currently loading
//
// LƯU Ý: KHÔNG set `window.__beerRealtimeRunning` ở đây.
// realtime.js có guard: `if (window.__BEERPOS_REALTIME__ || window.__beerRealtimeRunning) return;`
// → nếu layout.js set cờ đó trước, realtime.js sẽ return ngay và KHÔNG BAO GIỜ
// khởi tạo socket (bug khiến trang Driver không đồng bộ real-time).
(function () {
  function loadRealtime() {
    // Skip login page — no data to sync.
    // Quan trọng: mở socket trên trang đăng nhập sẽ nhận UNAUTHORIZED →
    // sự kiện realtime:unauthorized → điều hướng lại chính trang login →
    // vòng lặp reload vô hạn.
    var p = String(window.location.pathname || '').replace(/\/+$/, '');
    if (p === '/login' || p === '/auth/driver') return;

    // GUARD 1: realtime.js already loaded (its own __BEERPOS_REALTIME__ flag)
    if (window.__BEERPOS_REALTIME__) {
      return;
    }

    // GUARD 2: Script tag already in DOM (handles static HTML pages)
    if (document.querySelector('script[src="/js/realtime.js"]')) {
      return;
    }

    // GUARD 3: Currently being loaded (prevents race condition)
    if (window.__BEERPOS_REALTIME_LOADING__) {
      return;
    }

    window.__BEERPOS_REALTIME_LOADING__ = true;

    var script = document.createElement('script');
    // Dùng APP_VERSION do server inject (nếu có) → luôn khớp cache-busting
    // của server. Hardcode version cũ sẽ bị server redirect 302 → SW không
    // follow → 503 JSON → script chết → socket không bao giờ kết nối.
    var v = window.APP_VERSION || '20261113a';
    script.src = '/js/realtime.js?v=' + encodeURIComponent(v);
    script.defer = true;
    script.onload = function () {
      window.__BEERPOS_REALTIME_LOADING__ = false;
    };
    script.onerror = function () {
      window.__BEERPOS_REALTIME_LOADING__ = false;
    };

    document.head.appendChild(script);
  }

  // ── A4: Xử lý phiên bị thu hồi / từ chối kết nối ──────────────────────
  // Server ngắt socket khi admin huỷ phiên từ xa, khoá tài khoản, hoặc
  // đổi mật khẩu → client phải đưa người dùng về trang đăng nhập ngay.
  function handleSessionGone(detail) {
    var reason = (detail && detail.reason) || 'session_revoked';
    // Admin: dùng logout() sẵn có (xoá localStorage + cookie).
    if (typeof window.logout === 'function' && window.APP_MODE !== 'driver') {
      window.logout();
      return;
    }
    // Driver Portal: dùng Drv.logout() nếu có.
    if (window.APP_MODE === 'driver' && window.Drv && typeof window.Drv.logout === 'function') {
      window.Drv.logout();
      return;
    }
    // Dự phòng: xoá token cục bộ rồi về trang đăng nhập.
    try {
      localStorage.removeItem('beer_session_token');
      localStorage.removeItem('driver_session_token');
      localStorage.removeItem('auth_uid');
    } catch (_) {}
    // KHÔNG reload lại chính trang đăng nhập (nguyên nhân vòng lặp reload).
    var loginPath = window.APP_MODE === 'driver' ? '/auth/driver' : '/login';
    var here = String(window.location.pathname || '').replace(/\/+$/, '');
    if (here !== loginPath) window.location.href = loginPath;
  }

  window.addEventListener('realtime:session-revoked', function (e) {
    handleSessionGone(e.detail);
  });

  window.addEventListener('realtime:unauthorized', function () {
    handleSessionGone({ reason: 'unauthorized' });
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadRealtime);
  } else {
    loadRealtime();
  }
})();
