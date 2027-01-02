// BeerPOS Service Worker v39 — Version-safe, single-source-of-truth
// ─────────────────────────────────────────────────────
// Caching strategies:
//   • App Shell + JS/CSS        → Cache-First  (instant repeat load)
//   • API GET (normal)          → Stale-While-Revalidate (serve stale, refresh in bg)
//   • API GET (/data endpoints) → Stale-While-Revalidate (1h max-age)
//   • API mutations             → Queue offline → Background Sync
//   • Navigation                → Network-First (always fresh page)
//   • Auth requests             → No-cache (always live)
//
// Versioning (v35):
//   • DB + cache version: read from _meta store on disk — NEVER hardcode here
//   • Singleton DB — one connection, reused
//   • Batch sync — all queued items in ONE POST
//   • Exponential backoff with jitter
//   • SW message batching
//   • CLS Prevention: App Shell includes layout.js
// ─────────────────────────────────────────────────────

const DB_NAME     = 'BeerPOS';
const STORE_META  = '_meta';
const STORE_SYNC  = 'sync_queue';
const MAX_RETRIES = 6;
const MAX_CACHE   = 100; // entries — prevent unbounded cache growth

// ─── App Shell — must cache for instant PWA load ────────────────────────────
// ⚠️ KHÔNG đưa JS/CSS vào đây.
// Lý do (2026-11-25): server đã version URL asset theo CONTENT-HASH
// (`/css/unified.css?v=<hash>`), nên mỗi lần file thay đổi → URL mới →
// browser tải bản mới. Nếu SW cache thêm bản KHÔNG có `?v=` (như
// `/css/unified.css`), Cache-First sẽ trả bản CŨ từ SW cache vĩnh viễn
// → phải Ctrl+F5 mới thấy giao diện mới.
//
// Giải pháp: JS/CSS dùng Network-First (xem fetch handler). HTTP cache của
// browser vẫn phục vụ nhanh vì URL đã versioned + `Cache-Control: immutable`.
// Khi offline → SW fallback về bản cache (vẫn dùng được app).
const APP_SHELL = [
  '/', '/index.html', '/manifest.json',
  '/apple-touch-icon.png', '/icons/icon-192.png', '/icons/icon-512.png',
  '/icon-192.png', '/icon-512.png',
];

// ─── Cloud URL (set by main thread) ──────────────────────────────────────────

let _swCloudUrl = null;

self.addEventListener('message', event => {
  // ── Client yeu cau activate ngay (chi 1 lan, khi co ban SW moi that su) ──
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (event.data?.type === 'SET_CLOUD_URL') {
    _swCloudUrl = event.data.url || null;
  }
  if (event.data?.type === 'REGISTER_VERSION') {
    // Main thread writes the version to _meta store — we just log it
    writeVersionToMeta(event.data.dbVersion);
  }
  // ── B6.1-D: quản lý dead-letter từ UI ───────────────────────────────────
  if (event.data?.type === 'GET_SYNC_QUEUE_STATUS') {
    event.waitUntil((async () => {
      const summary = await getSyncQueueSummary();
      event.ports?.[0]?.postMessage(summary);
    })());
  }
  if (event.data?.type === 'RETRY_DEAD_LETTER') {
    event.waitUntil((async () => {
      const result = await retryDeadLetter();
      event.ports?.[0]?.postMessage(result);
    })());
  }
  // ── Real-time WebSocket invalidation ────────────────────────────────────
  if (event.data?.type === 'REALTIME_INVALIDATE') {
    // Wrapped in async IIFE because addEventListener handler is not async
    (async () => {
      const { paths = [], ts } = event.data;
      const cname = await getCacheName();
      const cache = await caches.open(cname);
      const keys = await cache.keys();
      await Promise.all(keys.map(async key => {
        const keyPath = new URL(key.url).pathname;
        if (paths.some(p => keyPath === p || keyPath.startsWith(p + '/') || keyPath.startsWith(p + '?'))) {
          await cache.delete(key);
        }
      }));
    })().catch(() => {});
  }
});

// ─── Write DB version to _meta store (called by main thread via postMessage) ─
async function writeVersionToMeta(version) {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put({ key: 'db_version', value: version });
    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    _DB_VERSION = parseInt(version, 10);
    _CACHE_NAME = `beer-pos-v${_DB_VERSION}`;
  } catch {}
}

// ─── Singleton DB — opened once, reused by all functions ────────────────────
// Previously every function called openDB() separately, causing:
//   • ~10ms overhead per open (IndexedDB is async)
//   • DB version conflicts when multiple operations ran concurrently
//   • incrementRetryCount opened DB twice per call

let _dbPromise = null;
let _DB_VERSION = null;
let _CACHE_NAME = null;
const DEFAULT_DB_VERSION = 49;
const DEFAULT_CACHE_NAME = `beer-pos-v${DEFAULT_DB_VERSION}`;

