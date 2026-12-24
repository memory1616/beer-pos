// Beer POS - Cloud Sync (hoạt động với SW queue)
// Performance: all heavy operations use requestIdleCallback to never block UI.
// Performance: openSWDB is a singleton — opened once and reused across all functions.

const DB_OPEN_DELAY = 50; // ms between DB open attempts to avoid "blocked by transaction" errors
const SCAN_CONCURRENCY = 10; // Max parallel fetches during LAN scan (avoid network/CPU spikes)

/** requestIdleCallback polyfill + fallback (5s max) */
const _requestIdle = window.requestIdleCallback || (cb => setTimeout(() => cb({ didTimeout: false }), 0));
const _cancelIdle  = window.cancelIdleCallback  || (id => clearTimeout(id));

// ─── Performance Helpers ───────────────────────────────────────────────────────

/** Debounce — coalesces rapid calls into one execution */
function _debounce(fn, delay) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), delay);
  };
}

/**
 * Run heavy work only when browser is idle — NEVER blocks UI.
 * Fixed: replaces the previous `while (deadline.timeRemaining() > 0)` busy loop
 * with a chunked approach that yields back to the browser between slices.
 * Maximum runtime is bounded by `timeout` to prevent runaway work.
 */
function _idleRun(work, opts = {}) {
  const timeout = opts.timeout ?? 5000;
  const startTime = Date.now();

  function runChunk(deadline) {
    try {
      // Do only ONE chunk of work per idle frame; the work itself decides
      // when to return false to signal completion.
      const result = work(deadline);
      if (result === false) return; // done
    } catch (e) {
      // silenced
      return;
    }

    // Stop if we exceeded the time budget
    if (Date.now() - startTime > timeout) return;

    // Yield back to the browser — request next idle slot
    _requestIdle(runChunk, { timeout: Math.max(50, timeout - (Date.now() - startTime)) });
  }

  return _requestIdle(runChunk, { timeout });
}

/**
 * Promise pool — runs at most `concurrency` async tasks in parallel.
 * Yields between batches to keep the main thread responsive.
 */
async function _runPool(tasks, concurrency, yieldEvery = 25) {
  const results = new Array(tasks.length);
  let index = 0;
  let processed = 0;

  async function worker() {
    while (index < tasks.length) {
      const i = index++;
      try {
        results[i] = await tasks[i]();
      } catch (e) {
        results[i] = null;
      }
      // Yield to event loop every N tasks to avoid starvation
      if (++processed % yieldEvery === 0) {
        await new Promise(r => setTimeout(r, 0));
      }
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(concurrency, tasks.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

// ─── DEVICE ID — unique per browser/device ────────────────────────────────────

function getOrCreateDeviceId() {
  let deviceId = localStorage.getItem('deviceId');
  if (!deviceId) {
    // Generate a unique device ID based on random + timestamp
    deviceId = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 10);
    localStorage.setItem('deviceId', deviceId);
  }
  return deviceId;
}

// Per-cloud lastSync: map<cloudUrl, lastSyncTimestamp>
// This lets a device connect to MULTIPLE cloud servers independently
function getLastSyncForCloud(cloudUrl) {
  const map = JSON.parse(localStorage.getItem('cloudLastSyncMap') || '{}');
  return map[cloudUrl] || null;
}

function setLastSyncForCloud(cloudUrl, timestamp) {
  const map = JSON.parse(localStorage.getItem('cloudLastSyncMap') || '{}');
  map[cloudUrl] = timestamp;
  localStorage.setItem('cloudLastSyncMap', JSON.stringify(map));
}

// Check if this device has ever synced with a given cloud
function hasSyncedWithCloud(cloudUrl) {
  return getLastSyncForCloud(cloudUrl) !== null;
}

// ── PERFORMANCE: DOM refs cached once in initCloudUI ──────────────────────────
let _cloudUI = null; // { modal, statusEl, input, scanStatus, pendingCount, pendingInfo }

function _getCloudUI() {
  if (!_cloudUI) {
    const m = document.getElementById('cloudSetupModal');
    if (!m) return null;
    _cloudUI = {
      modal:        m,
      statusEl:     document.getElementById('syncCloudStatusText'),
      input:        document.getElementById('syncCloudUrlInput'),
      scanStatus:   document.getElementById('syncScanStatus'),
      pendingCount:  document.getElementById('syncPendingCount'),
      pendingInfo:   document.getElementById('syncPendingQueueInfo'),
      deadBox:       document.getElementById('syncDeadLetterBox'),
      deadCount:     document.getElementById('syncDeadLetterCount'),
      deadList:      document.getElementById('syncDeadLetterList'),
      retryBtn:      document.getElementById('syncRetryDeadLetterBtn'),
      retryResult:   document.getElementById('syncRetryResult')
    };
  }
  return _cloudUI;
}

// ─── B6.1-D: dead-letter UI ──────────────────────────────────────────────────

let _retryInFlight = false;

/** Gửi message tới Service Worker và chờ trả lời qua MessageChannel. */
function _askSW(type, timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (!navigator.serviceWorker?.controller) { resolve(null); return; }
    const channel = new MessageChannel();
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, timeoutMs);
    channel.port1.onmessage = (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(e.data);
    };
    navigator.serviceWorker.controller.postMessage({ type }, [channel.port2]);
  });
}

