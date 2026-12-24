/* ═══════════════════════════════════════════════════════════════════════════
   SYSTEM HEALTH — Trung tâm đối soát & báo cáo CHỈ ĐỌC (ADMIN)
   ═══════════════════════════════════════════════════════════════════════════
   Mọi số liệu ở trang này chỉ SELECT / đọc file. Không sửa, không xoá,
   không migration. 60 đơn thiếu sale_items & 97 job mồ côi được coi là
   dữ liệu đúng → chỉ hiển thị để đối soát.

   Tab:
     0. Tổng quan vận hành     (chỉ đọc)
     1. Đối soát dữ liệu treo  (Mục 1)
     4. Dead-letter đồng bộ    (Mục 4)
     5. Toàn vẹn bản backup    (Mục 5)
     6. Finding bảo mật        (Mục 6)
     7. Chấm công & lương tài xế (Mục 7)
     8. Nhập–xuất–tồn          (Mục 8)
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var state = {
    tab: 'overview',
    overview: null,
    orphans: null,
    backup: null,
    security: null,
    payroll: null,
    stock: null,
    deadLetter: null,
    deadLetterLoading: false,
    busy: false,
  };

  function esc(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function money(n) {
    return new Intl.NumberFormat('vi-VN').format(Number(n) || 0) + ' đ';
  }

  function num(n) {
    return new Intl.NumberFormat('vi-VN').format(Number(n) || 0);
  }

  function today() {
    var d = new Date();
    var vn = new Date(d.getTime() + 7 * 3600000);
    return vn.getUTCFullYear() + '-' + String(vn.getUTCMonth() + 1).padStart(2, '0') + '-' + String(vn.getUTCDate()).padStart(2, '0');
  }

  function monthNow() {
    return today().slice(0, 7);
  }

  async function api(url, opts) {
    var res = await authFetch(url, Object.assign({ cache: 'no-store' }, opts || {}));
    var data = await res.json().catch(function () { return null; });
    if (!res.ok || !data || data.success === false) {
      throw new Error((data && data.error) || 'HTTP ' + res.status);
    }
    return data;
  }

  function statusPill(text, tone) {
    return '<span class="ds-status ds-status--' + tone + '">' + esc(text) + '</span>';
  }

  function kpi(label, value, tone) {
    return '<div class="sh-kpi"><div class="sh-kpi__label">' + esc(label) + '</div>' +
      '<div class="sh-kpi__value ds-num' + (tone ? ' ds-status--' + tone : '') + '">' + esc(value) + '</div></div>';
  }

  function sectionTitle(title, desc) {
    return '<div class="sh-section-head"><h2>' + esc(title) + '</h2><p>' + esc(desc) + '</p></div>';
  }

  function emptyBox(msg) {
    return '<div class="sh-empty">' + esc(msg) + '</div>';
  }

  function errorBox(msg) {
    return '<div class="sh-alert sh-alert--danger">' + esc(msg) + '</div>';
  }

  function readonlyBanner() {
    return '<div class="sh-alert sh-alert--info">' +
      '<strong>Chỉ đọc — không thay đổi dữ liệu.</strong> ' +
      'Các bản ghi lịch sử đang được coi là đúng; trang này chỉ liệt kê để đối soát, không sửa / không xoá / không migration.' +
      '</div>';
  }

  // ── TAB 0: Tổng quan vận hành ────────────────────────────────────────────
  async function loadOverview() {
    state.busy = true;
    render();
    try {
      state.overview = await api('/api/health-reports/operations-overview');
    } catch (e) {
      state.overview = { error: e.message };
    } finally {
      state.busy = false;
      render();
    }
  }

  function renderOverview() {
    var d = state.overview;
    var body = sectionTitle('Tổng quan vận hành', 'Một cái nhìn nhanh hôm nay — chỉ đọc, không thay đổi dữ liệu') +
      readonlyBanner();
    if (!d) return body + emptyBox('Đang tải…');
    if (d.error) return body + errorBox(d.error);

    var s = d.services || {};
    var sales = d.sales || {};
    var payments = d.payments || {};
    var notif = d.notifications || {};
    var sync = d.sync || {};
    var backup = d.backup || {};
    var attention = d.attention || [];

    body += '<div class="sh-kpi-grid">' +
      kpi('Đơn bán hôm nay', num(sales.salesToday), 'info') +
      kpi('Phiếu giao chưa đối soát', num(sales.deliveriesUnreconciled), sales.deliveriesUnreconciled > 0 ? 'warn' : 'ok') +
      kpi('Sepay chờ duyệt tay', num(payments.sepayManual), payments.sepayManual > 0 ? 'warn' : 'ok') +
      kpi('Tiền mặt thu hôm nay', payments.cashCollected == null ? '—' : money(payments.cashCollected), '') +
      kpi('Job báo lỗi', num(notif.failed), notif.failed > 0 ? 'danger' : 'ok') +
      kpi('Sync chờ xử lý', num(sync.pending), sync.pending > 0 ? 'warn' : 'ok') +
      '</div>';

    body += '<div class="sh-grid-2">' +
      '<div class="sh-card"><h3>Dịch vụ</h3><table class="sh-table"><tbody>' +
        '<tr><th>BeerPOS</th><td>' + statusPill((s.app && s.app.statusText) || '—', 'ok') + '</td></tr>' +
        '<tr><th>BeerZaloHub</th><td>' + statusPill((s.beerZaloHub && s.beerZaloHub.statusText) || 'Không rõ',
          s.beerZaloHub && s.beerZaloHub.status === 'ok' ? 'ok' : 'warn') +
          ((s.beerZaloHub && s.beerZaloHub.detail) ? '<div class="sh-hint">' + esc(s.beerZaloHub.detail) + '</div>' : '') +
        '</td></tr>' +
        '<tr><th>Backup gần nhất</th><td>' + statusPill(backup.statusText || '—',
          backup.status === 'ok' ? 'ok' : backup.status === 'danger' ? 'danger' : 'warn') +
          (backup.name ? '<div class="sh-hint ds-num">' + esc(backup.name) + '</div>' : '') +
        '</td></tr>' +
      '</tbody></table></div>' +
      '<div class="sh-card"><h3>Lưu lượng hôm nay (' + esc(d.date) + ')</h3><table class="sh-table"><tbody>' +
        '<tr><th>Đơn bán</th><td class="num ds-num">' + num(sales.salesToday) + '</td></tr>' +
        '<tr><th>Phiếu giao chờ</th><td class="num ds-num">' + num(sales.deliveriesPending) + '</td></tr>' +
        '<tr><th>Job thông báo chờ</th><td class="num ds-num">' + num(notif.pending) + '</td></tr>' +
        '<tr><th>Job thông báo lỗi</th><td class="num ds-num">' + num(notif.failed) + '</td></tr>' +
      '</tbody></table></div></div>';

    body += '<div class="sh-card"><h3>Việc cần chú ý (' + num(attention.length) + ')</h3>' +
      (attention.length
        ? '<div class="sh-table-wrap"><table class="sh-table"><thead><tr>' +
          '<th>Mức</th><th>Vấn đề</th><th>Chi tiết</th><th></th></tr></thead><tbody>' +
          attention.map(function (a) {
            return '<tr><td>' + statusPill(a.level === 'danger' ? 'Cao' : 'Chú ý', a.level) + '</td>' +
              '<td>' + esc(a.title) + '</td>' +
              '<td class="sh-hint">' + esc(a.detail) + '</td>' +
              '<td><button type="button" class="btn btn-secondary" data-sh-goto="' + esc(a.tab) + '">' +
                esc(a.label) + '</button></td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyBox('Không có mục nào cần chú ý.')) +
      '</div>';
    return body;
  }

  // ── TAB 1: Đối soát dữ liệu treo ────────────────────────────────────────
  async function loadOrphans() {
    var from = (document.getElementById('shOrphanFrom') || {}).value || '';
    var to = (document.getElementById('shOrphanTo') || {}).value || '';
    var qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    state.busy = true;
    render();
    try {
      state.orphans = await api('/api/health-reports/orphans?' + qs.toString());
    } catch (e) {
      state.orphans = { error: e.message };
    } finally {
      state.busy = false;
      render();
    }
  }

  function renderOrphans() {
    var d = state.orphans;
    var filters =
      '<div class="sh-filters">' +
        '<label>Từ ngày <input type="date" id="shOrphanFrom" value="' + esc((d && d.filters && d.filters.from) || '') + '"></label>' +
        '<label>Đến ngày <input type="date" id="shOrphanTo" value="' + esc((d && d.filters && d.filters.to) || '') + '"></label>' +
        '<button type="button" class="btn btn-primary" id="shOrphanApply">Áp dụng</button>' +
      '</div>';

    if (!d) return sectionTitle('Đối soát dữ liệu treo', 'Đơn thiếu sale_items & job thông báo mồ côi') + filters + emptyBox('Đang tải…');
    if (d.error) return sectionTitle('Đối soát dữ liệu treo', '') + filters + errorBox(d.error);

    var s = d.missingSaleItems;
    var j = d.orphanDebtNotificationJobs;
    var html = sectionTitle('Đối soát dữ liệu treo', 'Chỉ đọc — nguyên nhân chưa rõ, chưa quyết định xử lý') +
      readonlyBanner() + filters +
      '<div class="sh-kpi-grid">' +
        kpi('Đơn type=sale thiếu sale_items', num(s.total), 'warn') +
        kpi('Job mồ côi (mất debt_transactions)', num(j.total), 'warn') +
        kpi('Tháng phát sinh đơn thiếu', num((s.byMonth || []).length), 'info') +
      '</div>';

    html += '<div class="sh-grid-2">' +
      '<div class="sh-card"><h3>Đơn thiếu dòng hàng theo tháng</h3>' +
        ((s.byMonth || []).length
          ? '<table class="sh-table"><thead><tr><th>Tháng</th><th class="num">Số đơn</th></tr></thead><tbody>' +
            s.byMonth.map(function (r) {
              return '<tr><td class="ds-num">' + esc(r.month) + '</td><td class="num ds-num">' + num(r.cnt) + '</td></tr>';
            }).join('') + '</tbody></table>'
          : emptyBox('Không có dữ liệu trong khoảng ngày đã chọn.')) +
      '</div>' +
      '<div class="sh-card"><h3>Job mồ côi theo trạng thái</h3>' +
        ((j.byStatus || []).length
          ? '<table class="sh-table"><thead><tr><th>Trạng thái</th><th class="num">Số job</th></tr></thead><tbody>' +
            j.byStatus.map(function (r) {
              return '<tr><td>' + esc(r.status || '—') + '</td><td class="num ds-num">' + num(r.cnt) + '</td></tr>';
            }).join('') + '</tbody></table>'
          : emptyBox('Không có job mồ côi trong khoảng ngày đã chọn.')) +
      '</div></div>';

    html += '<div class="sh-card"><h3>Danh sách đơn thiếu sale_items (' + num(s.total) + ')</h3>' +
      '<div class="sh-hint">Hiển thị tối đa 100 dòng mới nhất · chỉ đọc, không có nút sửa / xoá.</div>' +
      ((s.rows || []).length
        ? '<div class="sh-table-wrap"><table class="sh-table"><thead><tr>' +
          '<th>ID</th><th>Ngày</th><th>Khách hàng</th><th class="num">Tổng tiền</th><th class="num">Giao vỏ</th><th>Ghi chú</th>' +
          '</tr></thead><tbody>' +
          s.rows.map(function (r) {
            return '<tr><td class="ds-num">#' + esc(r.id) + '</td><td class="ds-num">' + esc(String(r.date || '').slice(0, 10)) + '</td>' +
              '<td>' + esc(r.customer_name || 'Khách lẻ') + '</td>' +
              '<td class="num ds-num">' + money(r.total) + '</td>' +
              '<td class="num ds-num">' + num(r.deliver_kegs) + '</td>' +
              '<td class="sh-ellipsis" title="' + esc(r.note || '') + '">' + esc(r.note || '—') + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyBox('Không có dòng trong khoảng ngày đã chọn.')) +
      '</div>';

    html += '<div class="sh-card"><h3>Danh sách job mồ côi (' + num(j.total) + ')</h3>' +
      '<div class="sh-hint">transaction_id trỏ tới debt_transactions không còn tồn tại · chỉ đọc.</div>' +
      ((j.rows || []).length
        ? '<div class="sh-table-wrap"><table class="sh-table"><thead><tr>' +
          '<th>Job</th><th>Transaction</th><th>Khách</th><th>Trạng thái</th><th class="num">Số lần</th><th>Ngày tạo</th>' +
          '</tr></thead><tbody>' +
          j.rows.map(function (r) {
            return '<tr><td class="ds-num">#' + esc(r.id) + '</td><td class="ds-num">#' + esc(r.transaction_id) + '</td>' +
              '<td>' + esc(r.customer_name || ('KH #' + (r.customer_id || '?'))) + '</td>' +
              '<td>' + statusPill(r.status || '—', r.status === 'sent' ? 'ok' : r.status === 'failed' ? 'danger' : 'warn') + '</td>' +
              '<td class="num ds-num">' + num(r.attempts) + '</td>' +
              '<td class="ds-num">' + esc(String(r.created_at || '').slice(0, 16)) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyBox('Không có job mồ côi trong khoảng ngày đã chọn.')) +
      '</div>';
    return html;
  }

  // ── TAB 4: Dead-letter đồng bộ offline ───────────────────────────────────
  function renderDeadLetter() {
    var html = sectionTitle('Dead-letter / retry đồng bộ offline', 'Hàng đợi thay đổi thất bại trên thiết bị (IndexedDB / Service Worker)') +
      '<div class="sh-card">' +
        '<h3>Nhật ký thất bại trên trình duyệt này</h3>' +
        '<p class="sh-hint">Mỗi thiết bị lưu queue offline riêng trong IndexedDB (item <code>synced = 2</code>). ' +
        'Admin không đọc được queue của máy khác từ server; muốn xem chi tiết trên máy nào, mở <strong>Cài đặt ☁️ Cloud</strong> trên máy đó.</p>' +
        '<div id="shDeadLetterBox" class="sh-deadbox">' +
          (state.deadLetterLoading ? 'Đang đọc hàng đợi trên máy này…' : emptyBox('Chưa tải. Nhấn "Kiểm tra máy này".')) +
        '</div>' +
        '<div class="sh-btn-row">' +
          '<button type="button" class="btn btn-primary" id="shDeadCheck">Kiểm tra máy này</button>' +
          '<button type="button" class="btn btn-secondary" id="shDeadRetry">Thử lại có kiểm soát</button>' +
        '</div>' +
        '<div id="shDeadResult" class="sh-hint"></div>' +
      '</div>' +
      '<div class="sh-card"><h3>Chẩn đoán server</h3>' +
        '<div class="sh-hint">Đối chiếu thêm bảng <code>sync_queue</code> phía server (chỉ đọc):</div>' +
        '<div id="shServerSyncStatus" class="sh-hint">Đang tải…</div>' +
      '</div>';
    return html;
  }

  async function askSW(type, timeoutMs) {
    return new Promise(function (resolve) {
      if (!navigator.serviceWorker || !navigator.serviceWorker.controller) { resolve(null); return; }
      var channel = new MessageChannel();
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve(null); } }, timeoutMs || 15000);
      channel.port1.onmessage = function (e) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(e.data);
      };
      navigator.serviceWorker.controller.postMessage({ type: type }, [channel.port2]);
    });
  }

  function renderDeadSummary(summary) {
    var box = document.getElementById('shDeadLetterBox');
    if (!box) return;
    if (!summary) {
      box.innerHTML = emptyBox('Không liên lạc được Service Worker trên máy này (có thể chưa cài PWA).');
      return;
    }
    var items = summary.deadItems || [];
    box.innerHTML =
      '<div class="sh-kpi-grid">' +
        kpi('Chờ đẩy (pending)', num(summary.pending), 'info') +
        kpi('Dead-letter (synced=2)', num(summary.dead), summary.dead > 0 ? 'danger' : 'ok') +
        kpi('Đã đồng bộ', num(summary.synced), 'ok') +
      '</div>' +
      (items.length
        ? '<div class="sh-table-wrap"><table class="sh-table"><thead><tr>' +
          '<th>Đối tượng</th><th>Hành động</th><th>Mã đơn</th><th class="num">Retry</th><th>Lỗi gần nhất</th><th>Dead-letter lúc</th>' +
          '</tr></thead><tbody>' +
          items.map(function (d) {
            return '<tr><td>' + esc(d.entity) + '</td><td>' + esc(d.action) + '</td>' +
              '<td class="ds-num">' + (d.saleId != null ? '#' + esc(d.saleId) : '—') + '</td>' +
              '<td class="num ds-num">' + num(d.retryCount) + '</td>' +
              '<td class="sh-ellipsis" title="' + esc(d.lastError || '') + '">' + esc(d.lastError || '—') + '</td>' +
              '<td class="ds-num">' + esc(String(d.deadLetterAt || '').slice(0, 16)) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyBox('Không có mục dead-letter trên máy này.'));
  }

  async function checkDeadLetter() {
    state.deadLetterLoading = true;
    var box = document.getElementById('shDeadLetterBox');
    if (box) box.innerHTML = emptyBox('Đang đọc hàng đợi trên máy này…');
    var summary = await askSW('GET_SYNC_QUEUE_STATUS');
    state.deadLetter = summary;
    state.deadLetterLoading = false;
    renderDeadSummary(summary);
    try {
      var s = await api('/api/sync/status');
      var el = document.getElementById('shServerSyncStatus');
      if (el) {
        el.innerHTML = 'Server đang có <strong class="ds-num">' + num(s.pending) + '</strong> mục chờ xử lý, ' +
          'đã xử lý <strong class="ds-num">' + num(s.syncedTotal) + '</strong>. Cập nhật gần nhất: ' +
          esc(s.lastSync || '—');
      }
    } catch (e) {
      var el2 = document.getElementById('shServerSyncStatus');
      if (el2) el2.textContent = 'Không đọc được /api/sync/status: ' + e.message;
    }
  }

  async function retryDeadLetter() {
    var resultEl = document.getElementById('shDeadResult');
    var btn = document.getElementById('shDeadRetry');
    if (btn) { btn.disabled = true; }
    if (resultEl) resultEl.textContent = 'Đang phát lệnh thử lại…';
    try {
      var result = await askSW('RETRY_DEAD_LETTER', 60000);
      if (!result) {
        if (resultEl) resultEl.textContent = 'Không nhận được phản hồi từ Service Worker.';
      } else if (result.ok) {
        if (resultEl) resultEl.textContent = result.moved > 0
          ? 'Đã đưa ' + result.moved + ' mục thất bại vào hàng đợi thử lại. Còn thất bại: ' + (result.remaining ?? 0) + '.'
          : 'Không có mục thất bại để thử lại.';
      } else {
        if (resultEl) resultEl.textContent = 'Thử lại thất bại: ' + (result.error || 'không rõ lỗi');
      }
      await checkDeadLetter();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ── TAB 5: Toàn vẹn bản backup ───────────────────────────────────────────
  async function loadBackup(file) {
    state.busy = true;
    render();
    try {
      state.backup = await api('/api/health-reports/backup-integrity' + (file ? '?file=' + encodeURIComponent(file) : ''));
    } catch (e) {
      state.backup = { error: e.message };
    } finally {
      state.busy = false;
      render();
    }
  }

  function renderBackup() {
    var d = state.backup;
    var body = sectionTitle('Toàn vẹn bản sao lưu', 'Đối chiếu SHA-256 sidecar, cấu trúc SQLite, kích thước & ngày tạo') +
      readonlyBanner();
    if (!d) return body + emptyBox('Đang tải…');
    if (d.error) return body + errorBox(d.error);
    if (!d.hasBackup) return body + emptyBox(d.message || 'Chưa có bản backup.');
    var b = d.latest;
    var tone = b.status === 'ok' ? 'ok' : b.status === 'warn' ? 'warn' : 'danger';

    body += '<div class="sh-kpi-grid">' +
      kpi('Trạng thái', b.statusText, tone) +
      kpi('Kích thước', b.sizeLabel, '') +
      kpi('Số bảng SQLite', num(b.tableCount || 0), '') +
      '</div>';

    body += '<div class="sh-card"><h3>Bản backup gần nhất</h3>' +
      '<table class="sh-table"><tbody>' +
        '<tr><th>Tên file</th><td class="ds-num">' + esc(b.name) + '</td></tr>' +
        '<tr><th>Sửa đổi lúc</th><td class="ds-num">' + esc(String(b.modifiedAt).slice(0, 19).replace('T', ' ')) + '</td></tr>' +
        '<tr><th>Sidecar SHA-256</th><td class="ds-num">' + esc(b.sidecar || 'Không có') + '</td></tr>' +
        '<tr><th>Đối chiếu hash</th><td>' + statusPill(
          b.sidecarHashMatch === true ? 'Khớp' : b.sidecarHashMatch === false ? 'KHÔNG KHỚP' : 'Không có sidecar',
          b.sidecarHashMatch === true ? 'ok' : b.sidecarHashMatch === false ? 'danger' : 'warn'
        ) + '</td></tr>' +
        '<tr><th>PRAGMA integrity_check</th><td>' + statusPill(
          b.sqliteCheck && b.sqliteCheck.ok ? 'OK' : 'Lỗi',
          b.sqliteCheck && b.sqliteCheck.ok ? 'ok' : 'danger'
        ) + (b.sqliteCheck && b.sqliteCheck.reason ? ' <span class="sh-hint">' + esc(b.sqliteCheck.reason) + '</span>' : '') + '</td></tr>' +
        '<tr><th>SHA-256 thực tế</th><td class="sh-mono">' + esc(b.actualHash || '') + '</td></tr>' +
      '</tbody></table></div>';

    if ((d.availableFiles || []).length > 1) {
      body += '<div class="sh-card"><h3>Chọn bản khác để kiểm tra</h3><div class="sh-btn-row">' +
        d.availableFiles.slice(0, 8).map(function (f) {
          return '<button type="button" class="btn btn-secondary btn-sm" data-sh-backup="' + esc(f) + '">' + esc(f) + '</button>';
        }).join('') + '</div></div>';
    }
    return body;
  }

  // ── TAB 6: Finding bảo mật ───────────────────────────────────────────────
  async function loadSecurity() {
    state.busy = true;
    render();
    try {
      state.security = await api('/api/health-reports/security-status');
    } catch (e) {
      state.security = { error: e.message };
    } finally {
      state.busy = false;
      render();
    }
  }

  function renderSecurity() {
    var d = state.security;
    var body = sectionTitle('Trạng thái finding bảo mật', 'Chỉ đọc — không tự áp Nginx, không đổi CSP, không rotate secret') +
      readonlyBanner();
    if (!d) return body + emptyBox('Đang tải…');
    if (d.error) return body + errorBox(d.error);
    body += '<div class="sh-kpi-grid">' +
      kpi('Finding còn OPEN', num(d.openCount), d.openCount > 0 ? 'warn' : 'ok') +
      kpi('Tổng finding theo dõi', num((d.findings || []).length), 'info') +
      '</div><div class="sh-card"><table class="sh-table"><thead><tr>' +
      '<th>Mã</th><th>Finding</th><th>Mức</th><th>Trạng thái</th><th>Bằng chứng &amp; bước tiếp theo</th>' +
      '</tr></thead><tbody>' +
      (d.findings || []).map(function (f) {
        return '<tr><td class="ds-num">' + esc(f.id) + '</td><td>' + esc(f.title) + '</td>' +
          '<td>' + esc(f.severity) + '</td>' +
          '<td>' + statusPill(f.status, f.status === 'CLOSED' ? 'ok' : 'warn') + '</td>' +
          '<td><div>' + esc(f.evidence) + '</div><div class="sh-hint">' + esc(f.nextStep) + '</div></td></tr>';
      }).join('') + '</tbody></table></div>';
    return body;
  }

  // ── TAB 7: Chấm công / tạm ứng / tiền mặt / lương ────────────────────────
  async function loadPayroll() {
    var month = (document.getElementById('shPayrollMonth') || {}).value || monthNow();
    var date = (document.getElementById('shPayrollDate') || {}).value || today();
    state.busy = true;
    render();
    try {
      state.payroll = await api('/api/health-reports/driver-payroll?year=' + month.slice(0, 4) +
        '&month=' + Number(month.slice(5, 7)) + '&date=' + date);
    } catch (e) {
      state.payroll = { error: e.message };
    } finally {
      state.busy = false;
      render();
    }
  }

  function renderPayroll() {
    var d = state.payroll;
    var month = (d && d.period && d.period.monthStr) || monthNow();
    var date = (d && d.period && d.period.date) || today();
    var body = sectionTitle('Chấm công · Tạm ứng · Tiền mặt · Lương dự kiến',
      'Tổng hợp từ dữ liệu hiện có — chỉ đọc, không ghi nhận lương / không đổi chấm công') +
      '<div class="sh-filters">' +
        '<label>Kỳ lương <input type="month" id="shPayrollMonth" value="' + esc(month) + '"></label>' +
        '<label>Ngày thu tiền <input type="date" id="shPayrollDate" value="' + esc(date) + '"></label>' +
        '<button type="button" class="btn btn-primary" id="shPayrollApply">Xem báo cáo</button>' +
      '</div>';
    if (!d) return body + emptyBox('Đang tải…');
    if (d.error) return body + errorBox(d.error);
    var t = d.totals || {};
    body += '<div class="sh-kpi-grid">' +
      kpi('Tổng lương gộp', money(t.grossTotal), '') +
      kpi('Tổng tạm ứng', money(t.advanceTotal), 'warn') +
      kpi('Lương dự kiến còn nhận', money(t.netEstimate), 'ok') +
      kpi('Tiền mặt thu ngày ' + date, money(t.cashCollected), 'info') +
      '</div>';
    body += '<div class="sh-card"><div class="sh-table-wrap"><table class="sh-table"><thead><tr>' +
      '<th>Tài xế</th><th class="num">Ngày công</th><th class="num">Lương gộp</th>' +
      '<th class="num">Tạm ứng</th><th class="num">Dự kiến nhận</th>' +
      '<th class="num">Tiền mặt ngày</th><th class="num">Vỏ thu ngày</th><th>Trạng thái</th>' +
      '</tr></thead><tbody>' +
      ((d.rows || []).map(function (r) {
        return '<tr><td>' + esc(r.fullName) + '<div class="sh-hint">@' + esc(r.username) + '</div></td>' +
          '<td class="num ds-num">' + num(r.attendanceCount) + '/' + num(r.standardWorkDays) + '</td>' +
          '<td class="num ds-num">' + money(r.grossTotal) + '</td>' +
          '<td class="num ds-num">' + money(r.advanceTotal) + '</td>' +
          '<td class="num ds-num">' + money(r.netEstimate) + '</td>' +
          '<td class="num ds-num">' + money(r.cashCollected) + '</td>' +
          '<td class="num ds-num">' + num(r.kegsCollected) + '</td>' +
          '<td>' + statusPill(r.salaryStatus === 'paid' ? 'Đã trả' : 'Nháp', r.salaryStatus === 'paid' ? 'ok' : 'warn') + '</td></tr>';
      }).join('') || '<tr><td colspan="8">' + emptyBox('Chưa có hồ sơ tài xế.') + '</td></tr>') +
      '</tbody></table></div></div>';
    return body;
  }

  // ── TAB 8: Đối chiếu nhập–xuất–tồn ──────────────────────────────────────
  async function loadStock() {
    var from = (document.getElementById('shStockFrom') || {}).value || today();
    var to = (document.getElementById('shStockTo') || {}).value || from;
    state.busy = true;
    render();
    try {
      state.stock = await api('/api/health-reports/stock-balance?from=' + from + '&to=' + to);
    } catch (e) {
      state.stock = { error: e.message };
    } finally {
      state.busy = false;
      render();
    }
  }

  function renderStock() {
    var d = state.stock;
    var from = (d && d.period && d.period.from) || today();
    var to = (d && d.period && d.period.to) || from;
    var body = sectionTitle('Đối chiếu nhập–xuất–tồn bia & vỏ', 'Tồn đầu + Nhập − Xuất ± Điều chỉnh = Tồn cuối (chỉ đọc)') +
      '<div class="sh-filters">' +
        '<label>Từ ngày <input type="date" id="shStockFrom" value="' + esc(from) + '"></label>' +
        '<label>Đến ngày <input type="date" id="shStockTo" value="' + esc(to) + '"></label>' +
        '<button type="button" class="btn btn-primary" id="shStockApply">Đối chiếu</button>' +
      '</div>';
    if (!d) return body + emptyBox('Đang tải…');
    if (d.error) return body + errorBox(d.error);
    var t = d.summary || {};
    body += '<div class="sh-kpi-grid">' +
      kpi('Tồn đầu', num(t.opening), '') +
      kpi('Nhập trong kỳ', num(t.imported), 'ok') +
      kpi('Xuất trong kỳ', num(t.exported), 'warn') +
      kpi('Tồn cuối', num(t.closing), 'info') +
      '</div><div class="sh-hint">' + esc(d.note || '') + '</div>';

    body += '<div class="sh-card"><div class="sh-table-wrap"><table class="sh-table"><thead><tr>' +
      '<th>Sản phẩm</th><th>Loại</th><th class="num">Tồn đầu</th><th class="num">Nhập</th>' +
      '<th class="num">Xuất</th><th class="num">Điều chỉnh</th><th class="num">Tồn cuối</th><th class="num">Tồn hiện tại</th>' +
      '</tr></thead><tbody>' +
      ((d.rows || []).map(function (r) {
        return '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.type || '—') + '</td>' +
          '<td class="num ds-num">' + num(r.opening) + '</td>' +
          '<td class="num ds-num">' + num(r.imported) + '</td>' +
          '<td class="num ds-num">' + num(r.exported) + '</td>' +
          '<td class="num ds-num">' + num(r.adjusted) + '</td>' +
          '<td class="num ds-num">' + num(r.closing) + '</td>' +
          '<td class="num ds-num">' + num(r.currentStock) + '</td></tr>';
      }).join('') || '<tr><td colspan="8">' + emptyBox('Không có sản phẩm.') + '</td></tr>') +
      '</tbody></table></div></div>';

    var keg = d.keg || {};
    body += '<div class="sh-card"><h3>Vỏ theo nhật ký giao dịch (' + esc(from) + ' → ' + esc(to) + ')</h3>' +
      ((keg.movements || []).length
        ? '<table class="sh-table"><thead><tr><th>Loại</th><th class="num">Số lượng</th><th class="num">Số phiếu</th></tr></thead><tbody>' +
          keg.movements.map(function (m) {
            return '<tr><td>' + esc(m.type) + '</td><td class="num ds-num">' + num(m.qty) + '</td><td class="num ds-num">' + num(m.cnt) + '</td></tr>';
          }).join('') + '</tbody></table>'
        : emptyBox('Không có biến động vỏ trong khoảng này.')) +
      (keg.currentStats
        ? '<div class="sh-hint">Tồn vỏ hiện tại: ' + num(keg.currentStats.inventory) +
          ' · Vỏ rỗng đã thu: ' + num(keg.currentStats.empty_collected) +
          ' · Khách đang giữ: ' + num(keg.currentStats.customer_holding) + '</div>'
        : '') +
      '</div>';
    return body;
  }

  function bindTabEvents() {
    var tabs = document.querySelectorAll('[data-sh-tab]');
    tabs.forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.tab = btn.getAttribute('data-sh-tab');
        render();
        loadTab(state.tab);
      });
    });
  }

  function loadTab(tab) {
    if (tab === 'overview') return loadOverview();
    if (tab === 'orphans') return loadOrphans();
    if (tab === 'backup') return loadBackup();
    if (tab === 'security') return loadSecurity();
    if (tab === 'payroll') return loadPayroll();
    if (tab === 'stock') return loadStock();
    if (tab === 'deadletter') return checkDeadLetter();
  }

  function bindContentEvents() {
    var m = {
      shOrphanApply: loadOrphans,
      shDeadCheck: checkDeadLetter,
      shDeadRetry: retryDeadLetter,
      shPayrollApply: loadPayroll,
      shStockApply: loadStock,
    };
    Object.keys(m).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('click', m[id]);
    });
    document.querySelectorAll('[data-sh-backup]').forEach(function (btn) {
      btn.addEventListener('click', function () { loadBackup(btn.getAttribute('data-sh-backup')); });
    });
    document.querySelectorAll('[data-sh-goto]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.tab = btn.getAttribute('data-sh-goto');
        render();
        loadTab(state.tab);
      });
    });
  }

  function render() {
    var tabs = [
      { id: 'overview', label: '0 · Tổng quan' },
      { id: 'orphans', label: '1 · Đối soát treo' },
      { id: 'deadletter', label: '4 · Dead-letter' },
      { id: 'backup', label: '5 · Backup' },
      { id: 'security', label: '6 · Bảo mật' },
      { id: 'payroll', label: '7 · Lương tài xế' },
      { id: 'stock', label: '8 · Nhập–xuất–tồn' },
    ];
    var nav = '<div class="sh-tabs" role="tablist">' + tabs.map(function (t) {
      return '<button type="button" role="tab" class="sh-tab' + (state.tab === t.id ? ' active' : '') + '" ' +
        'data-sh-tab="' + t.id + '" aria-selected="' + (state.tab === t.id ? 'true' : 'false') + '">' + esc(t.label) + '</button>';
    }).join('') + '</div>';

    var content = '';
    if (state.tab === 'overview') content = renderOverview();
    else if (state.tab === 'orphans') content = renderOrphans();
    else if (state.tab === 'deadletter') content = renderDeadLetter();
    else if (state.tab === 'backup') content = renderBackup();
    else if (state.tab === 'security') content = renderSecurity();
    else if (state.tab === 'payroll') content = renderPayroll();
    else if (state.tab === 'stock') content = renderStock();

    var app = document.getElementById('app');
    if (!app) return;
    app.innerHTML =
      (typeof getHeader === 'function' ? getHeader('Đối soát & Sức khoẻ', '') : '') +
      (typeof getContent === 'function'
        ? getContent('<div class="sh-page">' + nav + (state.busy ? '<div class="sh-hint">Đang tải dữ liệu…</div>' : '') + content + '</div>')
        : '<div class="sh-page">' + nav + content + '</div>') +
      (typeof getBottomNav === 'function' ? getBottomNav('/dashboard') : '');

    bindTabEvents();
    bindContentEvents();
    if (state.tab === 'deadletter' && state.deadLetter) renderDeadSummary(state.deadLetter);
  }

  document.addEventListener('DOMContentLoaded', function () {
    render();
    loadTab(state.tab);
  });
})();