// Resolve version from _meta store, then open at that exact version.
// This ensures we NEVER open at a version lower than what's on disk.
async function resolveVersion() {
  if (_DB_VERSION !== null) return _DB_VERSION;

  try {
    // Step 1: open without version to read current DB version
    const db1 = await new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME);
      r.onerror = () => rej(r.error);
      r.onsuccess = () => { r.result.close(); res(r.result); };
      r.onupgradeneeded = e => bootstrapMeta(e.target.result);
    });

    // Step 2: open at the discovered version
    const db2 = await new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, db1.version);
      r.onerror = () => rej(r.error);
      r.onsuccess = () => res(r.result);
      r.onupgradeneeded = e => bootstrapMeta(e.target.result);
    });

    // Step 3: read version from _meta
    const stored = await new Promise((res) => {
      const tx  = db2.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get('db_version');
      req.onsuccess = () => res(req.result?.value ?? db2.version);
      req.onerror   = () => res(db2.version);
    });

    _DB_VERSION = parseInt(stored, 10) || db2.version;
    if (!Number.isFinite(_DB_VERSION) || _DB_VERSION < DEFAULT_DB_VERSION) {
      _DB_VERSION = DEFAULT_DB_VERSION;
    }
    _CACHE_NAME = `beer-pos-v${_DB_VERSION}`;
    db2.close();
  } catch {
    // Keep cache namespace stable if version resolution fails
    _DB_VERSION = DEFAULT_DB_VERSION;
    _CACHE_NAME = DEFAULT_CACHE_NAME;
  }

  return _DB_VERSION;
}

function bootstrapMeta(db) {
  if (!db.objectStoreNames.contains(STORE_META)) {
    db.createObjectStore(STORE_META, { keyPath: 'key' });
  }
  if (!db.objectStoreNames.contains(STORE_SYNC)) {
    const store = db.createObjectStore(STORE_SYNC, {
      keyPath: 'id', autoIncrement: true
    });
    store.createIndex('synced',      'synced',      { unique: false });
    store.createIndex('created_at',  'created_at',  { unique: false });
    store.createIndex('dedup', 'dedup_key', { unique: false });
  }
}