/** Cập nhật khối dead-letter trong modal Cloud. */
async function refreshDeadLetterUI() {
  const ui = _getCloudUI();
  if (!ui || !ui.deadBox) return;
  const summary = await _askSW('GET_SYNC_QUEUE_STATUS');
  if (!summary) { ui.deadBox.style.display = 'none'; return; }

  if (summary.dead > 0) {
    ui.deadBox.style.display = 'block';
    ui.deadCount.textContent = summary.dead;
    ui.deadList.innerHTML = (summary.deadItems || []).slice(0, 10).map((d) => {
      const target = d.saleId != null ? `#${d.saleId}` : '';
      const when = d.deadLetterAt ? new Date(d.deadLetterAt).toLocaleString('vi-VN') : '';
      const err = d.lastError ? ` — ${d.lastError}` : '';
      return `<div>• ${d.entity}/${d.action} ${target}${err} <span style="color:var(--color-text-secondary)">(${when})</span></div>`;
    }).join('');
  } else {
    ui.deadBox.style.display = 'none';
  }
}

/** Nút "Thử lại": chống bấm nhiều lần tạo thao tác song song. */
async function retryDeadLetterFromUI() {
  const ui = _getCloudUI();
  if (_retryInFlight) return;
  _retryInFlight = true;
  if (ui?.retryBtn) { ui.retryBtn.disabled = true; ui.retryBtn.textContent = '⏳ Đang thử lại...'; }
  if (ui?.retryResult) ui.retryResult.textContent = '';
  try {
    const result = await _askSW('RETRY_DEAD_LETTER', 60000);
    if (ui?.retryResult) {
      if (!result) {
        ui.retryResult.textContent = '⚠️ Không nhận được phản hồi từ Service Worker.';
      } else if (result.ok) {
        ui.retryResult.textContent = result.moved > 0
          ? `✅ Đã thử lại ${result.moved} thay đổi. Còn thất bại: ${result.remaining ?? 0}.`
          : '✅ Không có thay đổi thất bại nào.';
      } else {
        ui.retryResult.textContent = `❌ Thử lại thất bại: ${result.error || 'không rõ lỗi'}`;
      }
    }
    await refreshDeadLetterUI();
    await updateCloudModalStatus();
    await updateSmartStatus();
  } finally {
    _retryInFlight = false;
    if (ui?.retryBtn) { ui.retryBtn.disabled = false; ui.retryBtn.textContent = '🔄 Thử lại các thay đổi thất bại'; }
  }
}

// ===== CLOUD SETUP UI =====

