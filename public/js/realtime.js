/**
 * BeerPOS Real-time Client Manager
 * ─────────────────────────────────────────────────────────────────────────────
 * - Connects to Socket.IO server on app start (singleton — one connection only)
 * - Uses socketSingleton.js internally for the actual connection
 * - Listens for all data-change events and triggers refetch
 * - BroadcastChannel for multi-tab sync (tabs update together)
 * - Offline queue: queues events when disconnected, replays on reconnect
 * - Debounce: prevents rapid-fire refetch on burst events (100ms window)
 * - Anti-duplicate emit: same action within 1s only emits once
 * - Debug logging with `[WS][Client]` prefix
 * - Exposes global `window.Realtime` API for manual use
 *
 * Usage:
 *   Realtime.forceRefetch(['orders', 'inventory']);
 *   Realtime.getStatus();
 *   Realtime.setDebug(true);
 * ─────────────────────────────────────────────────────────────────────────────
 */

(function () {
  'use strict';

  // ── DOUBLE INIT GUARD ────────────────────────────────────────────────────────
  // CRITICAL: This is the FIRST line of code executed.
  // Prevents realtime.js from loading or initializing more than once.

  if (typeof window !== 'undefined' && (window.__BEERPOS_REALTIME__ || window.__beerRealtimeRunning)) {
    // silenced
    return;
  }

  if (typeof window !== 'undefined') {
    window.__BEERPOS_REALTIME__ = true;
    window.__beerRealtimeRunning = true;
  }

  // ── Constants ────────────────────────────────────────────────────────────────

  const BCAST_CHANNEL = 'beerpos-realtime';
  const BCAST_EVENT   = 'beerpos-sync';

  // Debounce delay for refetch (ms) — prevents rapid-fire on burst events
  const REFETCH_DEBOUNCE = 100;

  // Anti-duplicate emit interval (ms) — same action within this window = ignored
  const EMIT_DEBOUNCE = 1000;

  // ── State ────────────────────────────────────────────────────────────────────

  let _socket          = null;
  let _connected       = false;
  let _debug           = false;
  let _refetchTimer    = null;
  let _pendingRefetch  = new Set();
  let _bc              = null;
  let _bcastSupported  = false;
  let _initCalled      = false; // connect() chỉ chạy 1 lần
  let _connectStarted  = false; // ngăn race condition trong connect()
  let _pendingEvents   = []; // queued while disconnected
  let _online             = navigator.onLine;
  let _transportMode      = null; // 'websocket' | 'polling' | null
  let _authFailed         = false; // A4: handshake bị từ chối → không reconnect lại

  // Anti-duplicate emit map: key → timestamp of last emit
  let _lastEmit = {};

  // ── WS URL Config (single source of truth) ──────────────────────────────────
  // IMPORTANT: This is the ONLY place the WS server URL is defined.
  // DO NOT hardcode the URL anywhere else in the codebase.

  const WS_URL = (function () {
    var host = (window.location && window.location.hostname) || '';
    if (host === 'admin.biatuoitayninh.com' || host === 'admin.biatuoitayninh.store') {
      return 'https://' + host;
    }
    if (host === 'biatuoitayninh.com' || host === 'biatuoitayninh.store') {
      return 'https://' + host;
    }
    // Development / localhost — connect to same origin
    return window.location.origin;
  })();

  // ── Debug ───────────────────────────────────────────────────────────────────

  function log(tag, msg, data) {
    if (!_debug && tag !== 'INFO' && tag !== 'CONNECT' && tag !== 'DISCONNECT' &&
        tag !== 'ERROR' && tag !== 'REFETCH') return;
    var prefix = '[WS][Client]';
    if (data !== undefined) {
      // silenced
    } else {
      // silenced
    }
  }

  // ── BroadcastChannel (multi-tab) ────────────────────────────────────────────

  function initBroadcast() {
    try {
      if (!('BroadcastChannel' in window)) return;
      _bc = new BroadcastChannel(BCAST_CHANNEL);
      _bcastSupported = true;

      _bc.onmessage = function (evt) {
        var msg = evt.data;
        if (!msg || typeof msg !== 'object') return;

        log('BROADCAST', 'Received cross-tab message', msg);

        if (msg.type === 'sync') {
          triggerRefetch(['all']);
        } else if (msg.type === 'force-refetch') {
          triggerRefetch(msg.entities || ['all']);
        } else if (msg.type === 'ping') {
          triggerRefetch(['all']);
        }
      };

      log('INFO', 'BroadcastChannel initialized');
    } catch (e) {
      log('WARN', 'BroadcastChannel not available', e.message);
      _bcastSupported = false;
    }
  }

  /**
   * Broadcast a sync message to other tabs
   * @param {string} type - 'sync' | 'force-refetch'
   * @param {object} data
   */
  function bcastSend(type, data) {
    if (!_bcastSupported || !_bc) return;
    try {
      _bc.postMessage(Object.assign({ type: type }, data));
    } catch (e) {
      // Silently ignore — BroadcastChannel can throw on closed channel
    }
  }

  // ── Socket.IO Connection ─────────────────────────────────────────────────────

  /**
   * Connect to Socket.IO server.
   * Safe to call multiple times — only connects once.
   */
  function connect() {
    // A4: handshake đã bị từ chối → không thử lại (token cần đăng nhập lại).
    if (_authFailed) {
      log('WARN', 'connect() skipped — previous auth failure');
      return;
    }
    // NGĂN DOUBLE CALL — nếu connect() được gọi lần 2 (do script load 2 lần
    // hoặc autoInit chạy 2 lần), bỏ qua ngay.
    if (_initCalled) {
      log('INFO', 'connect() already called, skipping');
      return;
    }
    // NGĂN RACE CONDITION — nếu connect() đang chạy (chờ io load), bỏ qua
    if (_connectStarted) {
      log('INFO', 'connect() already in progress, skipping');
      return;
    }
    _connectStarted = true;

    // Detect mode
    // A4: 'driver' phải là mode riêng — server dùng role trong DB để gán room,
    // nhưng mode gửi lên giúp server biết client này KHÔNG có phiên (public).
    var appMode = window.APP_MODE || 'admin';
    var mode = (appMode === 'public') ? 'public' : (appMode === 'driver' ? 'driver' : 'admin');

    // Socket.IO client from the socket.io-client package (served at /socket.io/socket.io.js)
    var io = window.io;

    if (typeof io !== 'function') {
      log('WARN', 'socket.io-client not loaded yet, retrying in 500ms...');
      _connectStarted = false; // cho phép thử lại
      setTimeout(connect, 500);
      return;
    }

    // Mark as initialized ONLY after io is confirmed available
    _initCalled = true;

    log('INFO', '=== connect() STARTING === mode=' + mode + ', url=' + WS_URL);

    // ── CLEAN OLD CONNECTIONS FIRST ──────────────────────────────────────────
    // If any existing socket from hot-reload or previous page, disconnect it.
    // The global guard above prevents double-init, but this catches edge cases.

    if (typeof window.__BEERPOS_SOCKET_INST__ !== 'undefined') {
      try {
        log('INFO', 'Disconnecting existing socket instance');
        window.__BEERPOS_SOCKET_INST__.disconnect();
      } catch (e) { /* ignore */ }
    }

    // ── SOCKET CONFIG ───────────────────────────────────────────────────────
    // NOTE: polling first, websocket second.
    // This order is important when running behind nginx — polling works reliably
    // and the server can upgrade to websocket via the same connection (CORS workaround).

    _socket = io(WS_URL, {
      // Prefer WebSocket first, fall back to HTTP polling if proxy blocks upgrade.
      // Nginx now has Upgrade headers on /socket.io/ so WebSocket should work.
      transports: ['websocket', 'polling'],
      auth: { token: getAuthToken() },
      query: { mode: mode },
      // Reconnection — unlimited attempts
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
      reconnectionAttempts: Infinity,
      // Connection timeout
      timeout: 20000,
      // Allow upgrades
      upgrade: true,
    });

    log('INFO', 'Socket instance created, id=' + _socket.id);

    // Expose socket instance for cleanup on hot-reload
    window.__BEERPOS_SOCKET_INST__ = _socket;

    // ── Connection lifecycle ────────────────────────────────────────────────

    _socket.on('connect', function () {
      _connected = true;

      // Replay pending events
      if (_pendingEvents.length > 0) {
        _pendingEvents.forEach(function (ev) {
          _socket.emit(ev.name, ev.data);
        });
        _pendingEvents = [];
      }

      // Broadcast to other tabs
      bcastSend('force-refetch', { entities: ['all'] });
    });

    _socket.on('disconnect', function (reason) {
      _connected = false;
    });

    _socket.on('connect_error', function (err) {
      // A4: server từ chối handshake khi không có session hợp lệ.
      // Dừng reconnect liên tục để tránh spam & tải server.
      if (err && err.data && err.data.code === 'UNAUTHORIZED') {
        _connected = false;
        _authFailed = true;
        _socket.io.opts.reconnection = false;
        log('ERROR', 'Socket unauthorized — stopping reconnect');
        if (typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('realtime:unauthorized'));
        }
      }
    });

    // A4: server ngắt phiên (đăng xuất / đổi mật khẩu) → báo cho app biết.
    _socket.on('session:revoked', function (data) {
      _connected = false;
      log('ERROR', 'Session revoked by server', data);
      if (typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('realtime:session-revoked', { detail: data || {} }));
      }
    });

    _socket.on('upgrade', function (nextTransport) {
      _transportMode = nextTransport;
      log('UPGRADE', 'Transport upgraded to: ' + nextTransport);
    });

    _socket.on('upgradeError', function (err) {
      log('UPGRADE', 'Transport upgrade failed, falling back to polling. Error: ' + (err ? err.message : err));
      // Switch to polling-only if WebSocket upgrade fails
      if (_socket && !_transportMode) {
        log('INFO', 'Switching to polling transport...');
        _socket.io.opts.transports = ['polling'];
        _transportMode = 'polling-fallback';
      }
    });

    _socket.on('reconnect_attempt', function (attempt) {
      log('RECONNECT', 'Reconnecting... attempt #' + attempt);
    });

    _socket.on('reconnect_failed', function () {
      log('ERROR', 'Reconnect failed after unlimited attempts — socket will keep retrying with backoff');
    });

    _socket.on('reconnect', function () {
      log('INFO', 'Reconnected!');
      bcastSend('force-refetch', { entities: ['all'] });
      // Tab hiện tại cũng phải tải lại danh sách sau khi mất kết nối.
      triggerRefetch(['orders', 'deliveries', 'sales']);
    });

    _socket.on('error', function (err) {
      log('ERROR', 'Socket error', err);
    });

    // ── Server → Client events ───────────────────────────────────────────────

    // Connected confirmation
    _socket.on('connected', function (data) {
      log('CONNECT', 'Server confirmed connection', data);
    });

    // ── DATA CHANGE EVENTS ──────────────────────────────────────────────────
    // Each event triggers a targeted refetch via window.loadData / dispatchEvent
    // Anti-duplicate: same event+key within EMIT_DEBOUNCE ms is debounced

    /**
     * Lấy id đơn từ payload của event order:*.
     * Server gửi `{ sale: {...} }` (xem socketServer.emitOrderUpdated) →
     * `data.id` KHÔNG tồn tại. Nếu dùng `data.id` → key luôn rỗng → mọi
     * event gộp chung 1 debounce key → các đơn sửa liên tiếp bị nuốt mất.
     */
    function orderEventKey(data) {
      var sale = data && (data.sale || data.order);
      var id = (sale && (sale.id || sale.order_id)) || (data && data.id) || '';
      return String(id);
    }

    _socket.on('order:created', function (data) {
      var key = 'order:created:' + orderEventKey(data);
      if (_shouldDebounce(key)) return;
      log('EVENT', 'order:created received', data);
      triggerRefetch(['orders', 'reports', 'dashboard', 'deliveries', 'sales']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('order:updated', function (data) {
      var key = 'order:updated:' + orderEventKey(data);
      if (_shouldDebounce(key)) return;
      log('EVENT', 'order:updated received', data);
      // 'deliveries' → trang Giao hàng của tài xế refresh (số lượng cần giao
      // thay đổi khi Admin sửa đơn).
      triggerRefetch(['orders', 'reports', 'dashboard', 'deliveries', 'sales']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('order:deleted', function (data) {
      var key = 'order:deleted:' + orderEventKey(data);
      if (_shouldDebounce(key)) return;
      log('EVENT', 'order:deleted received', data);
      triggerRefetch(['orders', 'reports', 'dashboard']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('inventory:updated', function (data) {
      var prodId = (data && data.productId) ? data.productId
        : (data && data.product && data.product.id) ? data.product.id
        : '';
      var key = 'inventory:updated:' + prodId;
      if (_shouldDebounce(key)) return;
      log('EVENT', 'inventory:updated received', data);
      triggerRefetch(['inventory', 'products', 'stock', 'reports']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('keg:updated', function (data) {
      var key = 'keg:updated:' + (data && data.id ? data.id : '');
      if (_shouldDebounce(key)) return;
      log('EVENT', 'keg:updated received', data);
      triggerRefetch(['kegs', 'inventory', 'products']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('customer:updated', function (data) {
      var key = 'customer:updated:' + (data && data.id ? data.id : '');
      if (_shouldDebounce(key)) return;
      log('EVENT', 'customer:updated received', data);
      triggerRefetch(['customers', 'orders']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('expense:created', function (data) {
      var key = 'expense:created:' + (data && data.id ? data.id : '');
      if (_shouldDebounce(key)) return;
      log('EVENT', 'expense:created received', data);
      triggerRefetch(['expenses', 'reports', 'dashboard']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('expense:updated', function (data) {
      var key = 'expense:updated:' + (data && data.id ? data.id : '');
      if (_shouldDebounce(key)) return;
      log('EVENT', 'expense:updated received', data);
      triggerRefetch(['expenses', 'reports', 'dashboard']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('expense:deleted', function (data) {
      var key = 'expense:deleted:' + (data && data.id ? data.id : '');
      if (_shouldDebounce(key)) return;
      log('EVENT', 'expense:deleted received', data);
      triggerRefetch(['expenses', 'reports', 'dashboard']);
      bcastSend('sync', { source: 'socket' });
    });

    _socket.on('report:updated', function (data) {
      var key = 'report:updated';
      if (_shouldDebounce(key)) return;
      log('EVENT', 'report:updated received', data);
      triggerRefetch(['reports', 'dashboard']);
      bcastSend('sync', { source: 'socket' });
    });

    // Force immediate refetch (from another client requesting it)
    _socket.on('refetch:now', function (data) {
      log('EVENT', 'refetch:now received', data);
      triggerRefetch(data.entities || ['all']);
      bcastSend('sync', { source: 'socket' });
    });

    // ── ĐƠN GIAO MỚI (Admin gán cho tài xế) ─────────────────────────────────
    // Event này CHỈ tới đúng 1 tài xế được gán (room `driver:<username>`).
    // Payload KHÔNG chứa dữ liệu tài chính.
    _socket.on('order:assigned', function (data) {
      log('EVENT', 'order:assigned received', data);
      var key = 'order:assigned:' + ((data && data.saleId) || '');
      if (_shouldDebounce(key)) return;

      // 1. Báo cho UI Driver Portal (toast + âm báo + rung)
      window.dispatchEvent(new CustomEvent('driver:order-assigned', {
        detail: data || {}
      }));

      // 2. Refresh danh sách đơn giao
      triggerRefetch(['orders', 'deliveries', 'sales']);
      bcastSend('sync', { source: 'socket' });
    });

    // ── Ping ───────────────────────────────────────────────────────────────
    _socket.on('ping', function (data) {
      log('PING', 'Server ping received', data);
    });
  }

  // ── Anti-duplicate debounce helper ─────────────────────────────────────────

  /**
   * Returns true if this event+key was received within EMIT_DEBOUNCE ms.
   * Used to prevent rapid-fire refetch from burst events on multiple tabs.
   * @param {string} key
   * @returns {boolean}
   */
  function _shouldDebounce(key) {
    var now = Date.now();
    if (_lastEmit[key] && (now - _lastEmit[key]) < EMIT_DEBOUNCE) {
      log('DEBOUNCE', 'Suppressing duplicate event: ' + key);
      return true;
    }
    _lastEmit[key] = now;
    return false;
  }

  // ── Refetch logic ───────────────────────────────────────────────────────────

  /**
   * Trigger refetch for specified entities.
   * Uses debounce to batch multiple rapid-fire events.
   * Always refetches from API (never trusts event payload).
   *
   * @param {string[]} entities - e.g. ['orders', 'inventory', 'reports']
   */
  function triggerRefetch(entities) {
    // Always include 'all' if present
    if (entities.includes('all')) {
      entities = ['orders', 'inventory', 'reports', 'dashboard', 'products', 'customers', 'expenses', 'kegs'];
    }

    entities.forEach(function (e) { _pendingRefetch.add(e); });

    clearTimeout(_refetchTimer);
    _refetchTimer = setTimeout(function () {
      var toRefetch = Array.from(_pendingRefetch);
      _pendingRefetch.clear();

      log('REFETCH', 'Triggering refetch for: ' + toRefetch.join(', '));

      // Strategy 1: Use page's window.loadData if available
      if (typeof window.loadData === 'function') {
        log('REFETCH', 'Calling window.loadData()');
        window.loadData().catch(function (err) {
          log('ERROR', 'loadData() failed', err);
        });
      }

      // Strategy 2: Dispatch custom event for page-specific handlers
      var detail = { entities: toRefetch, ts: Date.now() };
      var evt = new CustomEvent('realtime:refetch', { detail: detail });
      window.dispatchEvent(evt);
      log('REFETCH', 'Dispatched realtime:refetch event');

      // Strategy 3: BroadcastChannel — notifies other tabs to also refetch
      bcastSend('force-refetch', { entities: toRefetch });

      // Strategy 4: Notify Service Worker to clear relevant caches
      notifyServiceWorker(toRefetch);

    }, REFETCH_DEBOUNCE);
  }

  // ── Service Worker notification ───────────────────────────────────────────

  function notifyServiceWorker(entities) {
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;

    var paths = [];
    entities.forEach(function (entity) {
      var map = {
        orders:     ['/api/sales', '/dashboard/data'],
        inventory:  ['/api/stock', '/api/products'],
        products:   ['/api/products', '/api/stock'],
        customers:  ['/api/customers'],
        expenses:   ['/api/expenses'],
        reports:    ['/report/data'],
        dashboard:  ['/dashboard/data'],
        kegs:       ['/api/kegs', '/api/stock'],
      };
      var p = map[entity];
      if (p) paths.push.apply(paths, p);
    });

    if (paths.length === 0) return;

    navigator.serviceWorker.controller.postMessage({
      type: 'REALTIME_INVALIDATE',
      paths: paths,
      ts: Date.now(),
    });
  }

  // ── Auth token helper ───────────────────────────────────────────────────────

  /**
   * Lấy session token để gửi kèm handshake Socket.IO.
   *
   * A4 — SỬA LỖI: trước đây đọc key `auth_token` nhưng ứng dụng thật dùng
   * `beer_session_token` (admin) và `driver_session_token` (tài xế) → token
   * luôn null → server từ chối handshake sau khi bật auth.
   *
   * Thứ tự: driver → admin → cookie (fallback cuối).
   */
  function getAuthToken() {
    var keys = ['driver_session_token', 'beer_session_token'];
    for (var i = 0; i < keys.length; i++) {
      try {
        var v = localStorage.getItem(keys[i]);
        if (v) return v;
      } catch (e) { /* ignore */ }
    }
    // Fallback: cookie (httpOnly vẫn được browser gửi kèm handshake nếu
    // dùng `withCredentials`, nhưng đây chỉ là đường dự phòng).
    if (document.cookie) {
      var match = document.cookie.match(/(?:driver_)?session_token=([^;]+)/);
      if (match) return decodeURIComponent(match[1]);
    }
    return null;
  }

  // ── Public API ───────────────────────────────────────────────────────────────

  /**
   * Force immediate refetch for specific entities.
   * Call this after local mutations to sync all clients.
   * @param {string[]} entities
   */
  function forceRefetch(entities) {
    triggerRefetch(entities);
  }

  /**
   * Emit a custom event to server (for multi-tab leader election, etc.)
   * Includes anti-duplicate debounce — same (event + key) within 1s is skipped.
   * @param {string} event
   * @param {object} data
   * @param {string} key - Optional dedup key
   */
  function emit(event, data, key) {
    if (!_socket || !_connected) {
      _pendingEvents.push({ name: event, data: data });
      log('WARN', 'Socket not connected — queued event: ' + event);
      return false;
    }
    if (key && _lastEmit[key] && (Date.now() - _lastEmit[key]) < EMIT_DEBOUNCE) {
      log('DEBOUNCE', 'Skipping duplicate emit: ' + event + ' (key=' + key + ')');
      return false;
    }
    if (key) _lastEmit[key] = Date.now();
    _socket.emit(event, data);
    return true;
  }

  /**
   * Get current connection status.
   * @returns {{ connected: boolean, id: string|null, debug: boolean }}
   */
  function getStatus() {
    return {
      connected: _connected,
      id: _socket ? _socket.id : null,
      debug: _debug,
      broadcastSupported: _bcastSupported,
      pendingEvents: _pendingEvents.length,
      wsUrl: WS_URL,
    };
  }

  /**
   * Enable/disable debug logging.
   * @param {boolean} enabled
   */
  function setDebug(enabled) {
    _debug = !!enabled;
    log('INFO', 'Debug ' + (_debug ? 'enabled' : 'disabled'));
  }

  /**
   * Manually disconnect socket (rarely needed).
   */
  function disconnect() {
    if (_socket) {
      _socket.disconnect();
      _connected = false;
    }
  }

  /**
   * Reconnect socket after manual disconnect.
   */
  function reconnect() {
    if (_socket) {
      _socket.connect();
    }
  }

  /**
   * Broadcast to other tabs directly (bypass socket).
   * @param {string} type
   * @param {object} data
   */
  function broadcast(type, data) {
    bcastSend(type, data);
  }

// ── Expose global API ───────────────────────────────────────────────────────

window.Realtime = {
    connect:       connect,
    forceRefetch:  forceRefetch,
    emit:           emit,
    getStatus:      getStatus,
    setDebug:       setDebug,
    disconnect:     disconnect,
    reconnect:      reconnect,
    broadcast:      broadcast,
    // Expose constants for advanced usage
    EVENTS: {
      ORDER_CREATED:     'order:created',
      ORDER_UPDATED:     'order:updated',
      ORDER_DELETED:     'order:deleted',
      INVENTORY_UPDATED: 'inventory:updated',
      KEG_UPDATED:       'keg:updated',
      CUSTOMER_UPDATED:  'customer:updated',
      EXPENSE_CREATED:   'expense:created',
      EXPENSE_UPDATED:   'expense:updated',
      EXPENSE_DELETED:   'expense:deleted',
      REPORT_UPDATED:    'report:updated',
      REFETCH_NOW:       'refetch:now',
    },
    // Expose WS_URL for external use
    WS_URL: WS_URL,
  };

  // ── Auto-initialize ────────────────────────────────────────────────────────

  /**
   * Wait for DOM + socket.io client to be ready, then connect.
   */
  function autoInit() {
    // ── OFFLINE / ONLINE HANDLERS ─────────────────────────────────────────
    // Detect when the device goes offline/online so we can log and react.

    window.addEventListener('offline', function () {
      _online = false;
      // silenced
      log('OFFLINE', 'Network offline');
    });

    window.addEventListener('online', function () {
      _online = true;
      // silenced
      log('ONLINE', 'Network back online');
      if (_socket && !_connected) {
        _socket.connect();
      }
    });

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', doInit);
    } else {
      doInit();
    }
  }

  function checkSalesEmpty() {
    var container = document.getElementById('salesHistoryList');
    if (!container) return;
    var nav = container.querySelector('nav[role="navigation"]');
    var totalRow = container.querySelector('.history-total-row');
    var hasCards = container.querySelector('[data-sale-id]');
    if (!hasCards && !nav && !totalRow) {
      container.innerHTML = '<p class="text-muted text-center py-4">Chưa có hóa đơn nào</p>';
    }
  }

  function doInit() {
    // Wait for socket.io-client to be available
    if (typeof window.io === 'undefined') {
      // Load socket.io-client from the Socket.IO server endpoint
      var script = document.createElement('script');
      script.src = (window.BASE_PATH || '/') + 'socket.io/socket.io.js';
      script.onload = function () {
        log('INFO', 'Socket.IO client loaded from /socket.io/');
        connect();
      };
      script.onerror = function () {
        log('ERROR', 'Failed to load socket.io-client from /socket.io/');
      };
      document.head.appendChild(script);
    } else {
      connect();
    }

    // Also initialize BroadcastChannel immediately (no async needed)
    initBroadcast();

    // Listen for page-specific realtime:refetch events
    window.addEventListener('realtime:refetch', function (evt) {
      log('EVENT', 'realtime:refetch event caught', evt.detail);
    });

    log('INFO', 'BeerPOS Real-time client initialized (WS_URL=' + WS_URL + ')');
  }

  autoInit();

})();

// ── Global helpers (outside IIFE so they're accessible to other scripts) ──────