function openDB() {
  if (_dbPromise) return _dbPromise;

  const MAX_RETRIES = 3;
  const RETRY_DELAY = 100;

  function attemptOpen(resolve, reject, attempt) {
    const req = indexedDB.open(DB_NAME);
    req.onerror = () => {
      if (attempt < MAX_RETRIES) {
        setTimeout(() => attemptOpen(resolve, reject, attempt + 1), RETRY_DELAY);
      } else {
        reject(req.error);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = e => bootstrapMeta(e.target.result);
  }

  _dbPromise = new Promise((resolve, reject) => attemptOpen(resolve, reject, 0));
  return _dbPromise;
}

// ─── Performance: Precompiled entity regex — O(1) lookup instead of O(n) loop ──────

const ENTITY_RE = /\/(sales|customers|products|expenses|purchases|payments|kegs|devices)\b/;
const ENTITY_MAP = {
  sale: 'sale', customer: 'customer', product: 'product', expense: 'expense',
  purchase: 'purchase', payment: 'payment', keg: 'keg', device: 'device',
};

// Ổn định 2026-12-22: /api/sync/* chặn ẩn danh ghi tồn kho, vỏ, công nợ và
// các entity không có handler. Không xếp những thao tác này vào hàng đợi offline
// nữa — nếu không chúng sẽ retry 6 lần rồi dead-letter mãi mà không bao giờ sync được.
const OFFLINE_UNSUPPORTED_ENTITIES = new Set(['product', 'payment', 'keg', 'purchase', 'device']);
// POST /api/payments, /api/kegs... nhưng path chứa "payments"/"kegs" nên map ra payment/keg.

function getEntityFromPath(path) {
  const m = path.match(ENTITY_RE);
  return m ? (ENTITY_MAP[m[1]] || 'unknown') : 'unknown';
}

// Dedup key: same method + pathname + body hash
function getDedupKey(method, pathname, body) {
  let hash = 0;
  if (body) {
    for (let i = 0; i < body.length; i++) {
      hash = ((hash << 5) - hash + body.charCodeAt(i)) | 0;
    }
  }
  return `${method}:${pathname}:${hash}`;
}

// ─── Cache size management — prevent unbounded growth ──────────────────────────

async function cachePut(request, response) {
  const cname = await getCacheName();
  const cache = await caches.open(cname);
  await cache.put(request, response.clone());
  // Evict oldest entries if over limit
  const keys = await cache.keys();
  if (keys.length > MAX_CACHE) {
    const toDelete = keys.slice(0, keys.length - MAX_CACHE);
    await Promise.all(toDelete.map(k => cache.delete(k)));
  }
}

async function getCacheName() {
  if (!_CACHE_NAME) await resolveVersion();
  return _CACHE_NAME;
}

// ─── Sync Queue ──────────────────────────────────────────────────────────────

async function queueForSync(method, url, body, headers) {
  try {
    const db     = await openDB();
    const tx     = db.transaction(STORE_SYNC, 'readwrite');
    const store  = tx.objectStore(STORE_SYNC);
    const apiPath = new URL(url).pathname;
    const entity  = getEntityFromPath(apiPath);
    // Chặn trước khi ghi IndexedDB: entity này server sẽ từ chối 403/invalid_entity
    // khi không có phiên ADMIN → xếp hàng chỉ tạo dead-letter vô ích.
    if (OFFLINE_UNSUPPORTED_ENTITIES.has(entity)) return false;
    const dedup   = getDedupKey(method, apiPath, body);

    const action = method === 'DELETE' ? 'delete'
                 : method === 'PUT'    ? 'update'
                 : 'create';

    let parsedBody = {};
    try { parsedBody = JSON.parse(body); } catch {}

    // DELETE /api/sales/:id — body thường rỗng; cần id để /api/sync/push hoàn kho đúng
    const saleDel = apiPath.match(/^\/api\/sales\/(\d+)$/);
    if (method === 'DELETE' && saleDel) {
      const sid = parseInt(saleDel[1], 10);
      if (Number.isFinite(sid)) parsedBody = { ...parsedBody, id: sid };
    }

    // Dedup: check if identical mutation already queued
    const existing = await new Promise(res => {
      const idx  = store.index('dedup');
      const req  = idx.get(dedup);
      req.onsuccess = () => res(req.result);
      req.onerror   = () => res(null);
    });
    if (existing) return true; // skip re-queue

    await store.add({
      entity,
      action,
      dedup_key: dedup,
      data:      parsedBody,
      url:       apiPath,
      method,
      headers:   headers || {},
      synced:      0,
      created_at:  new Date().toISOString(),
      retry_count: 0
    });
    await tx.complete;

    notifyClients({ type: 'SYNC_QUEUED' });
    return true;
  } catch (err) {
    return false;
  }
}

// ─── Performance: Batch DB operations — one open, one transaction ─────────────

async function incrementRetryCount(id, currentCount) {
  if (currentCount >= MAX_RETRIES) {
    // B6.1-A: KHÔNG xoá item. Chuyển sang dead-letter (`synced = 2`) để giữ
    // dữ liệu offline và cho phép thử lại thủ công, tránh mất đơn im lặng.
    const db = await openDB();
    const tx = db.transaction(STORE_SYNC, 'readwrite');
    const store = tx.objectStore(STORE_SYNC);
    return new Promise((resolve) => {
      const req = store.get(id);
      req.onsuccess = () => {
        const r = req.result;
        if (r) {
          r.retry_count = currentCount;
          r.synced = 2;            // 2 = dead-letter (giữ nguyên payload)
          r.dead_letter_at = new Date().toISOString();
          store.put(r);
        }
        resolve();
      };
      req.onerror = () => resolve();
    });
  }

  const db    = await openDB();
  const tx    = db.transaction(STORE_SYNC, 'readwrite');
  const store = tx.objectStore(STORE_SYNC);

  return new Promise((resolve, reject) => {
    const req = store.get(id);
    req.onsuccess = () => {
      const r = req.result;
      if (r) { r.retry_count++; store.put(r); }
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

// ─── Performance: SW message batching — one postMessage per cycle ──────────────

let _pendingNotify = null;
let _notifyTimer = null;

function notifyClients(msg) {
  _pendingNotify = msg;
  if (_notifyTimer) return;
  _notifyTimer = setTimeout(() => {
    _notifyTimer = null;
    if (!_pendingNotify) return;
    const m = _pendingNotify;
    _pendingNotify = null;
    self.clients.matchAll().then(clients => {
      clients.forEach(c => c.postMessage(m));
    });
  }, 500);
}

// ─── Install ─────────────────────────────────────────────────────────────────

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(DEFAULT_CACHE_NAME)
      .then(async cache => {
        const results = await Promise.allSettled(
          APP_SHELL.map(url =>
            fetch(url, { cache: 'reload' })
              .then(r => { if (r.ok) return cache.put(url, r); })
              .catch(() => {})
          )
        );
        const ok = results.filter(r => r.status === 'fulfilled').length;
        // ⚠️ KHÔNG gọi self.skipWaiting() ở đây.
        // skipWaiting() + clients.claim() kích hoạt SW mới NGAY LẬP → controller
        // đổi → client reload → URL SW đổi → SW mới lại → LẶP (reload liên tục).
        // Thay vào đó client chủ động yêu cầu skip qua postMessage('SKIP_WAITING').
      })
  );
});

// ─── Activate ─────────────────────────────────────────────────────────────────

self.addEventListener('activate', event => {
  event.waitUntil(
    resolveVersion().then(async () => {
      const cname = await getCacheName();
      const all   = await caches.keys();
      const stale = all.filter(k => k !== cname);
      await Promise.all(stale.map(k => caches.delete(k)));

      // ── Xoá entry JS/CSS + logo/icon KHÔNG có `?v=` trong cache hiện tại ─────
      // Đây chính là nguồn gây "phải Ctrl+F5":
      //   SW cũ (Cache-First) đã cache `/css/unified.css` (không query)
      //   → sau khi deploy file mới, SW vẫn trả bản CŨ từ cache đó.
      //   Tương tự: `/brand/logo-96.png` (URL nằm trong JS, không có `?v=`)
      //   → đổi logo mà SW vẫn trả ảnh cũ.
      // Xoá các entry này → SW buộc phải hỏi network → nhận bản mới
      // (URL versioned theo content-hash → browser cache vẫn nhanh).
      try {
        const cache = await caches.open(cname);
        const keys = await cache.keys();
        const staleAssets = keys.filter(req => {
          try {
            const u = new URL(req.url);
            const p = u.pathname;
            const isCode = /\.(?:js|css)$/i.test(p);
            const isBrand = /\.(?:png|jpe?g|webp|svg|ico)$/i.test(p) &&
              (p.startsWith('/brand/') || p.startsWith('/icons/') ||
               p === '/apple-touch-icon.png' || p === '/favicon.ico');
            if (!isCode && !isBrand) return false;
            // Giữ lại bản có `?v=` (đã versioned) — chỉ xoá bản không query.
            return u.searchParams.get('v') === null;
          } catch {
            return false;
          }
        });
        await Promise.all(staleAssets.map(req => cache.delete(req)));
      } catch { /* im lặng — cache API có thể không khả dụng */ }

      // ⚠️ KHÔNG gọi self.clients.claim() ngay.
      // clients.claim() chiếm quyền control các tab đang mở → controller đổi
      // → client script reload → vòng lặp reload.
      // Client sẽ tự reload 1 lần khi nhận thông điệp SW_READY (xem client).

      // ── Xoá entry endpoint BÁO CÁO (JSON) đã bị cache nhầm ──────────────
      // Bug 2026-12-01: nhánh "App Shell → Cache-First" đã cache
      // `/report/bonus-report` + `/report/bonus-detail` (JSON tính toán theo kỳ
      // thưởng). SW mới đã thêm rule Network-First cho /report/*, nhưng cache
      // CŨ vẫn còn → phải xoá thì client mới nhận được số liệu mới.
      try {
        const cache = await caches.open(cname);
        const keys = await cache.keys();
        const staleReports = keys.filter(req => {
          try {
            const p = new URL(req.url).pathname;
            return p.startsWith('/report/') || p.startsWith('/analytics/');
          } catch {
            return false;
          }
        });
        await Promise.all(staleReports.map(req => cache.delete(req)));
      } catch { /* im lặng — cache API có thể không khả dụng */ }
    })
  );
});

// ─── Background Sync ──────────────────────────────────────────────────────────

self.addEventListener('sync', event => {
  if (event.tag === 'sync-queue' || event.tag === 'sync-all') {
    event.waitUntil(processSyncQueue());
  }
});

// B6.1-D: tổng hợp trạng thái queue cho UI.
//   pending  = synced 0 (đang chờ đẩy)
//   dead     = synced 2 (thất bại, đã dead-letter)
//   synced   = synced 1
// Kèm danh sách dead-letter (entity, action, lỗi gần nhất, thời điểm).
async function getSyncQueueSummary() {
  const db = await openDB();
  const tx = db.transaction(STORE_SYNC, 'readonly');
  const store = tx.objectStore(STORE_SYNC);
  const all = await new Promise((res) => {
    const r = store.getAll();
    r.onsuccess = () => res(r.result || []);
    r.onerror = () => res([]);
  });

  const summary = { pending: 0, syncing: 0, dead: 0, synced: 0, deadItems: [] };
  for (const item of all) {
    if (item.synced === 0) summary.pending++;
    else if (item.synced === 1) summary.synced++;
    else if (item.synced === 2) {
      summary.dead++;
      summary.deadItems.push({
        id: item.id,
        entity: item.entity,
        action: item.action,
        saleId: item.data?.id ?? null,
        retryCount: item.retry_count || 0,
        lastError: item.last_error || item.last_error_code || null,
        deadLetterAt: item.dead_letter_at || null,
      });
    }
  }
  // "syncing": item đang được xử lý trong lượt hiện tại (nếu có).
  summary.syncing = _processing ? Math.min(_processing, summary.pending) : 0;
  return summary;
}

// ─── Batch sync — ONE POST request for all queued items ─────────────────────

let _processing = 0;

async function processSyncQueue() {
  let db;
  try {
    db   = await openDB();
    const tx    = db.transaction(STORE_SYNC, 'readonly');
    const index = tx.objectStore(STORE_SYNC).index('synced');
    const all   = await new Promise((res, rej) => {
      const r = index.getAll(IDBKeyRange.only(0));
      r.onsuccess = () => res(r.result);
      r.onerror   = () => rej(r.error);
    });

    if (!all?.length) return;
    _processing = all.length;

    // Exponential backoff with jitter: 500ms * 2^retry + random(0-500ms)
    for (const item of all) {
      if (item.retry_count > 0) {
        const base  = Math.min((1 << item.retry_count) * 500, 30000);
        const jitter = Math.random() * 500;
        await new Promise(r => setTimeout(r, base + jitter));
      }
    }

    const base = _swCloudUrl || self.registration.scope;

    // Batch all changes in ONE request
    // ⚠️ DECISION-01 BP-SYNC-01: gui `sync_id` ON DINH de server dedup.
    //    `item.id` (auto-increment cua IndexedDB) giu nguyen gia tri cho toi
    //    khi item con nam trong queue → moi lan retry gui cung `sync_id`.
    const changes = all.map(item => ({
      sync_id:           `sw-${item.id}`,
      entity:            item.entity,
      entity_id:         item.data?.id || null,
      action:            item.action,
      data:              item.data,
      client_updated_at: item.created_at
    }));

    const full = base.replace(/\/$/, '') + '/api/sync/push';
    const resp = await fetch(full, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ changes, deviceId: getDeviceIdFromScope(base) })
    }).catch(() => null);

    // Chỉ xóa các item ĐÃ được server áp dụng thành công.
    // Server trả về `applied` = [{ index, entity, entity_id }] theo đúng thứ tự
    // với mảng `changes` đã gửi. Nếu không có danh sách applied (server cũ),
    // fallback: chỉ xóa khi response OK và không có conflict.
    let appliedIdx = null;
    let hadConflict = false;

    if (resp?.ok) {
      try {
        const data = await resp.clone().json();
        if (Array.isArray(data?.applied)) {
          appliedIdx = new Set(data.applied.map(a => a.index));
        }
        // ⚠️ DECISION-01 BP-SYNC-01: item da duoc server apply truoc do
        //    (retry) → server bao `duplicates` → phai XOA khoi queue,
        //    nguoc lai se retry vo han.
        if (Array.isArray(data?.duplicates)) {
          for (const d of data.duplicates) {
            if (typeof d?.index === 'number') {
              appliedIdx = appliedIdx || new Set();
              appliedIdx.add(d.index);
            }
          }
        }
        hadConflict = Array.isArray(data?.conflicts) && data.conflicts.length > 0;
        if (Array.isArray(data?.failed)) {
          for (const f of data.failed) {
            const item = all[f.index];
            if (item) await incrementRetryCount(item.id, (item.retry_count || 0) + 1);
          }
        }
      } catch { /* ignore parse error */ }
    }

    const toDelete = [];
    all.forEach((item, idx) => {
      if (appliedIdx) {
        if (appliedIdx.has(idx)) toDelete.push(item.id);
      } else if (resp?.ok && !hadConflict) {
        // Fallback: server không trả applied → chỉ xóa khi không có conflict
        toDelete.push(item.id);
      }
    });

    if (toDelete.length) {
      const dtx  = db.transaction(STORE_SYNC, 'readwrite');
      const store = dtx.objectStore(STORE_SYNC);
      for (const id of toDelete) {
        try { store.delete(id); } catch (e) { /* ignore */ }
      }
    }

    if (resp?.ok) {
      notifyClients({ type: 'SYNC_COMPLETE' });
    } else {
      if (resp) {
        try {
          const data = await resp.clone().json();
          const failedItems = Array.isArray(data?.failed) ? data.failed : null;
          if (failedItems?.length) {
            for (const f of failedItems) {
              const item = all[f.index];
              if (item) await incrementRetryCount(item.id, (item.retry_count || 0) + 1);
            }
          } else {
            for (const item of all) {
              await incrementRetryCount(item.id, (item.retry_count || 0) + 1);
            }
          }
        } catch {
          for (const item of all) {
            await incrementRetryCount(item.id, (item.retry_count || 0) + 1);
          }
        }
      }
      notifyClients({ type: 'SYNC_COMPLETE' });
    }
  } catch {
    notifyClients({ type: 'SYNC_COMPLETE' });
  } finally {
    _processing = 0;
  }
}