// Inject cloud setup modal only (no floating button — Cloud is in Dashboard ⚙️ → tab ☁️)
function initCloudUI() {
  if (document.getElementById('cloudSetupModal')) { _getCloudUI(); return; }

  // Modal
  const modal = document.createElement('div');
  modal.id = 'cloudSetupModal';
  modal.className = 'cloud-modal';
  modal.innerHTML = `
    <div class="cloud-card">
      <div class="cloud-card-header">
        <h2 class="cloud-card-title">☁️ Cài đặt Cloud</h2>
        <button id="syncCloseCloudBtn" type="button" class="cloud-card-close">×</button>
      </div>

      <!-- Current status (IDs prefixed sync* — tránh trùng với tab Cloud trên Dashboard) -->
      <div class="cloud-status-box">
        <div class="cloud-status-label">Trạng thái hiện tại:</div>
        <div id="syncCloudStatusText" class="cloud-status-text">Đang kiểm tra...</div>
      </div>

      <div style="display:flex;flex-direction:column;gap:10px">
        <button id="syncBecomeCloudBtn" type="button" class="cloud-option-btn">
          🖥️ <strong>Dùng máy này làm Cloud</strong>
          <div style="font-weight:400;font-size:13px;margin-top:2px;color:var(--color-text-secondary)">
            Các thiết bị khác tự động phát hiện máy này
          </div>
        </button>

        <button id="syncScanCloudBtn" type="button" class="cloud-option-btn">
          🔍 <strong>Tìm Cloud trong mạng LAN</strong>
          <div id="syncScanStatus" style="font-weight:400;font-size:13px;margin-top:2px;color:var(--color-text-secondary)">
            Quét các máy trong mạng...
          </div>
        </button>

        <div class="cloud-manual-box">
          <div class="cloud-manual-label">Hoặc nhập thủ công:</div>
          <input id="syncCloudUrlInput" type="url" placeholder="http://192.168.1.x:3000"
            class="cloud-input">
          <button id="syncSaveCloudUrlBtn" type="button" class="btn btn-secondary" style="margin-top:8px;width:100%">
            Lưu URL Cloud
          </button>
        </div>
      </div>

      <div id="syncPendingQueueInfo" class="cloud-pending">
        <strong>⚠️</strong> Có <span id="syncPendingCount">0</span> thay đổi đang chờ đẩy lên cloud
      </div>

      <!-- B6.1-D: dead-letter (thay đổi đẩy lên cloud thất bại) -->
      <div id="syncDeadLetterBox" class="cloud-pending" style="display:none">
        <div>
          <strong>⛔</strong> Có <span id="syncDeadLetterCount">0</span> thay đổi đẩy lên cloud THẤT BẠI
        </div>
        <div id="syncDeadLetterList" style="font-size:12px;margin-top:6px"></div>
        <button id="syncRetryDeadLetterBtn" type="button" class="btn btn-secondary" style="margin-top:8px;width:100%">
          🔄 Thử lại các thay đổi thất bại
        </button>
        <div id="syncRetryResult" style="font-size:12px;margin-top:6px"></div>
      </div>
    </div>
  `;

  modal.querySelector('#syncCloseCloudBtn').addEventListener('click', closeCloudModal);
  modal.querySelector('#syncBecomeCloudBtn').addEventListener('click', becomeCloud);
  modal.querySelector('#syncScanCloudBtn').addEventListener('click', scanForCloud);
  modal.querySelector('#syncSaveCloudUrlBtn').addEventListener('click', saveCloudUrl);
  modal.querySelector('#syncRetryDeadLetterBtn').addEventListener('click', retryDeadLetterFromUI);

  // Close on backdrop click — uses cached ref
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeCloudModal();
  });

  // Close on Escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const m = document.getElementById('cloudSetupModal');
      if (m && m.style.display !== 'none') closeCloudModal();
    }
  });

  document.body.appendChild(modal);
}

// Show modal
function showCloudModal() {
  const ui = _getCloudUI();
  if (!ui) return;
  ui.modal.style.display = 'flex';
  updateCloudModalStatus();
}

function closeCloudModal() {
  const ui = _getCloudUI();
  if (ui) ui.modal.style.display = 'none';
}
window.closeCloudModal = closeCloudModal;

