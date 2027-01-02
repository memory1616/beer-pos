/**
 * ============================================================
 * Driver Portal — Core JS
 * ============================================================
 * - API client gọi /api/driver/* (tự thêm Bearer token)
 * - Auth: dùng cookie host-only `driver_session_token` + token fallback
 * - Toast / Modal helpers
 * - Format tiền VND, ngày giờ
 * ============================================================
 */
(function () {
  'use strict';

  var SESSION_KEY = 'driver_session_token';

  // ── Nhóm 1: Chống 429 + hiển thị trạng thái đồng bộ ────────────────────
  // GET lặp lại (settings, products, dashboard từ nhiều tab/PWA) không được
  // đốt quota mutation. Cache ngắn theo URL + dedupe in-flight, và retry
  // có tôn trọng `Retry-After` cho GET khi server vẫn trả 429/5xx.
  var READ_CACHE_MS = 10000;
  var readCache = Object.create(null);
  var inflightReads = Object.create(null);
  var MAX_READ_RETRIES = 1;
  var readRetryTimers = Object.create(null);

  var lastSyncAt = 0;
  var syncState = 'online'; // online | waiting | offline
  var syncListeners = [];
  var syncTimer = null;

  function emitSyncState() {
    for (var i = 0; i < syncListeners.length; i++) {
      try { syncListeners[i](syncState, lastSyncAt); } catch (_) {}
    }
    renderSyncIndicator();
  }

  function setSyncState(state) {
    if (syncState === state) return;
    syncState = state;
    emitSyncState();
  }

  function markSyncSuccess() {
    lastSyncAt = Date.now();
    setSyncState('online');
    try { localStorage.setItem('drv_last_sync_at', String(lastSyncAt)); } catch (_) {}
  }

  function markSyncBusy(waitMs) {
    setSyncState('waiting');
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      syncTimer = null;
      setSyncState(navigator.onLine === false ? 'offline' : 'online');
    }, Math.max(1000, Math.min(waitMs || 15000, 60000)));
  }

  function onSyncState(fn) {
    if (typeof fn !== 'function') return function () {};
    syncListeners.push(fn);
    return function () {
      var idx = syncListeners.indexOf(fn);
      if (idx !== -1) syncListeners.splice(idx, 1);
    };
  }

  function getSyncStatus() {
    return { state: syncState, lastSyncAt: lastSyncAt, retryCount: 0 };
  }

  function renderSyncIndicator() {
    var el = document.getElementById('drv-sync-indicator');
    if (!el) return;
    var labels = {
      online: navigator.onLine === false ? 'Ngoại tuyến' : 'Đã đồng bộ',
      waiting: 'Đang chờ đồng bộ',
      offline: 'Ngoại tuyến'
    };
    var text = labels[syncState] || 'Đã đồng bộ';
    if (syncState === 'online' && lastSyncAt) {
      var d = new Date(lastSyncAt);
      var hh = String(d.getHours()).padStart(2, '0');
      var mm = String(d.getMinutes()).padStart(2, '0');
      text += ' ' + hh + ':' + mm;
    }
    if (el.textContent !== text) el.textContent = text;
    el.setAttribute('data-sync-state', syncState === 'online' && navigator.onLine === false ? 'offline' : syncState);
    el.setAttribute('title', text + '. Nhấn để thử đồng bộ lại.');
  }

  /** Gọi lại các callback refresh của sync.js cùng lúc với nút "Thử lại". */
  function retrySyncNow() {
    markSyncBusy(4000);
    window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'sync' } }));
    emitSyncState();
  }

  window.addEventListener('online', function () {
    if (syncState !== 'waiting') setSyncState(navigator.onLine === false ? 'offline' : 'online');
    renderSyncIndicator();
  });
  window.addEventListener('offline', function () {
    setSyncState('offline');
  });

  // ── Chống vòng lặp reload ───────────────────────────────────────────────
  // Nếu trang bị redirect liên tục (login ↔ dashboard), dừng ngay sau N lần
  // trong 10 giây và báo lỗi thay vì reload mãi.
  var REDIRECT_GUARD_KEY = 'drv_redirect_guard';
  var MAX_REDIRECTS = 5;
  var REDIRECT_WINDOW_MS = 10000;

  function guardRedirect(target) {
    var now = Date.now();
    var info = { count: 0, first: now, last: now };
    try {
      var raw = sessionStorage.getItem(REDIRECT_GUARD_KEY);
      if (raw) info = JSON.parse(raw);
    } catch (_) {}

    if (now - (info.first || now) > REDIRECT_WINDOW_MS) {
      info = { count: 0, first: now, last: now };
    }
    info.count = (info.count || 0) + 1;
    info.last = now;
    try { sessionStorage.setItem(REDIRECT_GUARD_KEY, JSON.stringify(info)); } catch (_) {}

    if (info.count > MAX_REDIRECTS) {
      try { sessionStorage.removeItem(REDIRECT_GUARD_KEY); } catch (_) {}
      console.error('[DRIVER] Dừng vòng lặp chuyển trang sau ' + info.count +
        ' lần redirect liên tiếp. Trang hiện tại: ' + location.pathname);
      if (typeof toast === 'function') {
        toast('Đã dừng tải lại liên tục. Vui lòng kiểm tra kết nối mạng.', 'error');
      }
      return false;
    }
    return true;
  }

  /** Xoá bộ đếm khi điều hướng bình thường (không phải vòng lặp). */
  function clearRedirectGuard() {
    try { sessionStorage.removeItem(REDIRECT_GUARD_KEY); } catch (_) {}
  }

  /** Trang đăng nhập của Driver Portal (dùng để tránh reload chính nó). */
  function isLoginPage() {
    var p = String(location.pathname || '').replace(/\/+$/, '');
    return p === '/auth/driver' || p === '/auth/driver/login';
  }

  /**
   * Đưa tài xế về trang đăng nhập — AN TOÀN (chống reload vô hạn).
   *
   * BUG ĐÃ SỬA (vòng lặp reload liên tục trên production):
   *  1. Handler `realtime:unauthorized` gọi thẳng `window.location.href =
   *     '/auth/driver'`. Khi người dùng ĐÃ ở trang /auth/driver, lệnh này
   *     RELOAD lại chính trang đó → socket lại kết nối → lại unauthorized →
   *     reload → vòng lặp vô hạn (tab trắng nhấp nháy liên tục).
   *
   *  2. Khi token trong localStorage hỏng nhưng COOKIE `driver_session_token`
   *     vẫn còn hiệu lực, server GET /auth/driver sẽ redirect về /driver
   *     → tạo ping-pong /auth/driver ⇄ /driver.
   *
   * Sửa:
   *  - Đã ở trang login → KHÔNG điều hướng (chặn reload).
   *  - Dùng `location.replace()` thay vì `location.href` → không tạo thêm
   *    entry trong lịch sử, tránh nút "Back" quay lại trang lỗi.
   *  - Xoá luôn cookie phiên để server không còn redirect ngược lại.
   */
  function redirectToLogin() {
    if (isLoginPage()) {
      // Đã ở trang login rồi → không reload (nguyên nhân vòng lặp).
      return;
    }
    if (!guardRedirect('/auth/driver')) return;
    // Xoá cookie phiên phía server để GET /auth/driver KHÔNG redirect
    // ngược về /driver (cookie là httpOnly nên JS không xoá được).
    // `?logout=1` là chốt chặn phía server nếu POST logout chưa kịp xong.
    try {
      fetch('/auth/driver/logout', { method: 'POST', credentials: 'include' })
        .catch(function () {});
    } catch (_) {}
    window.location.replace('/auth/driver?logout=1');
  }

  // ── A4: Nạp realtime.js cho Driver Portal ────────────────────────────────
  // Driver Portal cần socket để nhận thông báo phiên bị thu hồi từ xa
  // (admin huỷ phiên / khoá tài khoản) và đồng bộ đơn giữa các trang.
  // Trước A4 chỉ trang /driver/ban-hang nạp realtime (qua layout.js).
  function loadRealtime() {
    if (window.__BEERPOS_REALTIME__) return;
    if (document.querySelector('script[src*="/js/realtime.js"]')) return;
    if (window.__BEERPOS_REALTIME_LOADING__) return;

    // KHÔNG mở socket trên trang đăng nhập: socket chưa xác thực sẽ nhận
    // UNAUTHORIZED → sự kiện realtime:unauthorized → điều hướng lại
    // /auth/driver → reload vòng lặp. Trang login không cần realtime.
    if (isLoginPage()) return;

    window.__BEERPOS_REALTIME_LOADING__ = true;
    var script = document.createElement('script');
    // Dùng APP_VERSION do server inject (nếu có) → luôn khớp cache-busting
    // của server. Hardcode version cũ sẽ bị server redirect 302 → SW không
    // follow → 503 JSON → script chết → socket không bao giờ kết nối.
    var v = window.APP_VERSION || '20261113a';
    script.src = '/js/realtime.js?v=' + encodeURIComponent(v);
    script.defer = true;
    script.onload = function () { window.__BEERPOS_REALTIME_LOADING__ = false; };
    script.onerror = function () { window.__BEERPOS_REALTIME_LOADING__ = false; };
    document.head.appendChild(script);
  }

  // ── Thông báo đơn giao mới (realtime + Web Push) ─────────────────────────
  // Nạp 2 module:
  //  - notify.js: hiển thị banner + âm báo + rung khi nhận `order:assigned`.
  //  - push.js  : đăng ký Web Push (Service Worker) cho thiết bị tài xế.
  // ── Báo đơn PENDING bỏ lỡ khi tài xế mở lại app ─────────────────────────
  // Socket.IO chỉ báo khi tab đang mở; nếu điện thoại khoá / mạng rớt thì
  // tài xế có thể bỏ lỡ đơn. Khi mở lại, đối chiếu tập sale_id PENDING từ
  // /api/driver/deliveries với tập đã thấy lưu locally → phát alert cho đơn mới.
  // Lần đầu (chưa có tập) chỉ seed, KHÔNG replay đơn cũ.
  var SEEN_DELIVERIES_KEY = 'drv_seen_delivery_ids';
  var MAX_SEEN_DELIVERIES = 300;
  var missedCheckInFlight = false;

  function getSeenKey() {
    var u = (window.DRV_USER && window.DRV_USER.username) || 'anonymous';
    return SEEN_DELIVERIES_KEY + ':' + u;
  }

  async function checkMissedOrders() {
    if (missedCheckInFlight || isLoginPage() || !getToken()) return;
    missedCheckInFlight = true;
    try {
      var seenKey = getSeenKey();
      var raw = null;
      try { raw = localStorage.getItem(seenKey); } catch (_) {}
      var seen = new Set();
      var hasSeen = raw !== null;
      if (hasSeen) {
        try {
          var arr = JSON.parse(raw);
          if (Array.isArray(arr)) arr.forEach(function (id) { seen.add(Number(id)); });
        } catch (_) { hasSeen = false; }
      }

      var data = await api('/api/driver/deliveries');
      // /api/driver/deliveries trả `delivery_status` (từ delivery_records),
      // không phải `status`. Row chưa có delivery_records → null = chờ giao.
      var openOrders = ((data && data.deliveries) || []).filter(function (r) {
        var st = r.delivery_status;
        return r.sale_id != null && (st === 'PENDING' || st === 'IN_PROGRESS' || st == null);
      });

      if (!hasSeen) {
        openOrders.forEach(function (r) { seen.add(Number(r.sale_id)); });
        try {
          localStorage.setItem(
            seenKey,
            JSON.stringify(Array.from(seen).slice(-MAX_SEEN_DELIVERIES))
          );
        } catch (_) {}
        return;
      }

      var unseen = [];
      openOrders.forEach(function (r) {
        var id = Number(r.sale_id);
        // Chỉ báo đơn ở trạng thái CHỜ GIAO (PENDING / chưa có phiếu).
        // Đơn IN_PROGRESS đã thấy trước đó không bị báo lại.
        if (!seen.has(id) && (r.delivery_status === 'PENDING' || r.delivery_status == null)) {
          unseen.push({ id: id, row: r });
        }
        seen.add(id);
      });

      try {
        localStorage.setItem(
          seenKey,
          JSON.stringify(Array.from(seen).slice(-MAX_SEEN_DELIVERIES))
        );
      } catch (_) {}

      unseen.forEach(function (item) {
        var r = item.row;
        window.dispatchEvent(new CustomEvent('driver:order-assigned', {
          detail: {
            saleId: item.id,
            customerName: r.customer_name || null,
            customerAddress: r.customer_address || null,
            customerPhone: r.customer_phone || null,
            kegs: r.expected_kegs || 0,
            liters: r.expected_liters || 0,
          },
        }));
      });
    } catch (err) {
      console.warn('[DRIVER] checkMissedOrders failed', err);
    } finally {
      missedCheckInFlight = false;
    }
  }

  function loadNotifyModules() {
    // Trang login chưa có phiên tài xế: không đăng ký SW/push, tránh tốn
    // main-thread và tránh reload vòng lặp khi chưa xác thực.
    if (isLoginPage()) return;

    var v = window.APP_VERSION || '20261113a';
    var files = [
      '/js/driver/notify.js?v=' + encodeURIComponent(v),
      '/js/driver/push.js?v=' + encodeURIComponent(v)
    ];
    var pushScript = null;
    files.forEach(function (src) {
      if (document.querySelector('script[src="' + src + '"]')) return;
      var s = document.createElement('script');
      s.src = src;
      s.defer = true;
      if (src.indexOf('/push.js?') === 0) pushScript = s;
      document.head.appendChild(s);
    });

    // Đồng bộ subscription ngay khi push.js nạp xong (không dùng hằng số 800ms
    // dễ bị race trên mạng chậm).
    function runPushSync() {
      if (window.DrvPush && window.DrvPush.autoEnableIfGranted) {
        window.DrvPush.autoEnableIfGranted();
      }
    }
    if (pushScript) {
      pushScript.addEventListener('load', runPushSync);
      pushScript.addEventListener('error', function () {
        console.warn('[DRIVER] Không nạp được push.js');
      });
    } else {
      runPushSync();
    }
    checkMissedOrders();
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        checkMissedOrders();
        renderSyncIndicator();
      }
    });
    window.addEventListener('online', function () { checkMissedOrders(); });
    try {
      var last = parseInt(localStorage.getItem('drv_last_sync_at') || '0', 10);
      if (last) lastSyncAt = last;
    } catch (_) {}
    renderSyncIndicator();
  }

  // ── Token ───────────────────────────────────────────────────────────────
  function getToken() {
    try { return localStorage.getItem(SESSION_KEY) || null; } catch (_) { return null; }
  }

  function setToken(t) {
    try { if (t) localStorage.setItem(SESSION_KEY, t); else localStorage.removeItem(SESSION_KEY); } catch (_) {}
  }

  // ── API ─────────────────────────────────────────────────────────────────
  async function api(path, options) {
    options = options || {};
    var method = (options.method || 'GET').toUpperCase();
    var isRead = method === 'GET' || method === 'HEAD';
    if (isRead && !options.skipCache) {
      var cacheKey = method + ' ' + path;
      var now = Date.now();
      var cached = readCache[cacheKey];
      if (cached && now - cached.at < READ_CACHE_MS) {
        return cached.data;
      }
      if (inflightReads[cacheKey]) return inflightReads[cacheKey];
    }

    var run = (async function () {
      var attempt = 0;
      while (true) {
        var headers = Object.assign(
          { 'Content-Type': 'application/json' },
          options.headers || {}
        );

        var token = getToken();
        if (token) headers['Authorization'] = 'Bearer ' + token;

        var res = await fetch(path, {
          method: method,
          headers: headers,
          credentials: 'include',
          cache: 'no-store',
          body: options.body ? JSON.stringify(options.body) : undefined
        });

        // CHỈ redirect khi phiên thực sự hết hạn (401).
        // 429 (rate-limit) / 5xx / lỗi mạng KHÔNG được redirect — nếu không sẽ
        // tạo vòng lặp reload: 429 → /auth/driver → /driver → 429 → ...
        if (res.status === 401) {
          setToken(null);
          redirectToLogin();
          throw new Error('Phiên đăng nhập đã hết hạn');
        }

        var data = null;
        try { data = await res.json(); } catch (_) { data = {}; }

        if (!res.ok) {
          var waitSec = parseInt(res.headers.get('Retry-After') || '0', 10) || 60;

          // GET/HEAD bị 429/5xx tạm thời → chờ đúng Retry-After rồi thử lại
          // 1 lần. Không retry mutation (tránh tạo đơn trùng / ghi đôi).
          // Không retry 401/403/404 (lỗi phiên hoặc không tìm thấy).
          if (isRead && attempt < MAX_READ_RETRIES && (res.status === 429 || res.status >= 500)) {
            attempt++;
            markSyncBusy(waitSec * 1000);
            await new Promise(function (resolve) {
              if (readRetryTimers[path]) clearTimeout(readRetryTimers[path]);
              readRetryTimers[path] = setTimeout(function () {
                delete readRetryTimers[path];
                resolve();
              }, Math.min(Math.max(waitSec, 1), 60) * 1000);
            });
            continue;
          }

          var msg = data.error || 'Lỗi ' + res.status;
          var err = new Error(msg);
          err.status = res.status;
          err.data = data;
          if (res.status === 429) {
            err.rateLimited = true;
            err.retryAfterSec = waitSec;
            notifyRateLimited(waitSec);
            markSyncBusy(waitSec * 1000);
          } else if (res.status >= 500) {
            markSyncBusy(15000);
          }
          // ĐƠN TRÙNG trong ngày (409) → nhấn mạnh để tài xế mở đơn cũ ra sửa,
          // tránh tạo đơn mới rồi giao 2 lần cho cùng 1 khách.
          if (res.status === 409 && data && data.code === 'DUPLICATE_SAME_DAY_SALE') {
            err.duplicateSale = true;
            err.duplicateSaleId = data.duplicateSaleId || null;
          }
          throw err;
        }

        if (isRead) {
          readCache[method + ' ' + path] = { at: Date.now(), data: data };
          markSyncSuccess();
        }
        return data;
      }
    })();

    if (isRead && !options.skipCache) {
      var key = method + ' ' + path;
      inflightReads[key] = run;
      try { return await run; } finally { delete inflightReads[key]; }
    }
    return run;
  }

  var API = {
    get: function (p) { return api(p); },
    post: function (p, b) { return api(p, { method: 'POST', body: b || {} }); },
    put: function (p, b) { return api(p, { method: 'PUT', body: b || {} }); },
    patch: function (p, b) { return api(p, { method: 'PATCH', body: b || {} }); },
    del: function (p) { return api(p, { method: 'DELETE' }); },

    me: function () { return api('/api/driver/me'); },
    dashboard: function () { return api('/api/driver/dashboard'); },
    products: function () { return api('/api/driver/products'); },
    prices: function (customerId) {
      return api('/api/driver/prices?customerId=' + encodeURIComponent(customerId));
    },
    customers: function (q) {
      return api('/api/driver/customers' + (q ? '?q=' + encodeURIComponent(q) : ''));
    },
    customer: function (id) { return api('/api/driver/customers/' + id); },
    createCustomer: function (b) { return api('/api/driver/customers', { method: 'POST', body: b }); },
    sales: function (params) {
      var qs = params ? '?' + new URLSearchParams(params).toString() : '';
      return api('/api/driver/sales' + qs);
    },
    sale: function (id) { return api('/api/driver/sales/' + id); },
    createSale: function (b) { return api('/api/driver/sales', { method: 'POST', body: b }); },
    updateSale: function (id, b) { return api('/api/driver/sales/' + id, { method: 'PUT', body: b }); },
    deleteSale: function (id) { return api('/api/driver/sales/' + id, { method: 'DELETE' }); },
    deliveries: function (date) {
      return api('/api/driver/deliveries' + (date ? '?date=' + date : ''));
    },
    deliveryHistory: function (params) {
      var qs = params ? '?' + new URLSearchParams(params).toString() : '';
      return api('/api/driver/deliveries/history' + qs);
    },
    createDelivery: function (saleId) {
      return api('/api/driver/deliveries', { method: 'POST', body: { saleId: saleId } });
    },
    delivery: function (id) { return api('/api/driver/deliveries/' + id); },
    setDeliveryStatus: function (id, status, extra) {
      var body = Object.assign({ status: status }, extra || {});
      return api('/api/driver/deliveries/' + id + '/status', { method: 'PATCH', body: body });
    },
    confirmDelivery: function (id, payload) {
      return api('/api/driver/deliveries/' + id + '/confirm', { method: 'POST', body: payload });
    },
    recordDiscrepancy: function (id, payload) {
      return api('/api/driver/deliveries/' + id + '/discrepancy', { method: 'POST', body: payload });
    },
    updateDeliveryKegs: function (id, collectedKegs) {
      return api('/api/driver/deliveries/' + id + '/kegs', {
        method: 'POST', body: { collectedKegs: collectedKegs }
      });
    },
    payDebt: function (customerId, amount, note) {
      return api('/api/driver/payments', {
        method: 'POST',
        body: { customerId: customerId, amount: amount, note: note }
      });
    },
    customerDebts: function (id) { return api('/api/driver/debts/' + id); },

    // ── Tiền mặt tài xế ──
    recordCashCollection: function (b) {
      return api('/api/driver/cash-collections', { method: 'POST', body: b });
    },
    cashReport: function (date) {
      var qs = date ? '?date=' + encodeURIComponent(date) : '';
      return api('/api/driver/cash-report' + qs);
    },

    // ── POS nâng cao (khuyến mãi, QR, vỏ, đổi lỗi, trạng thái thanh toán) ──
    promotionsOverview: function (customerId) {
      return api('/api/driver/promotions/overview/' + encodeURIComponent(customerId));
    },
    qrAccounts: function () { return api('/api/driver/qr-accounts'); },
    updateSaleKegs: function (id, deliver, returned) {
      return api('/api/driver/sales/' + id + '/kegs', {
        method: 'POST',
        body: { deliver: deliver, returned: returned }
      });
    },
    replacement: function (b) {
      return api('/api/driver/replacement', { method: 'POST', body: b });
    },
    updatePaymentStatus: function (id, status) {
      return api('/api/driver/sales/' + id + '/payment-status', {
        method: 'PATCH', body: { payment_status: status }
      });
    },

    // ── Phiếu thu vỏ (tài xế thu vỏ rỗng ngoài chuyến giao) ──
    kegReceipts: function (limit) {
      var qs = limit ? '?limit=' + encodeURIComponent(limit) : '';
      return api('/api/driver/keg-receipts' + qs);
    },
    kegReceipt: function (id) {
      return api('/api/driver/keg-receipts/' + encodeURIComponent(id));
    },
    createKegReceipt: function (b) {
      return api('/api/driver/keg-receipts', { method: 'POST', body: b });
    },
    updateKegReceipt: function (id, b) {
      return api('/api/driver/keg-receipts/' + encodeURIComponent(id), { method: 'PATCH', body: b });
    },
    deleteKegReceipt: function (id) {
      return api('/api/driver/keg-receipts/' + encodeURIComponent(id), { method: 'DELETE' });
    }
  };

  // ── Format ──────────────────────────────────────────────────────────────
  function money(n) {
    var num = Number(n) || 0;
    return new Intl.NumberFormat('vi-VN', {
      style: 'currency', currency: 'VND', maximumFractionDigits: 0
    }).format(num);
  }

  function moneyShort(n) {
    var num = Number(n) || 0;
    if (num >= 1000000) return (num / 1000000).toFixed(1).replace('.', ',') + ' tr';
    if (num >= 1000) return (num / 1000).toFixed(0) + 'k';
    return String(num);
  }

  function num(n) {
    return new Intl.NumberFormat('vi-VN').format(Number(n) || 0);
  }

  /**
   * Format số tiền có dấu phân cách hàng nghìn để hiển thị trong ô nhập.
   * Dùng dấu CHẤM (1.000.000) — đúng chuẩn Việt Nam, khớp `Drv.num()`.
   *
   * Vì sao cần (2026-12-03): ô "Số tiền mặt nhận" nhập tay, tài xế dễ
   * đọc nhầm số tiền khi không có dấu phân cách (1500000 dễ tưởng là
   * 150.000 × 10). Có dấu chấm thì nhìn là ra ngay.
   *
   * Dùng cho ô nhập (type="text"): giá trị trả về là CHUỖI đã format,
   * khi gửi API phải parse lại bằng `Drv.parseAmount()`.
   */
  function formatAmount(n) {
    var num = Number(n);
    if (!isFinite(num)) return '';
    return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(num);
  }

  /** Parse chuỗi đã format (1.000.000) về số. */
  function parseAmount(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    var s = String(v == null ? '' : v).replace(/[^\d.,-]/g, '');
    // Bỏ dấu phân cách: cả dấu chấm lẫn dấu phẩy đều là ký tự nhóm.
    s = s.replace(/[.,]/g, '');
    var n = parseFloat(s);
    return isFinite(n) ? n : 0;
  }

  function dateLabel(d) {
    if (!d) return '';
    var parts = String(d).split(' ');
    var dt = parts[0].split('-');
    if (dt.length === 3) return dt[2] + '/' + dt[1] + '/' + dt[0];
    return d;
  }

  function timeNow() {
    var d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  // ── Bản đồ / Chỉ đường ─────────────────────────────────────────────────
  /**
   * Tạo link Google Maps chỉ đường tới khách hàng.
   * - Có lat/lng  → điểm chính xác
   * - Chỉ có địa chỉ → tìm theo text
   * Trả về null nếu không có đủ thông tin.
   */
  function mapDirectionsLink(customer) {
    if (!customer) return null;
    var lat = customer.lat;
    var lng = customer.lng;
    var hasPoint = lat !== null && lat !== undefined && lng !== null && lng !== undefined &&
                   lat !== '' && lng !== '' && !isNaN(Number(lat)) && !isNaN(Number(lng));

    if (hasPoint) {
      return 'https://www.google.com/maps/dir/?api=1&destination=' +
        encodeURIComponent(Number(lat) + ',' + Number(lng));
    }

    var address = (customer.address || '').trim();
    if (!address) return null;

    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(address);
  }

  /** Mở Google Maps chỉ đường (tab mới) */
  function openDirections(customer) {
    var link = mapDirectionsLink(customer);
    if (!link) {
      toast('Khách chưa có địa chỉ hoặc tọa độ để chỉ đường', 'warning');
      return null;
    }
    window.open(link, '_blank', 'noopener');
    return link;
  }

  /** Link gọi điện cho khách */
  function telLink(phone) {
    var p = (phone || '').replace(/[^\d+]/g, '');
    return p ? 'tel:' + p : null;
  }

  // ── Toast ───────────────────────────────────────────────────────────────
  var toastTimer = null;
  function toast(msg, type) {
    var el = document.getElementById('drv-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'drv-toast';
      el.className = 'drv-toast';
      document.body.appendChild(el);
    }
    el.className = 'drv-toast' + (type ? ' drv-toast--' + type : '');
    el.textContent = msg;
    el.style.display = 'block';

    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.style.display = 'none'; }, 2800);
  }

  // ── Cảnh báo rate-limit (429) ───────────────────────────────────────────
  // Hiển thị 1 lần mỗi 60s để không spam khi nhiều request cùng lúc bị chặn.
  var lastRateLimitToast = 0;
  function notifyRateLimited(retryAfterSec) {
    var now = Date.now();
    if (now - lastRateLimitToast < 60000) return;
    lastRateLimitToast = now;
    var wait = retryAfterSec || 60;
    toast('Máy chủ đang bận, vui lòng thử lại sau ' + wait + ' giây', 'warning');
  }

  // ── Modal ───────────────────────────────────────────────────────────────
  function openModal(html, opts) {
    opts = opts || {};
    closeModal();
    var wrap = document.createElement('div');
    wrap.className = 'drv-modal';
    wrap.id = 'drv-modal';
    var panelClass = opts.className ? 'drv-modal__panel ' + opts.className : 'drv-modal__panel';
    wrap.innerHTML =
      '<div class="' + panelClass + '" role="dialog" aria-modal="true">' +
        '<div class="drv-modal__title">' +
          '<span>' + (opts.title || '') + '</span>' +
          '<button class="drv-modal__close" id="drv-modal-close" aria-label="Đóng">&times;</button>' +
        '</div>' +
        '<div id="drv-modal-body">' + html + '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    document.body.style.overflow = 'hidden';

    wrap.addEventListener('click', function (e) {
      if (e.target === wrap) closeModal();
    });
    document.getElementById('drv-modal-close').addEventListener('click', closeModal);
    return document.getElementById('drv-modal-body');
  }

  function closeModal() {
    var m = document.getElementById('drv-modal');
    if (m) m.remove();
    document.body.style.overflow = '';
  }

  // ── Bottom sheet (Design System) ────────────────────────────────────────
  /**
   * Mở bottom sheet trượt lên từ đáy (mobile-first, vùng ngón cái).
   * Dùng cho các form nhập liệu dài trên Driver Portal.
   *
   * @param {string} html  nội dung bên trong sheet
   * @param {object} opts  { title, onClose }
   * @returns {HTMLElement} phần thân sheet (để gắn event)
   */
  function openSheet(html, opts) {
    opts = opts || {};
    closeSheet();

    var wrap = document.createElement('div');
    wrap.className = 'ds-sheet';
    wrap.id = 'drv-sheet';
    wrap.innerHTML =
      '<div class="ds-sheet__panel" role="dialog" aria-modal="true">' +
        '<div class="ds-sheet__title">' +
          '<span>' + (opts.title || '') + '</span>' +
          '<button type="button" class="ds-sheet__close" id="drv-sheet-close" ' +
            'aria-label="Đóng">&times;</button>' +
        '</div>' +
        '<div id="drv-sheet-body">' + html + '</div>' +
      '</div>';

    document.body.appendChild(wrap);

    wrap.addEventListener('click', function (e) {
      if (e.target === wrap) closeSheet();
    });
    var closeBtn = document.getElementById('drv-sheet-close');
    if (closeBtn) closeBtn.addEventListener('click', closeSheet);

    return document.getElementById('drv-sheet-body');
  }

  function closeSheet() {
    var s = document.getElementById('drv-sheet');
    if (s) s.remove();
  }

  // ── Confirm dialog (Nhóm 3: có trước/sau + glass-modal) ─────────────────
  /**
   * Hộp thoại xác nhận thao tác làm đổi vỏ/công nợ.
   * opts: { title, okText, danger, before: '...', after: '...', note: '...' }
   * `message` được giữ nguyên để tương thích các caller cũ.
   */
  function confirmDialog(message, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var showDelta = opts.before !== undefined || opts.after !== undefined;
      var deltaHtml = '';
      if (showDelta) {
        deltaHtml =
          '<div class="drv-confirm__delta">' +
            '<div class="drv-confirm__cell">' +
              '<span class="drv-confirm__label">Trước</span>' +
              '<strong class="ds-num">' + (opts.before !== undefined ? String(opts.before) : '—') + '</strong>' +
            '</div>' +
            '<span class="drv-confirm__arrow" aria-hidden="true">→</span>' +
            '<div class="drv-confirm__cell">' +
              '<span class="drv-confirm__label">Sau</span>' +
              '<strong class="ds-num">' + (opts.after !== undefined ? String(opts.after) : '—') + '</strong>' +
            '</div>' +
          '</div>';
      }

      var body = openModal(
        (message ? '<p class="drv-confirm__msg">' + message + '</p>' : '') +
        deltaHtml +
        (opts.note ? '<p class="drv-confirm__note">' + opts.note + '</p>' : '') +
        '<div class="drv-btn-row">' +
          '<button type="button" class="drv-btn drv-btn--ghost" id="drv-cancel">Huỷ</button>' +
          '<button type="button" class="drv-btn ' + (opts.danger ? 'drv-btn--danger' : 'drv-btn--primary') + '" id="drv-ok">' +
            (opts.okText || 'Xác nhận') +
          '</button>' +
        '</div>',
        { title: opts.title || 'Xác nhận', className: 'glass-modal' }
      );

      function done(val) { closeModal(); resolve(val); }
      document.getElementById('drv-cancel').addEventListener('click', function () { done(false); });
      document.getElementById('drv-ok').addEventListener('click', function () { done(true); });
    });
  }

  // ── Prompt (nhập 1 giá trị) ─────────────────────────────────────────────
  function promptDialog(title, label, defaultValue, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var body = openModal(
        '<div class="drv-field">' +
          '<label class="drv-field__label">' + label + '</label>' +
          '<input class="drv-input" id="drv-prompt-input" type="' + (opts.type || 'text') + '" ' +
            'inputmode="' + (opts.inputmode || 'text') + '" value="' +
            (defaultValue === undefined || defaultValue === null ? '' : defaultValue) + '">' +
        '</div>' +
        '<div class="drv-btn-row">' +
          '<button class="drv-btn drv-btn--ghost" id="drv-cancel">Huỷ</button>' +
          '<button class="drv-btn drv-btn--primary" id="drv-ok">Lưu</button>' +
        '</div>',
        { title: title }
      );

      var input = document.getElementById('drv-prompt-input');
      setTimeout(function () { input.focus(); input.select(); }, 60);

      function done(val) { closeModal(); resolve(val); }
      document.getElementById('drv-cancel').addEventListener('click', function () { done(null); });
      document.getElementById('drv-ok').addEventListener('click', function () {
        done(input.value);
      });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') done(input.value);
      });
    });
  }

  // ── Bottom nav (active state + badge) ───────────────────────────────────
  function setupNav(activeKey) {
    var items = document.querySelectorAll('.drv-nav__item');
    items.forEach(function (el) {
      var key = el.getAttribute('data-nav');
      if (key === activeKey) el.classList.add('is-active');
    });
  }

  /**
   * Bottom menu riêng cho Driver Portal — 4 mục:
   * TRANG CHỦ · BÁN HÀNG · GIAO HÀNG · ĐĂNG XUẤT
   *
   * Dùng CHUNG class `.drv-nav` / `.drv-nav__item` của Driver Portal
   * (public/css/driver.css) — đây là bản Driver của `getBottomNav()` của Admin.
   */
  function getDriverBottomNav(activeKey) {
    var items = [
      { key: 'home', href: '/driver', icon: 'i-home', label: 'TRANG CHỦ' },
      { key: 'sale', href: '/driver/ban-hang', icon: 'i-cart', label: 'BÁN HÀNG' },
      { key: 'delivery', href: '/driver/giao-hang', icon: 'i-truck', label: 'GIAO HÀNG', badge: true }
    ];

    var html = items.map(function (item) {
      var active = item.key === activeKey ? ' is-active' : '';
      var badge = item.badge
        ? '<span class="drv-nav__badge" data-nav-badge style="display:none">0</span>'
        : '';
      return '<a class="drv-nav__item' + active + '" data-nav="' + item.key + '" href="' + item.href + '">' +
        '<span class="drv-nav__icon">' + (window.DrvShell && window.DrvShell.icon ? window.DrvShell.icon(item.icon) : '') + '</span>' +
        '<span>' + item.label + '</span>' + badge +
      '</a>';
    }).join('');

    // Nút đăng xuất
    html += '<a class="drv-nav__item" data-nav="logout" href="/auth/driver/logout" ' +
      'onclick="event.preventDefault(); window.Drv.logout();">' +
      '<span class="drv-nav__icon"><svg class="ico" aria-hidden="true"><use href="#i-logout"></use></svg></span><span>ĐĂNG XUẤT</span></a>';

    return '<nav class="drv-nav">' + html + '</nav>';
  }

  /** Đăng xuất tài xế */
  async function logout() {
    try { await fetch('/auth/driver/logout', { method: 'POST', credentials: 'include' }); } catch (_) {}
    setToken(null);
    window.DRV_USER = null;
    redirectToLogin();
  }

  // ── A4: Phiên bị thu hồi từ xa ──────────────────────────────────────────
  // Admin huỷ phiên / khoá tài khoản / đổi mật khẩu → server ngắt socket →
  // client phải đưa tài xế về trang đăng nhập ngay, không để màn hình treo.
  window.addEventListener('realtime:session-revoked', function () {
    console.warn('[DRIVER] Session revoked by server');
    setToken(null);
    redirectToLogin();
  });

  window.addEventListener('realtime:unauthorized', function () {
    console.warn('[DRIVER] Socket unauthorized');
    setToken(null);
    redirectToLogin();
  });

  function setNavBadge(count) {
    var el = document.querySelector('[data-nav-badge]');
    if (!el) return;
    if (count > 0) {
      el.textContent = count > 99 ? '99+' : String(count);
      el.style.display = 'flex';
    } else {
      el.style.display = 'none';
    }
  }

  // ── Header user ─────────────────────────────────────────────────────────
  async function setupHeader() {
    var el = document.getElementById('drv-user');
    if (!el) return;
    try {
      var me = await API.me();
      el.textContent = me.fullName || me.username;
      var logoutBtn = document.getElementById('drv-logout');
      if (logoutBtn) {
        logoutBtn.addEventListener('click', async function () {
          try { await fetch('/auth/driver/logout', { method: 'POST', credentials: 'include' }); } catch (_) {}
          setToken(null);
          redirectToLogin();
        });
      }
      window.DRV_USER = me;
      return me;
    } catch (_) {
      return null;
    }
  }

  // ── Require auth (page guard) ───────────────────────────────────────────
  async function requireDriverAuth() {
    try {
      var me = await API.me();
      window.DRV_USER = me;
      return me;
    } catch (err) {
      // KHÔNG redirect khi lỗi tạm thời (429 rate-limit, 5xx, mạng lỗi).
      // Redirect trong các trường hợp này gây vòng lặp reload liên tục.
      var transient = err && (err.rateLimited || err.status === 429 || err.status >= 500 || !err.status);
      if (transient) {
        console.warn('[DRIVER] requireAuth transient error (không redirect):', err && err.message);
        return null;
      }
      redirectToLogin();
      return null;
    }
  }

  // ── Modal tài khoản (header nút ) ─────────────────────────────────────
  /**
   * Mở modal thông tin tài xế.
   * Tách riêng khỏi inline `onclick` vì HTML chứa dấu nháy kép sẽ phá vỡ
   * attribute onclick (khiến phần code bị lộ ra ngoài dưới dạng text).
   */
  function openAccountModal() {
    var me = window.DRV_USER || {};
    var name = me.fullName || me.username || '—';
    var body = openModal(
      '<div class="drv-cart__row">' +
        '<span class="drv-cart__label">Tài khoản</span>' +
        '<strong>' + escapeHtml(name) + '</strong>' +
      '</div>' +
      (me.username
        ? '<div class="drv-cart__row">' +
            '<span class="drv-cart__label">Đăng nhập</span>' +
            '<strong>' + escapeHtml(me.username) + '</strong>' +
          '</div>'
        : '') +
      // ── Thông báo đơn giao mới (Web Push) ──────────────────────────────
      '<div class="drv-push-row">' +
        '<div class="drv-push-row__info">' +
          '<div class="drv-push-row__label"><svg class="ico" aria-hidden="true"><use href="#i-bell"></use></svg> Thông báo đơn giao mới</div>' +
          '<div class="drv-push-row__hint" id="drv-push-hint">Đang kiểm tra…</div>' +
        '</div>' +
        '<button class="drv-btn drv-btn--primary" id="drv-push-toggle" type="button" aria-pressed="false" disabled>' +
          'Đang kiểm tra…' +
        '</button>' +
      '</div>' +
      '<div class="drv-btn-row drv-mt-12">' +
        '<button class="drv-btn drv-btn--ghost" onclick="window.Drv.closeModal()">Đóng</button>' +
        '<button class="drv-btn drv-btn--danger" onclick="window.Drv.logout()">Thoát</button>' +
      '</div>',
      { title: 'Tài khoản' }
    );

    setupPushToggle(body);
  }

  /**
   * Cài đặt nút bật/tắt thông báo đẩy trong modal tài khoản.
   * @param {HTMLElement} body
   */
  function setupPushToggle(body) {
    if (!body) return;
    var hint = body.querySelector('#drv-push-hint');
    var btn = body.querySelector('#drv-push-toggle');
    if (!btn || !hint) return;

    function setHint(text) {
      hint.textContent = text;
    }

    var state = { permission: 'default', enabled: false };
    var pushPromise = null;

    // push.js được nạp async (loadNotifyModules). Nếu modal mở trước khi
    // script xong, chờ tối đa 5 giây thay vì kết luận "không hỗ trợ" vĩnh viễn.
    function waitForPush() {
      if (window.DrvPush) return Promise.resolve(window.DrvPush);
      if (!pushPromise) {
        pushPromise = new Promise(function (resolve) {
          var tries = 0;
          (function poll() {
            if (window.DrvPush) return resolve(window.DrvPush);
            if (++tries > 50) { pushPromise = null; return resolve(null); }
            setTimeout(poll, 100);
          })();
        });
      }
      return pushPromise;
    }

    async function render() {
      btn.disabled = true;
      btn.setAttribute('aria-pressed', 'false');
      var push = await waitForPush();
      if (!push || !push.isSupported()) {
        btn.disabled = true;
        btn.textContent = 'Không hỗ trợ';
        setHint('Trình duyệt này không hỗ trợ thông báo đẩy');
        return;
      }
      if (!window.isSecureContext) {
        btn.disabled = true;
        btn.textContent = 'Cần HTTPS';
        setHint('Cần kết nối HTTPS để bật thông báo đẩy');
        return;
      }
      try {
        state = await push.status();
      } catch (err) {
        btn.textContent = 'Bật';
        btn.disabled = false;
        setHint('Không kiểm tra được trạng thái — bấm để thử bật thông báo');
        return;
      }
      if (state.permission === 'denied') {
        btn.disabled = true;
        btn.textContent = 'Đã chặn';
        setHint('Bạn đã chặn thông báo trong cài đặt trình duyệt');
        return;
      }
      if (state.featureEnabled === false) {
        btn.disabled = true;
        btn.textContent = 'Đang tắt';
        setHint('Quản trị viên đã tắt thông báo đẩy');
        return;
      }
      if (state.enabled) {
        btn.disabled = false;
        btn.textContent = 'Tắt';
        btn.setAttribute('aria-pressed', 'true');
        setHint('Đang bật trên thiết bị này — bạn sẽ nhận thông báo khi có đơn giao mới');
        return;
      }
      if (state.permission === 'granted') {
        btn.disabled = false;
        btn.textContent = 'Bật lại';
        setHint(state.optedOut
          ? 'Thông báo đang tắt trên thiết bị này'
          : 'Thiết bị chưa đồng bộ — bấm để nhận thông báo khi có đơn giao mới');
        return;
      }
      btn.disabled = false;
      btn.textContent = 'Bật';
      setHint('Nhận thông báo khi có đơn giao mới (kể cả khi khoá màn hình)');
    }

    render();

    btn.addEventListener('click', async function () {
      btn.disabled = true;
      try {
        var pushApi = await waitForPush();
        if (!pushApi) { toast('Không bật được thông báo', 'warning'); await render(); return; }
        if (state.enabled) {
          var off = await pushApi.disable();
          if (off.ok) toast('Đã tắt thông báo đẩy', 'success');
          else toast(off.reason || 'Không tắt được thông báo', 'warning');
        } else {
          var on = await pushApi.enable();
          if (on.ok) toast('Đã bật thông báo đơn giao mới', 'success');
          else toast(on.reason || 'Không bật được thông báo', 'warning');
        }
      } catch (err) {
        toast('Lỗi: ' + (err.message || 'không rõ'), 'error');
      }
      await render();
    });
  }

  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;');
  }

  // ── Export ──────────────────────────────────────────────────────────────
  window.Drv = {
    api: API,
    money: money,
    moneyShort: moneyShort,
    num: num,
    formatAmount: formatAmount,
    parseAmount: parseAmount,
    dateLabel: dateLabel,
    timeNow: timeNow,
    mapDirectionsLink: mapDirectionsLink,
    openDirections: openDirections,
    telLink: telLink,
    toast: toast,
    openModal: openModal,
    closeModal: closeModal,
    openSheet: openSheet,
    closeSheet: closeSheet,
    openAccountModal: openAccountModal,
    confirm: confirmDialog,
    prompt: promptDialog,
    setupNav: setupNav,
    getDriverBottomNav: getDriverBottomNav,
    logout: logout,
    setNavBadge: setNavBadge,
    setupHeader: setupHeader,
    setupSyncIndicator: renderSyncIndicator,
    onSyncState: onSyncState,
    getSyncStatus: getSyncStatus,
    retrySyncNow: retrySyncNow,
    requireAuth: requireDriverAuth,
    getToken: getToken,
    setToken: setToken,
    checkMissedOrders: checkMissedOrders,
  };

  window.DrvCheckMissedOrders = checkMissedOrders;

  // Bản global — tương đương `getBottomNav()` của Admin, dùng trong template.
  window.getDriverBottomNav = getDriverBottomNav;

  // A4: nạp realtime (socket) cho mọi trang Driver Portal.
  // Chạy sau khi DOM sẵn sàng để không chặn render.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadRealtime);
    document.addEventListener('DOMContentLoaded', loadNotifyModules);
  } else {
    loadRealtime();
    loadNotifyModules();
  }
})();