// B6.1-D: thử lại các item đã vào dead-letter (`synced = 2`).
// Gọi thủ công từ UI; chống chạy song song bằng `_retrying`.
let _retrying = false;
async function retryDeadLetter() {
  if (_retrying) return { moved: 0, ok: false, error: 'retry_in_progress' };
  _retrying = true;
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_SYNC, 'readwrite');
    const store = tx.objectStore(STORE_SYNC);
    let moved = 0;
    await new Promise((resolve) => {
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) { resolve(); return; }
        const item = cursor.value;
        if (item && item.synced === 2) {
          // Giữ nguyên payload; chỉ đưa lại hàng chờ và reset bộ đếm.
          item.synced = 0;
          item.retry_count = 0;
          delete item.dead_letter_at;
          cursor.update(item);
          moved++;
        }
        cursor.continue();
      };
      req.onerror = () => resolve();
    });
    if (moved === 0) return { moved: 0, ok: true, remaining: 0 };
    try {
      await processSyncQueue();
      const after = await getSyncQueueSummary();
      return { moved, ok: true, remaining: after.dead, pending: after.pending };
    } catch (e) {
      return { moved, ok: false, error: e.message };
    }
  } finally {
    _retrying = false;
  }
}
self.retryDeadLetter = retryDeadLetter;