// Kiểm tra cloudUrl có thật sự trả lời /api/ping không, có timeout ngắn.
async function isCloudReachable(cloudUrl) {
  if (!cloudUrl) return false;
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl && setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(`${cloudUrl}/api/ping`, {
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    return res.ok;
  } catch (_) {
    return false;
  }
}

// Update modal status — uses cached DOM refs
async function updateCloudModalStatus() {
  const ui = _getCloudUI();
  if (!ui) return;

  const cloudUrl = getCloudUrl();
  const pending = await countPendingQueue();

  if (ui.pendingInfo) {
    ui.pendingInfo.style.display = pending > 0 ? 'block' : 'none';
    if (ui.pendingCount) ui.pendingCount.textContent = pending;
  }
  // B6.1-D: khối dead-letter (chỉ khi có item thất bại).
  refreshDeadLetterUI();
  if (ui.input) ui.input.value = cloudUrl;

  if (!cloudUrl) {
    ui.statusEl.innerHTML = '🔴 <span style="color:var(--color-danger)"><strong>Chưa có Cloud</strong></span> — thiết bị đang chạy độc lập';
  } else if (!navigator.onLine) {
    ui.statusEl.innerHTML = '🔴 <span style="color:var(--color-danger)"><strong>Offline</strong></span> — cloud: ' + cloudUrl;
  } else {
    const reachable = await isCloudReachable(cloudUrl);
    ui.statusEl.innerHTML = reachable
      ? '🟢 <span style="color:var(--color-success)"><strong>Đã kết nối Cloud</strong></span><br><span style="font-size:12px;color:var(--color-text-secondary)">' + escHtmlCloud(cloudUrl) + '</span>'
      : '🔴 <span style="color:var(--color-danger)"><strong>Không kết nối được Cloud</strong></span> — kiểm tra URL / mạng<br><span style="font-size:12px;color:var(--color-text-secondary)">' + escHtmlCloud(cloudUrl) + '</span>';
  }
}

function escHtmlCloud(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// USE THIS DEVICE AS CLOUD — just save current origin as cloud URL
async function becomeCloud() {
  const selfUrl = window.location.origin;
  localStorage.setItem('cloudUrl', selfUrl);
  localStorage.setItem('isCloudServer', 'true');
  syncCloudUrlToSW(selfUrl);
  await updateCloudModalStatus();
  await updateSmartStatus();
  if (navigator.onLine) {
    showToast('☁️ Máy này đã là Cloud! Các thiết bị khác sẽ tự động phát hiện.', 'success');
  }
  closeCloudModal();
}

async function getLocalIP() {
  // Tầng 1: WebRTC ICE candidate (nhanh, không cần server)
  try {
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.createDataChannel('');
    const offer = await pc.createOffer();
    pc.setLocalDescription(offer);
    return new Promise(resolve => {
      pc.onicecandidate = e => {
        if (e.candidate && e.candidate.candidate.includes('srflx')) {
          const match = e.candidate.candidate.match(/(\d+\.\d+\.\d+\.\d+)/);
          if (match) resolve(match[1]);
        }
      };
      setTimeout(resolve, 3000);
    });
  } catch {}

  // Tầng 2: Thử gọi /api/discover trên chính máy này (localhost)
  // Server sẽ trả về mảng LAN IPs
  try {
    const res = await fetch('/api/discover?deviceId=self-probe', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data.lanIPs && data.lanIPs.length > 0) {
        return data.lanIPs[0];
      }
    }
  } catch {}

  return null;
}

// SCAN LAN for cloud server
// PERFORMANCE: bounded concurrency (10 parallel) instead of 100+ parallel fetches.
// Uses AbortController + a shared timeout so the whole scan self-terminates.
async function scanForCloud() {
  const ui = _getCloudUI();
  if (!ui) return;
  ui.scanStatus.innerHTML = '⏳ Đang quét...';

  const localIP = await getLocalIP();
  if (!localIP) {
    ui.scanStatus.innerHTML = '❌ Không lấy được IP máy';
    return;
  }

  const subnet = localIP.substring(0, localIP.lastIndexOf('.'));
  ui.scanStatus.innerHTML = '⏳ Đang quét subnet ' + subnet + '.x ...';

  // Build a single flat list of {ip, port} tasks
  const tasks = [];
  for (let i = 1; i <= 254; i++) {
    const ip = `${subnet}.${i}`;
    if (ip === localIP) continue;
    tasks.push(() => checkDevice(ip, 3000));
    tasks.push(() => checkDevice(ip, 3001));
  }

  // Shared AbortController — cancels all in-flight requests if scan is canceled
  const scanAbort = new AbortController();
  const overallTimeout = setTimeout(() => scanAbort.abort(), 15000);

  // Progress tracking
  let completed = 0;
  const total = tasks.length;
  const found = [];
  let lastPctUpdate = 0;

  const wrappedTasks = tasks.map((task) => async () => {
    if (scanAbort.signal.aborted) return null;
    // Custom signal per task: aborts on either scanAbort or 1s timeout
    const taskCtrl = new AbortController();
    const localTimer = setTimeout(() => taskCtrl.abort(), 1000);
    const onScanAbort = () => taskCtrl.abort();
    if (scanAbort.signal.aborted) {
      clearTimeout(localTimer);
      return null;
    }
    scanAbort.signal.addEventListener('abort', onScanAbort, { once: true });
    try {
      const result = await task(taskCtrl.signal);
      if (result) {
        found.push(result);
        if (result.domain) scanAbort.abort();
      }
      return result;
    } catch (_) {
      return null;
    } finally {
      clearTimeout(localTimer);
      scanAbort.signal.removeEventListener('abort', onScanAbort);
      completed++;
      const pct = Math.floor((completed / total) * 100);
      if (pct - lastPctUpdate >= 5) {
        lastPctUpdate = pct;
        if (ui.scanStatus) ui.scanStatus.innerHTML = `⏳ Đang quét... ${pct}%`;
      }
    }
  });

  try {
    await _runPool(wrappedTasks, SCAN_CONCURRENCY, 20);
  } finally {
    clearTimeout(overallTimeout);
  }

  if (found.length > 0) {
    // Prefer internet domain over LAN IP for remote/cloud deployment
    const cloud = found.find(c => c.domain) || found[0];
    const cloudUrl = cloud.domain || cloud.url;
    const prevSync = hasSyncedWithCloud(cloudUrl);
    localStorage.setItem('cloudUrl', cloudUrl);
    localStorage.removeItem('isCloudServer');
    syncCloudUrlToSW(cloudUrl);
    ui.scanStatus.innerHTML = '✅ Tìm thấy: <strong>' + cloud.name + '</strong><br><span style="font-size:12px;color:var(--color-text-secondary)">' + cloudUrl + '</span>';
    setTimeout(async () => {
      await updateCloudModalStatus();
      await updateSmartStatus();
      showToast('☁️ Đã kết nối: ' + cloud.name, 'success');
      if (!prevSync) {
        showToast('🔄 Đồng bộ lần đầu — đang tải dữ liệu từ cloud...', 'info');
        await doFirstSync(cloudUrl);
      }
      closeCloudModal();
    }, 1500);
  } else {
    ui.scanStatus.innerHTML = '❌ Không tìm thấy Cloud nào.<br><span style="font-size:12px">Đảm bảo máy Cloud đang bật và cùng mạng.</span>';
  }
}

async function checkDevice(ip, port, externalSignal) {
  try {
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), 1000);
    // Forward external abort signal
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(id);
        return null;
      }
      externalSignal.addEventListener('abort', () => ctrl.abort(), { once: true });
    }
    const deviceId = getOrCreateDeviceId();
    const res = await fetch(`http://${ip}:${port}/api/discover?deviceId=${encodeURIComponent(deviceId)}`, {
      signal: externalSignal || ctrl.signal,
      cache: 'no-store'
    });
    clearTimeout(id);
    if (res.ok) {
      const data = await res.json();
      return {
        ip,
        port,
        name: data.name || 'BeerPOS Cloud',
        url: data.url || `http://${ip}:${port}`,
        isCloudServer: data.isCloudServer || false,
        domain: data.domain || null
      };
    }
  } catch {}
  return null;
}
window.checkDevice = checkDevice;
// Save cloud URL manually
// Tell SW the cloud URL so background sync can reach it
function syncCloudUrlToSW(url) {
  if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
    navigator.serviceWorker.controller.postMessage({ type: 'SET_CLOUD_URL', url });
  }
}

