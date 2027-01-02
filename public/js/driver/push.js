/**
 * Driver Push Notification — đăng ký Web Push cho tài xế
 * ─────────────────────────────────────────────────────────────────────────────
 * Luồng:
 *  1. Dùng chung Service Worker /sw.v2.js (đã điều khiển scope '/' cho toàn app).
 *  2. Xin quyền thông báo (Notification.requestPermission).
 *  3. Subscribe với VAPID public key lấy từ /api/push/vapid-key.
 *  4. Gửi subscription lên server (POST /api/push/subscribe).
 *  5. Kiểm tra trạng thái THẬT trên server (/api/push/status) trước khi báo "Đang bật".
 *
 * Yêu cầu bắt buộc của Web Push: chỉ hoạt động trên HTTPS (hoặc localhost).
 * → Trên production (giaohang.biatuoitayninh.com) đã có HTTPS nên OK.
 *
 * Mọi lỗi đều được nuốt (log console) — KHÔNG được làm hỏng trang.
 */

(function () {
  'use strict';

  var SW_URL = '/sw.v2.js?v=' + encodeURIComponent(window.SW_VERSION || window.APP_VERSION || '38');
  var VAPID_URL = '/api/push/vapid-key';
  var STATUS_URL = '/api/push/status';
  var SUBSCRIBE_URL = '/api/push/subscribe';
  var UNSUBSCRIBE_URL = '/api/push/unsubscribe';
  var STORAGE_KEY = 'drv_push_subscription';
  var VAPID_KEY_STORAGE = 'drv_push_vapid_key';
  // Người dùng đã chủ động Tắt trên thiết bị này → autoEnableIfGranted
  // KHÔNG được tự bật lại ở lần mở app sau.
  var OPT_OUT_KEY = 'drv_push_opted_out';

  var registration = null;

  function log(msg, err) {
    console.log('[DRIVER PUSH] ' + msg, err || '');
  }

  /** Browser có hỗ trợ Web Push không? */
  function isSupported() {
    return (
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    );
  }

  /** Permission hiện tại: 'granted' | 'denied' | 'default' */
  function permission() {
    if (!('Notification' in window)) return 'unsupported';
    return Notification.permission;
  }

  /** Đảm bảo Service Worker /sw.v2.js đã đăng ký (không đăng ký SW thứ 2). */
  function ensureServiceWorker() {
    if (registration) return Promise.resolve(registration);
    if (!('serviceWorker' in navigator)) return Promise.reject(new Error('Trình duyệt không hỗ trợ Service Worker'));

    return navigator.serviceWorker
      .register(SW_URL)
      .then(function (reg) {
        registration = reg;
        log('Service Worker registered');
        return reg;
      });
  }

  function authHeaders(extra) {
    var headers = Object.assign({}, extra || {});
    try {
      var token = localStorage.getItem('driver_session_token');
      if (token) headers['Authorization'] = 'Bearer ' + token;
    } catch (_) {}
    return headers;
  }

  /** Lấy VAPID public key từ server (dùng Bearer token của driver). */
  function fetchVapidKey() {
    return fetch(VAPID_URL, {
      headers: authHeaders(),
      credentials: 'include',
    })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.publicKey) throw new Error('Thiếu VAPID public key');
        return data.publicKey;
      });
  }

  /** Gửi subscription lên server. */
  function sendToServer(subscription) {
    return fetch(SUBSCRIBE_URL, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include',
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      });
  }

  /** Xoá endpoint cũ khỏi server (khi huỷ / xoay VAPID). Ném lỗi nếu server từ chối. */
  function sendUnsubscribe(endpoint) {
    if (!endpoint) return Promise.resolve();
    return fetch(UNSUBSCRIBE_URL, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include',
      body: JSON.stringify({ endpoint: endpoint }),
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
    });
  }

  /** Endpoint đã lưu lần subscribe gần nhất (dự phòng khi subscription cục bộ đã mất). */
  function storedEndpoint() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsedSub = JSON.parse(raw);
      return parsedSub && parsedSub.endpoint ? parsedSub.endpoint : null;
    } catch (_) {
      return null;
    }
  }

  function isOptedOut() {
    try { return localStorage.getItem(OPT_OUT_KEY) === '1'; } catch (_) { return false; }
  }

  /** Subscription của thiết bị hiện tại (null nếu chưa subscribe / không lấy được). */
  function getLocalSubscription() {
    if (!isSupported()) return Promise.resolve(null);
    return ensureServiceWorker()
      .then(function () { return navigator.serviceWorker.ready; })
      .then(function (reg) {
        registration = reg;
        return reg.pushManager.getSubscription();
      })
      .catch(function (err) {
        log('Không lấy được subscription cục bộ', err);
        return null;
      });
  }

  /**
   * Đồng bộ subscription hiện tại với VAPID key của server.
   * Nếu chưa có subscription HOẶC server đã xoay khoá → huỷ cũ và đăng ký mới.
   */
  function syncSubscription(publicKey) {
    var storedKey = null;
    try { storedKey = localStorage.getItem(VAPID_KEY_STORAGE); } catch (_) {}

    return registration.pushManager.getSubscription()
      .then(function (sub) {
        if (sub && storedKey && storedKey === publicKey) {
          // Key vẫn khớp → chỉ cần đảm bảo server còn lưu endpoint này
          return sendToServer(sub).then(function () {
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(sub.toJSON())); } catch (_) {}
            return sub;
          });
        }

        var oldEndpoint = sub ? sub.endpoint : null;
        return (sub ? sub.unsubscribe() : Promise.resolve(true))
          .then(function () { return sendUnsubscribe(oldEndpoint); })
          .then(function () {
            return registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(publicKey),
            });
          })
          .then(function (newSub) {
            return sendToServer(newSub).then(function () {
              try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(newSub.toJSON()));
                localStorage.setItem(VAPID_KEY_STORAGE, publicKey);
              } catch (_) {}
              return newSub;
            });
          });
      });
  }

  /**
   * Bật thông báo đẩy.
   * @returns {Promise<{ok:boolean, reason?:string}>}
   */
  function enable() {
    if (!isSupported()) {
      return Promise.resolve({ ok: false, reason: 'Trình duyệt không hỗ trợ thông báo đẩy' });
    }
    if (!window.isSecureContext) {
      return Promise.resolve({ ok: false, reason: 'Cần kết nối HTTPS để bật thông báo' });
    }

    return Notification.requestPermission()
      .then(function (perm) {
        try { localStorage.removeItem(OPT_OUT_KEY); } catch (_) {}
        if (perm !== 'granted') {
          return { ok: false, reason: 'Bạn chưa cho phép thông báo' };
        }
        return ensureServiceWorker()
          .then(function () { return navigator.serviceWorker.ready; })
          .then(function (reg) { registration = reg; return fetchVapidKey(); })
          .then(syncSubscription)
          .then(function () {
            log('Push enabled');
            return { ok: true };
          });
      })
      .catch(function (err) {
        log('Enable failed', err);
        return { ok: false, reason: err.message || 'Không bật được thông báo' };
      });
  }

  /**
   * Tắt thông báo đẩy (xoá subscription).
   * @returns {Promise<{ok:boolean}>}
   */
  function disable() {
    if (!isSupported()) return Promise.resolve({ ok: false });

    return getLocalSubscription()
      .then(function (subscription) {
        var endpoint = (subscription && subscription.endpoint) || storedEndpoint();
        var localOff = subscription
          ? subscription.unsubscribe()
          : Promise.resolve(true);
        return localOff.then(function () {
          // Chỉ báo đã tắt khi server thật sự xoá endpoint này.
          return sendUnsubscribe(endpoint);
        });
      })
      .then(function () {
        try {
          localStorage.removeItem(STORAGE_KEY);
          localStorage.removeItem(VAPID_KEY_STORAGE);
          localStorage.setItem(OPT_OUT_KEY, '1');
        } catch (_) {}
        log('Push disabled');
        return { ok: true };
      })
      .catch(function (err) {
        log('Disable failed', err);
        return { ok: false, reason: err.message || 'Không tắt được thông báo' };
      });
  }

  /**
   * Trạng thái của THIẾT BỊ HIỆN TẠI: đã granted + subscription cục bộ tồn tại
   * + endpoint này có trên server. Tổng số thiết bị của tài khoản chỉ để
   * tham khảo — không suy ra "đang bật" cho thiết bị chưa đăng ký.
   */
  function status() {
    var supported = isSupported();
    var perm = permission();
    var base = {
      supported: supported,
      permission: perm,
      enabled: false,
      thisDevice: false,
      optedOut: isOptedOut(),
    };

    if (!supported || perm !== 'granted' || !window.isSecureContext) {
      return Promise.resolve(base);
    }

    return getLocalSubscription()
      .then(function (subscription) {
        var endpoint = subscription && subscription.endpoint ? subscription.endpoint : null;
        var qs = endpoint ? ('?endpoint=' + encodeURIComponent(endpoint)) : '';
        return fetch(STATUS_URL + qs, { headers: authHeaders(), credentials: 'include' })
          .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
          })
          .then(function (data) {
            var devices = (data && Number(data.devices)) || 0;
            // Chỉ tính "đang bật" khi thiết bị này có subscription cục bộ
            // VÀ endpoint của nó còn trên server (không dùng endpoint cũ
            // đã lưu để suy ra trạng thái hiện tại).
            var thisDevice = !!(subscription && data && data.thisDevice);
            return {
              supported: true,
              permission: perm,
              enabled: thisDevice,
              thisDevice: thisDevice,
              devices: devices,
              optedOut: isOptedOut(),
              featureEnabled: !!(data && data.enabled),
            };
          });
      })
      .catch(function (err) {
        log('Status check failed', err);
        return Object.assign(base, { reason: 'Không kiểm tra được trạng thái đăng ký' });
      });
  }

  /**
   * Chuyển base64 (VAPID key) sang Uint8Array.
   */
  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = window.atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  /**
   * Tự động đồng bộ subscription nếu tài xế đã cho phép trước đó.
   * Gọi 1 lần khi vào Driver Portal — không hỏi lại quyền.
   */
  function autoEnableIfGranted() {
    if (isOptedOut()) return Promise.resolve();
    if (!isSupported() || permission() !== 'granted' || !window.isSecureContext) return Promise.resolve();

    return ensureServiceWorker()
      .then(function () { return navigator.serviceWorker.ready; })
      .then(function (reg) { registration = reg; return fetchVapidKey(); })
      .then(syncSubscription)
      .catch(function (err) {
        log('Auto enable failed', err);
      });
  }

  window.DrvPush = {
    isSupported: isSupported,
    permission: permission,
    enable: enable,
    disable: disable,
    status: status,
    autoEnableIfGranted: autoEnableIfGranted,
    isOptedOut: isOptedOut,
  };
})();