function getDeviceIdFromScope(scope) {
  return scope || 'unknown';
}

// ─── Fetch Handler ───────────────────────────────────────────────────────────

/**
 * Fetch qua mạng, có retry khi gặp lỗi tạm thời.
 *
 * ⚠️ VÌ SAO CẦN: Trước đây khi fetch reject (mất kết nối) SW trả ngay
 * Response 503 tổng hợp. Response này KHÔNG hề tới Nginx → không có trace
 * trong access.log, nhưng DevTools vẫn hiện "503" và người dùng tưởng server
 * lỗi. Thực tế server vẫn xử lý request thành công (log có 200).
 *
 * → Giờ: retry 2 lần (mỗi lần nghỉ ~1.2s) trước khi kết luận offline.
 * Lỗi 502/503/504 từ server (deploy đang restart) cũng được retry.
 */
async function networkFetchWithRetry(request, retries = 2, delayMs = 1200, opts = {}) {
  // respectCache=true (dùng cho JS/CSS versioned): giữ HTTP cache của browser.
  // Trước đây mọi fetch đều ép no-store → URL immutable 1 năm vẫn phải tải lại
  // qua mạng mỗi lần vào trang (trang /sale chậm). Chỉ navigation/API mới cần no-store.
  const cacheMode = opts.respectCache ? 'default' : 'no-store';
  let lastError = null;

  // Clone MỘT LẦN: request body chỉ đọc được 1 lần, tạo Request lại nhiều
  // lần sẽ lỗi "body stream already read".
  let baseRequest;
  try {
    baseRequest = request.clone();
  } catch {
    baseRequest = request;
  }

  for (let i = 0; i <= retries; i++) {
    try {
      const req = (i === 0) ? request : baseRequest.clone();
      const resp = await fetch(new Request(req, { cache: cacheMode }));

      // ── Server redirect 302 (vd. /js/x.js?v=CŨ → /js/x.js?v=APP_VERSION) ────
      // Chrome KHÔNG follow redirect khi request mang `cache: 'no-store'` →
      // fetch reject với TypeError → SW fallback trả 503 JSON → browser nạp
      // JSON như JavaScript → "Uncaught SyntaxError: Unexpected token ':'".
      //
      // → Tự resolve redirect thủ công: đọc `Location`, fetch lại URL đó
      //   (vẫn no-store nhưng KHÔNG dùng Request wrapper) → browser nhận JS.
      if (resp.type === 'opaqueredirect' || (resp.status >= 300 && resp.status < 400)) {
        const loc = resp.headers.get('Location');
        if (loc) {
          const nextUrl = new URL(loc, request.url).toString();
          const resp2 = await fetch(nextUrl, { cache: opts.respectCache ? 'default' : 'no-store', redirect: 'follow' });
          if (resp2.ok || resp2.status === 200) return resp2;
          if (i < retries) {
            await new Promise(r => setTimeout(r, delayMs));
            continue;
          }
          return resp2;
        }
      }

      // Server trả 502/503/504 → có thể do deploy đang restart → thử lại
      if ([502, 503, 504].indexOf(resp.status) !== -1 && i < retries) {
        await new Promise(r => setTimeout(r, delayMs));
        continue;
      }
      return resp;
    } catch (e) {
      lastError = e;
      if (i < retries) {
        await new Promise(r => setTimeout(r, delayMs));
        continue;
      }
    }
  }

  throw lastError || new Error('Network unavailable');
}