// Push cloud URL to SW when it changes
function saveCloudUrl() {
  // syncCloudUrlInput = popup inject; cloudUrlInput = Dashboard tab ☁️
  const input =
    document.getElementById('syncCloudUrlInput') ||
    document.getElementById('cloudUrlInput') ||
    document.getElementById('cloudUrl');
  if (!input) return;
  const url = input.value.trim();

  const prevSync = hasSyncedWithCloud(url);
  localStorage.setItem('cloudUrl', url);
  localStorage.removeItem('isCloudServer');
  syncCloudUrlToSW(url);
  closeCloudModal();
  updateSmartStatus();
  if (navigator.onLine && url) {
    if (!prevSync) {
      showToast('🔄 Đồng bộ lần đầu — đang tải dữ liệu...', 'info');
      doFirstSync(url).then(() => showToast('☁️ Đã kết nối cloud', 'success'));
    } else {
      syncNow();
      showToast('☁️ Đã lưu: ' + url, 'success');
    }
  } else {
    showToast('☁️ Đã lưu: ' + url, 'success');
  }
}
window.saveCloudUrl = saveCloudUrl;

// Init cloud UI after DOM ready (chỉ inject modal ẩn — Cloud: Dashboard ⚙️ → tab ☁️)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => setTimeout(initCloudUI, 500));
} else {
  setTimeout(initCloudUI, 500);
}

// ===== END CLOUD SETUP UI =====

// Get cloud URL from localStorage
function getCloudUrl() {
  return localStorage.getItem('cloudUrl') || '';
}
window.getCloudUrl = getCloudUrl;

// ─── Pending count cache — avoid repeated IndexedDB queries ───────────────────
// updateSmartStatus() and updateCloudModalStatus() both call countPendingQueue()
// within the same event-loop tick when triggered together.
// Cache for 5s so rapid callers share one DB query.
let _pendingCache = { count: -1, ts: 0 };
const _PENDING_CACHE_TTL = 5000;

function _getCachedPending() {
  if (Date.now() - _pendingCache.ts < _PENDING_CACHE_TTL) return _pendingCache.count;
  return -1;
}

function _setCachedPending(count) {
  _pendingCache = { count, ts: Date.now() };
}

function _invalidatePending() { _pendingCache.ts = 0; }

// ─── DB Opening — no version specified ──────────────────────────────────────
// We do NOT hardcode a version here because:
//   • db.js is the single source of truth for DB schema and version
//   • Dexie automatically escalates to max(existing, code) version
//   • This file only uses existing stores (sync_queue), never creates/alters schema
//   • Hardcoding a version causes "VersionError: requested version (31) less than
//     existing (N)" when db.js bumps the schema to a higher version.
//
// How it works:
//   • First open (no version) → gets existing version from disk
//   • onupgradeneeded fires ONLY if this context knows about a higher version
//     (which this context doesn't — it just uses existing stores)
//   • sync_queue store is created here as a safety net for pure SW standalone usage
// ─────────────────────────────────────────────────────────────────────────────

const SW_DB_NAME = 'BeerPOS';
const SW_STORE   = 'sync_queue';

let _dbPromise = null;

async function getDB() {
  if (!_dbPromise) {
    _dbPromise = openSWDB();
  }
  return _dbPromise;
}

function openSWDB() {
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 100;

  function attemptOpen(resolve, reject, attempt) {
    // Open WITHOUT version — let the browser use whatever version is on disk.
    // db.js owns schema changes. This file only reads/writes existing stores.
    const req = indexedDB.open(SW_DB_NAME);

    req.onerror = () => {
      if (attempt < MAX_RETRIES) {
        setTimeout(() => attemptOpen(resolve, reject, attempt + 1), RETRY_DELAY);
      } else {
        reject(req.error);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      // Safety net: create sync_queue if it doesn't exist.
      // This handles the case where this JS runs before db.js initializes.
      if (!db.objectStoreNames.contains(SW_STORE)) {
        const store = db.createObjectStore(SW_STORE, {
          keyPath: 'id',
          autoIncrement: true
        });
        store.createIndex('synced', 'synced', { unique: false });
        store.createIndex('created_at', 'created_at', { unique: false });
        store.createIndex('dedup', 'dedup_key', { unique: false });
      }
    };
  }

  return new Promise((resolve, reject) => attemptOpen(resolve, reject, 0));
}

// Count pending items in SW queue — uses cache to avoid repeated DB queries
async function countPendingQueue() {
  const cached = _getCachedPending();
  if (cached >= 0) return cached;
  try {
    const db = await getDB();
    const tx = db.transaction(SW_STORE, 'readonly');
    const store = tx.objectStore(SW_STORE);
    const index = store.index('synced');
    return new Promise((resolve) => {
      const req = index.count(IDBKeyRange.only(0));
      req.onsuccess = () => { _setCachedPending(req.result); resolve(req.result); };
      req.onerror = () => resolve(0);
    });
  } catch { return 0; }
}

// Get last sync time for current cloud
function getLastSyncText() {
  const cloudUrl = getCloudUrl();
  if (!cloudUrl) return '';
  const lastSync = getLastSyncForCloud(cloudUrl);
  if (!lastSync) return '';
  const date = new Date(lastSync);
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return 'vừa xong';
  if (diffMins < 60) return diffMins + ' phút trước';
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return diffHours + ' giờ trước';
  return date.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

// Update sync status indicator in header
async function updateSmartStatus() {
  const syncEl = document.getElementById('syncStatus');
  if (!syncEl) return;

  const cloudUrl = getCloudUrl();
  const pending = await countPendingQueue();

  // Offline
  if (!navigator.onLine) {
    if (pending > 0) {
      syncEl.textContent = `⏳ ${pending} chờ đẩy`;
      syncEl.className = 'text-xs text-warning font-medium';
    } else {
      syncEl.textContent = '⚠️ Không kết nối';
      syncEl.className = 'text-xs text-muted';
    }
    return;
  }

  // No cloud URL configured
  if (!cloudUrl) {
    if (pending > 0) {
      syncEl.textContent = `📴 ${pending} chờ đẩy lên server`;
      syncEl.className = 'text-xs text-warning font-medium';
    } else {
      syncEl.textContent = '📴 Không có cloud';
      syncEl.className = 'text-xs text-muted';
    }
    return;
  }

  // Online + cloud configured
  try {
    const res = await fetch(`${cloudUrl}/api/ping`, { cache: 'no-store' });
    if (res.ok) {
      if (pending > 0) {
        syncEl.textContent = `📤 ${pending} chờ đẩy`;
        syncEl.className = 'text-xs text-info font-medium';
      } else {
        const syncText = getLastSyncText();
        syncEl.textContent = syncText ? `✓ ${syncText}` : '✓ Đã đồng bộ';
        syncEl.className = 'text-xs text-success';
      }
    } else {
      throw 'non-ok';
    }
  } catch {
    syncEl.textContent = pending > 0 ? `⏳ ${pending} chờ` : '⚠️ Không kết nối server';
    syncEl.className = 'text-xs text-warning';
  }
}

// Push pending SW queue items to cloud — batched, non-blocking
async function syncQueueToCloud() {
  if (!navigator.onLine) return;

  const cloudUrl      = getCloudUrl();
  const isCloudServer = localStorage.getItem('isCloudServer') === 'true';
  if (isCloudServer) {
    // Cloud-server mode: just clear local queue (no remote to push to)
    try {
      const db = await getDB();
      const tx = db.transaction(SW_STORE, 'readwrite');
      tx.objectStore(SW_STORE).clear();
      _invalidatePending();
    } catch {}
    return;
  }

  // PERFORMANCE: Early return if nothing pending — avoid opening DB
  const pending = await countPendingQueue();
  if (pending === 0) return;

  try {
    const db    = await getDB();
    const tx    = db.transaction(SW_STORE, 'readonly');
    const store = tx.objectStore(SW_STORE);
    const index = store.index('synced');
    const items = await new Promise((res, rej) => {
      const r = index.getAll(IDBKeyRange.only(0));
      r.onsuccess = () => res(r.result);
      r.onerror   = () => rej(r.error);
    });
    if (!items?.length) return;

    // Batch all items in ONE request instead of individual fetches
    // ⚠️ DECISION-01 BP-SYNC-01: gui `sync_id` ON DINH de server dedup.
    //    `item.id` (auto-increment cua IndexedDB) giu nguyen gia tri cho toi
    //    khi item con nam trong queue → moi lan retry gui cung `sync_id`.
    const changes = items.map(item => ({
      sync_id:           `sw-${item.id}`,
      entity:     item.entity || 'unknown',
      entity_id:  item.data?.id || null,
      action:     item.action || (item.method === 'DELETE' ? 'delete' : item.method === 'PUT' ? 'update' : 'create'),
      data:       item.data || {},
      client_updated_at: item.created_at
    }));

    const res = await fetch(`${cloudUrl}/api/sync/push`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ changes, deviceId: getOrCreateDeviceId() })
    });

    if (res.ok) {
      const now = new Date().toISOString();
      setLastSyncForCloud(cloudUrl, now);

      // Chỉ xóa các item ĐÃ được server áp dụng (server trả `applied`).
      // Không xóa toàn bộ queue — nếu có conflict/lỗi thì item đó phải
      // được giữ lại để thử lại, tránh mất dữ liệu offline.
      let appliedIdx = null;
      let hadConflict = false;
      try {
        const data = await res.clone().json();
        if (Array.isArray(data?.applied)) {
          appliedIdx = new Set(data.applied.map(a => a.index));
        }
        // ⚠️ DECISION-01 BP-SYNC-01: item da duoc server apply truoc do
        // (retry) → server bao `duplicates` → phai XOA khoi queue,
        // nguoc lai se retry vo han.
        if (Array.isArray(data?.duplicates)) {
          for (const d of data.duplicates) {
            if (typeof d?.index === 'number') {
              appliedIdx = appliedIdx || new Set();
              appliedIdx.add(d.index);
            }
          }
        }
        hadConflict = Array.isArray(data?.conflicts) && data.conflicts.length > 0;
      } catch { /* ignore */ }

      const toDelete = [];
      items.forEach((item, idx) => {
        if (appliedIdx) {
          if (appliedIdx.has(idx)) toDelete.push(item.id);
        } else if (!hadConflict) {
          toDelete.push(item.id);
        }
      });

      if (toDelete.length) {
        try {
          const db2  = await getDB();
          const tx2  = db2.transaction(SW_STORE, 'readwrite');
          const store2 = tx2.objectStore(SW_STORE);
          for (const id of toDelete) {
            try { store2.delete(id); } catch (e) { /* ignore */ }
          }
        } catch {}
      }

      _invalidatePending();
    }
  } catch {}
}