self.addEventListener('fetch', event => {
  const url = event.request.url;

  const parsed = new URL(url);

  // ── Cross-origin: KHÔNG intercept ─────────────────────────────────────────
  // Beacon Cloudflare (static.cloudflareinsights.com), CDN, tile bản đồ...
  // SW không cache được các origin này; fetch() trong SW còn bị CSP
  // connect-src chặn + cacheFirst trả 503 giả (lỗi beacon/driver 503).
  // Không gọi respondWith → browser tự tải thẳng theo CSP của trang.
  if (parsed.origin !== self.location.origin) return;

  // ── Fallback cho file JS/CSS ───────────────────────────────────────────────
  // Nếu trả JSON cho một request .js → browser nạp JSON như JavaScript →
  // "Uncaught SyntaxError: Unexpected token ':'" → script chết trong im lặng
  // (window.Realtime = undefined, socket không bao giờ kết nối).
  // → Trả body rỗng + Content-Type đúng (application/javascript) để lỗi
  //   hiện ra là "Script error / 503" dễ chẩn đoán, không phá script khác.
  const jsFallback = () => new Response('', {
    status: 503,
    headers: { 'Content-Type': 'application/javascript; charset=utf-8' }
  });

  // ── CRITICAL: Never cache realtime-related files ────────────────────────────
  // Socket.IO protocol files and realtime client MUST always be fresh.
  // Caching stale versions causes connection failures and duplicate events.
  if (parsed.pathname.startsWith('/socket.io/') ||
      parsed.pathname === '/js/realtime.js' ||
      parsed.pathname === '/db.js') {
    event.respondWith(
      networkFetchWithRetry(event.request)
        .catch(() => jsFallback())
    );
    return;
  }

  // Auth/login — always live, never cache
  if (parsed.pathname.startsWith('/api/auth') || parsed.pathname.startsWith('/auth')) {
    event.respondWith(
      networkFetchWithRetry(event.request)
        .catch(() => new Response(JSON.stringify({ error: 'Network unavailable' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }))
    );
    return;
  }

  // Sale history — always fresh from server
  if (parsed.pathname === '/sale/history') {
    event.respondWith(
      networkFetchWithRetry(event.request)
        .catch(() => new Response(JSON.stringify({ error: 'Network unavailable' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }))
    );
    return;
  }

  // Navigation — Network-First (always fresh page)
  if (event.request.mode === 'navigate') {
    event.respondWith(
      networkFirst(event.request)
        .catch(() => new Response(JSON.stringify({ error: 'Offline', offline: true }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }))
    );
    return;
  }

  // API Mutations (POST/PUT/DELETE) → queue offline
  if (parsed.pathname.startsWith('/api/') && event.request.method !== 'GET') {
    event.respondWith(handleMutation(event.request));
    return;
  }

  // Sale create/update — same offline queue logic as API mutations
  if ((parsed.pathname === '/sale/create' || parsed.pathname.startsWith('/sale/update/'))
      && event.request.method !== 'GET') {
    event.respondWith(handleMutation(event.request));
    return;
  }

  // ── CRITICAL: Disable API caching — always fresh data from server ─────────────────
  // API GET requests must always come from network to ensure data consistency.
  // Stale data causes stock mismatch, price errors, and data race conditions.
  if (parsed.pathname.startsWith('/api/') && event.request.method === 'GET') {
    event.respondWith(
      networkFetchWithRetry(event.request)
        .catch(() => new Response(JSON.stringify({ error: 'Network unavailable' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }))
    );
    return;
  }

  // Page data endpoints (/sale/data, /purchases/data, etc.) — never cache
  if (parsed.pathname.endsWith('/data') && event.request.method === 'GET') {
    event.respondWith(
      networkFetchWithRetry(event.request)
        .catch(() => new Response(JSON.stringify({ error: 'Network unavailable' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }))
    );
    return;
  }

  // ── Báo cáo trả thưởng (/report/bonus-report, /report/bonus-detail) ────
  // ⚠️ KHÔNG được cache: đây là endpoint TÍNH TOÁN theo kỳ thưởng
  // (thưởng sản lượng + thưởng quán mới "10 tặng 1"). Cache sẽ giữ số liệu
  // Cũ → admin thấy "Cần trả" sai sau khi đã trả thưởng.
  //
  // Bug 2026-12-01: URL `/report/bonus-report` không khớp rule `/api/` và cũng
  // không kết thúc bằng `/data` → rơi xuống nhánh cuối "App Shell → Cache-First"
  // → SW trả JSON cũ vĩnh viễn. Đã sửa bằng rule tường minh dưới đây.
  if (parsed.pathname.startsWith('/report/') && event.request.method === 'GET') {
    event.respondWith(
      networkFetchWithRetry(event.request)
        .catch(() => new Response(JSON.stringify({ error: 'Network unavailable' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }))
    );
    return;
  }

  // Sale individual record — always fresh from server (used by invoice modal)
  if (parsed.pathname.match(/^\/sale\/\d+$/) && event.request.method === 'GET') {
    event.respondWith(
      networkFetchWithRetry(event.request)
        .catch(() => new Response(JSON.stringify({ error: 'Network unavailable' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }))
    );
    return;
  }

  // ── JS/CSS local → Network-First (2026-11-25) ────────────────────────────
  // Server version URL asset theo content-hash → URL đổi = nội dung mới.
  // Network-First đảm bảo SW KHÔNG bao giờ trả bản JS/CSS cũ từ cache.
  // HTTP cache của browser vẫn nhanh (URL versioned + immutable 1 năm).
  // Khi offline → fallback về bản đã cache (app vẫn chạy được).
  if (/\.(?:js|css)$/i.test(parsed.pathname) && parsed.pathname.startsWith('/')) {
    event.respondWith(networkFirstAsset(event.request));
    return;
  }

  // ── Logo thương hiệu / app icon → Network-First (2026-11-25) ──────────────
  // Vì sao không Cache-First?
  //  URL logo nằm trong file JS (`<img src="/brand/logo-96.png">`) nên KHÔNG
  //  phải lúc nào cũng có `?v=`. Nếu Cache-First cache URL không versioned,
  //  SW sẽ trả ảnh CŨ vĩnh viễn → đổi logo mà user không thấy → Ctrl+F5.
  // Network-First: luôn hỏi server trước (URL có hash vẫn được HTTP cache
  // phục vụ nhanh), offline thì fallback về bản đã cache.
  if (/\.(?:png|jpe?g|webp|svg|ico)$/i.test(parsed.pathname) &&
      (parsed.pathname.startsWith('/brand/') || parsed.pathname.startsWith('/icons/') ||
       parsed.pathname === '/apple-touch-icon.png' || parsed.pathname === '/favicon.ico')) {
    event.respondWith(networkFirstAsset(event.request));
    return;
  }

  // App Shell & static assets → Cache-First
  event.respondWith(
    cacheFirst(event.request)
      .catch(() => {
        // File JS/CSS → trả body rỗng đúng MIME (không trả JSON, tránh
        // SyntaxError làm chết script). Các loại khác → JSON báo offline.
        if (/\.(?:js|css)$/i.test(parsed.pathname)) return jsFallback();
        return new Response(JSON.stringify({ error: 'Offline', offline: true }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        });
      })
  );
});

// ─── Fetch Strategies ───────────────────────────────────────────────────────

/** Cache-First — best for static assets */
async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const resp = await fetch(request);
    if (resp.ok) await cachePut(request, resp);
    return resp;
  } catch {
    return new Response(JSON.stringify({ error: 'Offline', offline: true }), {
      status: 503, headers: { 'Content-Type': 'application/json' }
    });
  }
}

/** Network-First — best for navigation */
async function networkFirst(request) {
  try {
    // B21: Dùng cache:no-store để request bỏ qua HTTP cache của browser
    // (no-store header từ server chỉ báo cho browser, không báo cho SW cache)
    // Đồng thời KHÔNG cache kết quả navigation — mỗi lần F5 luôn là bản mới.
    const req = request.mode === 'navigate'
      ? new Request(request, { cache: 'no-store' })
      : new Request(request, { cache: 'no-store' });
    // Retry 502/503/504 + mất kết nối (deploy đang restart) trước khi kết luận offline
    const resp = await networkFetchWithRetry(req, 2, 1200);
    // KHÔNG cachePut cho navigation — không lưu page vào SW cache
    return resp;
  } catch {
    const cached = await caches.match(request);
    return cached || new Response(JSON.stringify({ error: 'Offline', offline: true }), {
      status: 503, headers: { 'Content-Type': 'application/json' }
    });
  }
}

/**
 * Network-First cho JS/CSS versioned (2026-11-25).
 *
 * Khác networkFirst() ở chỗ:
 *  - KHÔNG dùng `cache: 'no-store'` → vẫn được HTTP cache của browser phục vụ
 *    (URL đã versioned theo content-hash + server set `immutable` 1 năm).
 *    → reload trang vẫn nhanh, không tải lại từ server mỗi lần.
 *  - CÓ cachePut vào SW cache → offline vẫn dùng được app.
 *
 * Vì sao không Cache-First?
 *  Cache-First sẽ trả bản JS/CSS CŨ từ SW cache dù server đã deploy bản
 *  mới → user phải Ctrl+F5. Network-First luôn hỏi server trước, nên
 *  URL mới (content-hash) → bản mới; URL cũ → server 302 sang URL mới.
 */
async function networkFirstAsset(request) {
  try {
    // Giữ HTTP cache của browser (default) — URL versioned nên an toàn.
    // respectCache: URL có ?v=<content-hash đúng> → HTTP cache immutable phục vụ ngay,
    // không tải lại qua mạng. URL không ?v=/sai hash → vẫn đi mạng (hoặc 302 cũ).
    const resp = await networkFetchWithRetry(request, 2, 1200, { respectCache: true });
    if (resp && resp.ok) {
      try { await cachePut(request, resp.clone()); } catch { /* quota đầy → bỏ qua */ }
    }
    return resp;
  } catch {
    // Offline → trả bản đã cache (app vẫn chạy được)
    const cached = await caches.match(request);
    if (cached) return cached;
    return jsFallback();
  }
}

/** Stale-While-Revalidate — serve cached immediately, refresh in background */
async function staleWhileRevalidate(request, opts = {}) {
  const maxAge   = opts.maxAge ?? 300;
  const cname    = await getCacheName();
  const cache    = await caches.open(cname);
  const cached   = await cache.match(request);

  const networkRequest = new Request(request, { cache: 'no-store' });

  // Fire background refresh immediately
  const bgFetch = fetch(networkRequest).then(async resp => {
    if (!resp || resp.status !== 200) return null;
    const headers = new Headers(resp.headers);
    headers.set('sw-time', String(Date.now()));
    const clone = new Response(await resp.clone().text(), {
      status: resp.status, statusText: resp.statusText, headers
    });
    await cache.put(request, clone);
    return resp;
  }).catch(() => null);

  if (cached) {
    const swTime = parseInt(cached.headers.get('sw-time') || '0', 10);
    const age    = (Date.now() - swTime) / 1000;
    if (age < maxAge) return cached;

    const fresh = await Promise.race([
      bgFetch,
      new Promise(resolve => setTimeout(() => resolve(null), 3000))
    ]);
    return fresh || cached;
  }

  // No cache hit — block on network
  const resp = await bgFetch;
  if (resp) return resp;
  return new Response(JSON.stringify({ error: 'Offline', offline: true }), {
    status: 503, headers: { 'Content-Type': 'application/json' }
  });
}

// ─── Mutation Handler ────────────────────────────────────────────────────────

async function invalidateRelatedCaches(url) {
  const pathname = new URL(url).pathname;
  const entity = getEntityFromPath(pathname);
  const cname = await getCacheName();
  const cache = await caches.open(cname);
  const keys = await cache.keys();
  const patterns = [
    pathname,
    '/dashboard/data',
    '/report/data'
  ];

  if (entity === 'sale') patterns.push('/api/sales', '/api/customers', '/api/products', '/api/kegs');
  if (entity === 'expense') patterns.push('/api/expenses');
  if (entity === 'product') patterns.push('/api/products', '/api/stock', '/api/sales');
  if (entity === 'customer') patterns.push('/api/customers', '/api/sales');
  if (entity === 'purchase') patterns.push('/api/purchases', '/api/products', '/api/stock');

  await Promise.all(keys.map(async key => {
    const keyPath = new URL(key.url).pathname;
    if (patterns.some(pattern => keyPath === pattern || keyPath.startsWith(pattern + '?') || keyPath.startsWith(pattern + '/'))) {
      await cache.delete(key);
    }
  }));
}

async function handleMutation(request) {
  try {
    // Retry khi lỗi tạm thời (502/503/504) hoặc mất kết nối tạm thời.
    // Lý do: trước đây 1 lần fetch reject → SW trả 503 tổng hợp → user thấy
    // "503" dù server thực ra đã xử lý xong request. Giờ retry 2 lần.
    const response = await networkFetchWithRetry(request, 2, 1500);
    if (response && response.ok) {
      await invalidateRelatedCaches(request.url);
      notifyClients({ type: 'DATA_INVALIDATED', path: new URL(request.url).pathname, at: Date.now() });
    }
    return response;
  } catch {
    const method  = request.method;
    const url     = request.url;
    let body      = '';
    const headers = {};
    try {
      const cl = request.clone();
      body = await cl.text();
      request.headers.forEach((v, k) => { headers[k] = v; });
    } catch {}

    const queued = await queueForSync(method, url, body, headers);

    if (queued && 'serviceWorker' in self && 'sync' in self.registration) {
      self.registration.sync.register('sync-queue').catch(() => {});
    }

    return new Response(JSON.stringify({
      error: queued
        ? 'Offline — đã lưu vào hàng đợi, sẽ đồng bộ khi có mạng'
        : 'Offline — thao tác này không hỗ trợ lưu offline (cần đăng nhập ADMIN / kết nối trực tiếp)',
      queued: !!queued,
      url:    new URL(url).pathname,
      method
    }), { status: queued ? 202 : 503, headers: { 'Content-Type': 'application/json' } });
  }
}

// ── Web Push cho Driver Portal ─────────────────────────────────────────────
// Gộp vào SW duy nhất điều khiển '/' (thay cho push-sw.js cũ vốn vi phạm giới hạn
// scope của trình duyệt). Không đụng vào caching / offline sync ở trên.

self.addEventListener('push', function (event) {
  var payload = {};
  try {
    if (event.data) payload = event.data.json();
  } catch (err) {
    payload = { title: 'BeerPOS', body: event.data ? event.data.text() : '' };
  }

  var title = payload.title || '🔔 Đơn giao mới';
  var options = {
    body: payload.body || '',
    tag: payload.tag || 'beerpos-notification',
    renotify: payload.renotify !== false,
    requireInteraction: payload.requireInteraction !== false,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    vibrate: payload.vibrate || [200, 100, 200, 100, 200],
    data: payload.data || {},
    actions: [
      { action: 'open', title: 'Mở đơn giao' },
      { action: 'dismiss', title: 'Để sau' },
    ],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();

  var action = event.action || 'open';
  if (action === 'dismiss') return;

  var data = event.notification.data || {};
  var url = data.url || '/driver/giao-hang';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        // client.url là URL TUYỆT ĐỐI (https://giaohang.../driver/...),
        // phải so sánh pathname thay vì indexOf('/driver') === 0.
        if (new URL(client.url).pathname.startsWith('/driver') && 'focus' in client) {
          client.postMessage({ type: 'push:click', data: data });
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
      return null;
    })
  );
});

self.addEventListener('pushsubscriptionchange', function () {
  // Client tự đồng bộ lại subscription khi mở app (xem js/driver/push.js).
});