// Pull data from cloud and soft-refresh data views
async function pullFromCloud() {
  const cloudUrl = getCloudUrl();
  if (!cloudUrl || !navigator.onLine) return;

  const lastSync = getLastSyncForCloud(cloudUrl) || '1970-01-01T00:00:00.000Z';
  try {
    const res = await fetch(`${cloudUrl}/api/sync/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cloudUrl, lastSync, deviceId: getOrCreateDeviceId() }),
      cache: 'no-store'
    });
    if (res.ok) {
      const data = await res.json();
      if (data.changes && Object.keys(data.changes).length > 0) {
        setLastSyncForCloud(cloudUrl, data.serverTime);
        if (window.BeerStore && typeof window.BeerStore.invalidateAndRefresh === 'function') {
          await window.BeerStore.invalidateAndRefresh('sync:pull');
        }
        window.dispatchEvent(new CustomEvent('data:mutated', {
          detail: { entity: 'sync', source: 'pullFromCloud', at: Date.now() }
        }));
      } else {
        setLastSyncForCloud(cloudUrl, data.serverTime || new Date().toISOString());
      }
    }
  } catch (e) { /* silent */ }
}

// First sync: full pull from cloud (no push, no conflict risk)
async function doFirstSync(cloudUrl) {
  try {
    const res = await fetch(`${cloudUrl}/api/sync/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cloudUrl,
        lastSync: '1970-01-01T00:00:00.000Z',
        deviceId: getOrCreateDeviceId(),
        firstSync: true
      })
    });
    if (res.ok) {
      const data = await res.json();
      setLastSyncForCloud(cloudUrl, data.serverTime || new Date().toISOString());
      showToast('✅ Đã đồng bộ ' + Object.keys(data.changes || {}).length + ' bảng dữ liệu!', 'success');
    }
  } catch (e) { /* silent */ }
}

// Sync now — runs via requestIdleCallback so it NEVER blocks user interaction
async function syncNow() {
  if (!navigator.onLine) {
    showToast('Không có mạng — đang chờ đẩy khi kết nối', 'info');
    return;
  }
  const cloudUrl = getCloudUrl();
  if (!cloudUrl) return;

  const pending    = await countPendingQueue();
  const isFirstSync = !hasSyncedWithCloud(cloudUrl);

  if (isFirstSync) {
    await doFirstSync(cloudUrl);
  }

  if (pending > 0) {
    showToast(`Đang đẩy ${pending} thay đổi...`, 'info');
    await syncQueueToCloud();
  }

  if (!isFirstSync) {
    await pullFromCloud();
  }
  await updateSmartStatus();
}

// Manual sync button handler — call this from UI
window.syncNow = syncNow;

// Refresh cloud tab in dashboard settings modal — uses cached DOM refs
async function refreshCloudTab() {
  const statusEl = document.getElementById('cloudStatusText');
  const input = document.getElementById('cloudUrlInput');
  if (!statusEl) return;

  const cloudUrl = getCloudUrl();
  const pending = await countPendingQueue();
  const reachable = navigator.onLine && cloudUrl ? await isCloudReachable(cloudUrl) : false;
  const status = reachable ? '🟢' : '🔴';
  const cls = reachable ? 'text-success' : 'text-danger';
  const label = !cloudUrl ? 'Chưa có Cloud' : reachable ? 'Đã kết nối Cloud' : 'Không kết nối được Cloud';
  statusEl.innerHTML = `${status} <span class="${cls}"><strong>${label}</strong></span>`
    + (pending > 0 ? ` <span class="text-warning">(${pending} chờ đẩy)</span>` : '')
    + (cloudUrl ? `<br><span class="text-xs text-muted">${escHtmlCloud(cloudUrl)}</span>` : '');
  if (input) input.value = cloudUrl;
}

window.becomeCloud = becomeCloud;
window.scanForCloud = scanForCloud;
window.checkDevice = checkDevice;
window.saveCloudUrl = saveCloudUrl;
window.refreshCloudTab = refreshCloudTab;
window.getCloudUrl = getCloudUrl;
window.syncQueueToCloud = syncQueueToCloud;
window.refreshDeadLetterUI = refreshDeadLetterUI;
window.retryDeadLetterFromUI = retryDeadLetterFromUI;
window.pullFromCloud = pullFromCloud;
window.doFirstSync = doFirstSync;
window.hasSyncedWithCloud = hasSyncedWithCloud;
window.getOrCreateDeviceId = getOrCreateDeviceId;

// Download database backup
function downloadBackup() {
  window.location.href = '/api/backup';
}
window.downloadBackup = downloadBackup;

// Listen for SW messages — only call updateSmartStatus, no console spam
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', async event => {
    if (event.data?.type === 'SYNC_COMPLETE' || event.data?.type === 'SYNC_QUEUED') {
      await updateSmartStatus();
      if (event.data?.type === 'SYNC_COMPLETE') showToast('Đã đồng bộ!', 'success');
    }
  });
}

// ─── Sync trigger — debounced so rapid events don't pile up ───────────────────

let _pendingSync = false;
let _syncTimer = null;

/** Call this when you want to sync — it debounces to avoid hammering */
function _scheduleSync(immediate = false) {
  if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
  const delay = immediate ? 0 : 3000; // 3s debounce for auto, immediate for manual
  _syncTimer = setTimeout(() => {
    _syncTimer = null;
    if (!navigator.onLine) return;
    _requestIdle(() => _doBackgroundSync());
  }, delay);
}

async function _doBackgroundSync() {
  if (_pendingSync) return;
  _pendingSync = true;
  try {
    await syncQueueToCloud();
    const cloudUrl = getCloudUrl();
    if (cloudUrl && hasSyncedWithCloud(cloudUrl)) {
      await pullFromCloud();
    }
  } catch {}
  _pendingSync = false;
}

// Online event — non-blocking sync via requestIdleCallback
window.addEventListener('online', () => {
  _scheduleSync(false);
  updateSmartStatus();
});

// Offline event — update indicator only (no sync needed)
window.addEventListener('offline', () => {
  updateSmartStatus();
});

// Auto-sync every 60 seconds — never blocks UI
// PERFORMANCE: Store interval ID so it can be cleared on unload
let _autoSyncIntervalId = null;

function _startAutoSync() {
  if (_autoSyncIntervalId) clearInterval(_autoSyncIntervalId);
  _autoSyncIntervalId = setInterval(() => {
    if (navigator.onLine) _scheduleSync(false);
    updateSmartStatus();
  }, 60000);
}

_startAutoSync();

// PERFORMANCE: Clear interval on page hide — prevents memory leak
// Using 'pagehide' instead of 'unload' for better browser compatibility
// and to avoid Permissions Policy violations in modern browsers
window.addEventListener('pagehide', (event) => {
  if (_autoSyncIntervalId) { clearInterval(_autoSyncIntervalId); _autoSyncIntervalId = null; }
});

// Initial status check — uses requestIdleCallback so it doesn't delay page interaction
setTimeout(async () => {
  const cloudUrl = getCloudUrl();
  if (cloudUrl) syncCloudUrlToSW(cloudUrl);
  await updateSmartStatus();
  if (navigator.onLine && cloudUrl) {
    const isFirst = !hasSyncedWithCloud(cloudUrl);
    if (isFirst) {
      await doFirstSync(cloudUrl);
    } else {
      // Defer background sync so page can render first
      _requestIdle(() => _scheduleSync(true), { timeout: 5000 });
    }
  }
}, 2000);
