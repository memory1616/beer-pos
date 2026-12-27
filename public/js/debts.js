/* Sổ công nợ. Tách từ views/debts.html, giữ nguyên IIFE. */
(function () {
  'use strict';

  var API = '/api/debt-ledger';
  var SEPAY_API = '/api/debt-ledger/sepay';

  var state = {
    tab: 'overview',
    overview: null,
    customers: [],
    detail: null,
    detailCustomerId: null,
    groups: [],
    permissions: { permissions: [], staff: [] },
    reconciliation: null,
    isAdmin: false,
    loading: false,
    // Bộ lọc tab "Nhóm Zalo": 'linked' | 'unlinked' | 'all'
    groupFilter: 'linked',
    // Nhóm Zalo đã tải từ catalog BeerZaloHub (cache client-side để lọc không gọi lại API)
    omiGroupQuery: '',
    omiGroupPage: 1,
    // Sepay — gạch nợ tự động
    sepay: null,
    sepayTx: [],
    sepayFilter: '',
    // Gạch nợ thông minh — số tài khoản ngân hàng của khách
    sepayBankAccounts: [],
    // Thông báo Zalo qua BeerZaloHub
    notify: null,
    notifyHistory: null,
    // Giao dịch đã gạch nợ nhưng chưa gửi tin thông báo Zalo
    notifyMissing: [],
    // Hàng đợi thông báo bền vững (debt_notification_jobs)
    notifyJobs: null,
    notifyJobSummary: null,
    notifyProviderStatus: null,
    // Trạng thái chuỗi dự phòng (BeerZaloHub → OmniCall)
    notifyFallbackStatus: null,
    // Bộ lọc trạng thái job: '' = tất cả
    notifyJobFilter: '',
    // Phân trang hàng đợi thông báo: chỉ tải/hiện 1 trang mỗi lần
    notifyJobPage: 1,
    // Phân trang client 5 dòng/trang cho mọi danh sách (trừ "Khách nợ cao nhất" — hiển thị đầy đủ)
    customersPage: 1,
    detailTxPage: 1,
    detailOrderPage: 1,
    sepayTxPage: 1,
    sepayAccountPage: 1,
    groupListPage: 1,
    p2kLinkPage: 1,
    notifyMissingPage: 1,
    notifyHistoryPage: 1,
    permPage: 1,
    reconPage: 1,
    // Dấu của lệnh nhập nhanh: '+' (thu tiền) hoặc '−' (ghi nợ).
    // Chọn bằng NÚT vì bàn phím điện thoại không có phím "+".
    quickSign: '+',
    // Hình thức nhận tiền khi quick-entry dấu '+': 'command' (mặc định cũ),
    // 'manual' hoặc 'sepay' → quyết định nhãn thông báo Phase 2K gửi khách.
    quickPaymentMethod: 'command',
    // ── Phase 2K: Catalog + Mapping của BeerZaloHub ─────────────────────
    // Cấu hình secret catalog / mapping (KHÔNG lộ secret dạng rõ).
    p2kConfig: null,
    // Danh mục nhóm Zalo từ BeerZaloHub.
    p2kGroups: null,
    p2kGroupsLoading: false,
    p2kGroupsError: null,
    p2kGroupQuery: '',
    p2kPage: 1,
    p2kTotal: 0,
    // Trạng thái liên kết của từng khách (customerId → {synced, maySend, ...}).
    p2kLinkStates: {},
  };

  // ── Helpers ────────────────────────────────────────────────────────────
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /**
   * Escape một giá trị để nhúng vào inline `onclick="fn(...)"` (chuỗi JS).
   *
   *  BẮT BUỘC dùng cho mọi giá trị CHUỖI lấy từ DB khi chèn vào onclick.
   *    Nếu chèn thẳng (không có dấu nháy) → JS hiểu là TÊN BIẾN:
   *      onclick="revokePerm(giaohang01, 42)" → ReferenceError: giaohang01 is not defined
   *    Nếu chèn thẳng CÓ dấu nháy → tên chứa `'` hoặc `\` sẽ phá vỡ cú pháp:
   *      onclick="revokePerm('O'Brien', 42)" → SyntaxError
   *    Hàm này xử lý cả 2: trả về chuỗi JS hợp lệ (sẵn dấu nháy + escape).
   */
  function jsArg(s) {
    return "'" + String(s === null || s === undefined ? '' : s)
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r?\n/g, ' ') + "'";
  }

  function money(n) {
    var num = Number(n || 0);
    if (isNaN(num)) num = 0;
    return new Intl.NumberFormat('vi-VN').format(num) + 'đ';
  }

  function num(n) {
    var v = Number(n || 0);
    if (isNaN(v)) v = 0;
    return new Intl.NumberFormat('vi-VN').format(v);
  }

  function fmtDateTime(s) {
    if (!s) return '—';
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5];
    var d = new Date(s);
    return isNaN(d.getTime()) ? String(s) : d.toLocaleString('vi-VN');
  }

  // ── Phân trang client: mọi danh sách ở Sổ công nợ hiện 5 dòng/trang ──────
  var LIST_PAGE_SIZE = 5;

  // Cắt danh sách theo trang hiện tại (trang vượt quá tổng số trang → kẹp lại ở trang cuối)
  function paginate(list, page) {
    var total = (list || []).length;
    var totalPages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
    var cur = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
    var from = total ? (cur - 1) * LIST_PAGE_SIZE : 0;
    return {
      items: (list || []).slice(from, from + LIST_PAGE_SIZE),
      page: cur,
      totalPages: totalPages,
      total: total,
      from: total ? from + 1 : 0,
      to: Math.min(total, from + LIST_PAGE_SIZE),
    };
  }

  // Thanh chuyển trang dùng chung cho các danh sách client
  function listPagerHtml(stateKey, info, noun) {
    if (!info || !info.total) return '';
    return '<div class="dbt-btn-row" style="margin-top:12px;flex-wrap:wrap;gap:8px;align-items:center">' +
      '<span class="dbt-muted" style="font-size:12px">Hiển thị ' + info.from + '–' + info.to + ' / ' + info.total + ' ' + (noun || 'dòng') + ' · Trang ' + info.page + '/' + info.totalPages + '</span>' +
      '<button class="dbt-btn dbt-btn-sm dbt-btn-secondary"' + (info.page <= 1 ? ' disabled' : '') + ' onclick="setListPage(' + jsArg(stateKey) + ',' + (info.page - 1) + ')">← Trang trước</button>' +
      '<button class="dbt-btn dbt-btn-sm dbt-btn-secondary"' + (info.page >= info.totalPages ? ' disabled' : '') + ' onclick="setListPage(' + jsArg(stateKey) + ',' + (info.page + 1) + ')">Trang sau →</button>' +
    '</div>';
  }

  // Đổi trang cho 1 danh sách client (key = tên trường trang trong state)
  function setListPage(stateKey, page) {
    state[stateKey] = Math.max(1, parseInt(page, 10) || 1);
    render();
  }

  /**
   * Gọi API có xử lý lỗi tạm thời.
   *
   * Lỗi 502/503/504 hoặc mất kết nối thường xảy ra khi server đang deploy
   * (PM2 restart) — đây là lỗi TẠM THỜI, tự thử lại 1-2 lần thường thành công.
   * Ngoài ra Service Worker có thể tổng hợp response 503 khi offline.
   */
  var TRANSIENT_STATUS = [502, 503, 504];

  function api(url, options) {
    var opts = Object.assign({
      headers: { 'Content-Type': 'application/json' }
    }, options || {});

    var doFetch = function () {
      if (typeof authFetch === 'function') return authFetch(url, opts);
      return fetch(url, Object.assign({ credentials: 'include' }, opts));
    };

    var attempt = function (retry) {
      return doFetch().then(function (r) {
        return r.json().catch(function () { return null; }).then(function (data) {
          if (!r.ok) {
            if (TRANSIENT_STATUS.indexOf(r.status) !== -1) {
              var err = new Error('Máy chủ đang khởi động lại, vui lòng thử lại sau vài giây');
              err.transient = true;
              throw err;
            }
            var msg = (data && (data.error || data.message)) || ('HTTP ' + r.status);
            throw new Error(msg);
          }
          return data;
        });
      }).catch(function (e) {
        // Lỗi tạm thời (502/503/504 hoặc mất kết nối) → thử lại nếu còn lượt
        var transient = e && (e.transient || !(e instanceof Error) || /Failed to fetch|NetworkError|load failed/i.test(e.message || ''));
        if (transient && retry > 0) {
          return new Promise(function (resolve) {
            setTimeout(function () { resolve(attempt(retry - 1)); }, 1200);
          });
        }
        throw e;
      });
    };

    return attempt(2);
  }

  function toast(msg, kind) {
    var old = document.getElementById('dbtToast');
    if (old) old.remove();
    var el = document.createElement('div');
    el.id = 'dbtToast';
    el.className = 'dbt-toast ' + (kind || '');
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 3200);
  }

  function parseMoney(v) {
    if (typeof v === 'number') return v;
    return parseFloat(String(v || '').replace(/[^\d.-]/g, '')) || 0;
  }

  var TX_LABEL = {
    OPENING_BALANCE: ['Công nợ đầu kỳ', 'dbt-badge-opening'],
    ORDER_DEBT: ['Nợ đơn hàng', 'dbt-badge-order'],
    MANUAL_DEBT: ['Nợ tay', 'dbt-badge-manual'],
    PAYMENT: ['Thanh toán', 'dbt-badge-payment'],
    ADJUSTMENT: ['Điều chỉnh', 'dbt-badge-adjust'],
    REVERSAL: ['Đảo giao dịch', 'dbt-badge-reversal'],
    CREDIT: ['Tiền khách nợ lại', 'dbt-badge-credit'],
  };

  function txBadge(type) {
    var info = TX_LABEL[type] || [type, 'dbt-badge-info'];
    return '<span class="dbt-badge ' + info[1] + '">' + esc(info[0]) + '</span>';
  }

  // ── Render: Overview ───────────────────────────────────────────────────
  function renderOverview() {
    var o = state.overview || {};
    var top = o.topDebtors || [];

    // Ngoại lệ: "Khách nợ cao nhất" hiển thị ĐẦY ĐỦ (không phân trang 5 dòng)
    var topRows = top.length
      ? '<div class="dbt-table-wrap"><table class="dbt-table dbt-table--narrow"><thead><tr>' +
        '<th>Khách hàng</th><th style="text-align:right">Số tiền đang nợ</th></tr></thead><tbody>' +
        top.map(function (t) {
          return '<tr class="clickable" onclick="openDetail(' + t.customerId + ')">' +
            '<td class="dbt-name">' + esc(t.name) + '</td>' +
            '<td class="dbt-mono dbt-amount-neg" style="text-align:right">' + money(t.balance) + '</td></tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-sparkle"></use></svg> Không có khách hàng nào đang nợ</div>';

    return '' +
      '<div class="dbt-kpi-grid">' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Tổng công nợ</div>' +
          '<div class="dbt-kpi-value red">' + money(o.totalDebt) + '</div>' +
          '<div class="dbt-kpi-sub">Số khách còn nợ: ' + (o.debtCustomerCount || 0) + '</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Nợ phát sinh hôm nay</div>' +
          '<div class="dbt-kpi-value orange">' + money(o.todayDebtAdded) + '</div>' +
          '<div class="dbt-kpi-sub">Từ đơn hàng + nợ tay</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Tiền thu hôm nay</div>' +
          '<div class="dbt-kpi-value green">' + money(o.todayPayment) + '</div>' +
          '<div class="dbt-kpi-sub">Lệnh + và nhập tay</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Tổng bút toán</div>' +
          '<div class="dbt-kpi-value">' + num(o.transactionCount) + '</div>' +
          '<div class="dbt-kpi-sub">' + num(o.customersWithLedger) + ' khách có sổ</div></div>' +
      '</div>' +

      '<div class="dbt-section">' +
        '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-money"></use></svg> Khách nợ cao nhất</div>' +
        '<div class="dbt-section-desc">Sắp xếp theo số dư công nợ hiện tại (nguồn: sổ công nợ append-only).</div>' +
        topRows +
      '</div>' +

      '<div class="dbt-section">' +
        '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-bolt"></use></svg> Nhập nhanh</div>' +
        '<div class="dbt-section-desc">Ghi nhanh thanh toán (+) hoặc nợ phát sinh (−). Đơn vị nhập là nghìn đồng (1000 = 1.000.000đ).</div>' +
        '<div class="dbt-field">' +
          '<label class="dbt-label" for="qeCustomer">Khách hàng</label>' +
          '<select id="qeCustomer" class="dbt-select" aria-label="Khách hàng"></select>' +
        '</div>' +
        '<div class="dbt-field">' +
          '<label class="dbt-label">Số tiền & loại ghi nhận</label>' +
          // Chọn dấu bằng NÚT (bàn phím điện thoại không có phím "+"),
          // ô nhập chỉ nhận SỐ → không cần gõ dấu.
          '<div class="dbt-sign">' +
            '<button type="button" class="dbt-sign-btn plus active" id="qeSignPlus" onclick="setQuickSign(\'+\')">+ Thu tiền</button>' +
            '<button type="button" class="dbt-sign-btn minus" id="qeSignMinus" onclick="setQuickSign(\'-\')">− Ghi nợ</button>' +
          '</div>' +
          '<div class="dbt-amount-row">' +
            '<input id="qeCommand" class="dbt-input" inputmode="numeric" placeholder="1000" autocomplete="off">' +
            '<div class="dbt-amount-badge plus" id="qeSignBadge">+</div>' +
          '</div>' +
          '<div class="dbt-field" id="qeMethodWrap" style="margin-top:10px">' +
            '<label class="dbt-label" for="qePaymentMethod">Hình thức nhận tiền</label>' +
            '<select id="qePaymentMethod" class="dbt-select">' +
              '<option value="command">Tiền mặt / ghi tay</option>' +
              '<option value="manual">Thu trực tiếp tại quán</option>' +
              '<option value="sepay">Đã chuyển khoản (SePay)</option>' +
            '</select>' +
            '<div class="dbt-hint">Chỉ áp dụng khi chọn <b>+ Thu tiền</b>. Chọn <b>Đã chuyển khoản (SePay)</b> chỉ khi tiền đã về tài khoản SePay (đã đối soát).</div>' +
          '</div>' +
          '<div class="dbt-hint">Nhập số tiền <b>không cần gõ dấu</b> — chọn dấu ở trên. Đơn vị là nghìn đồng (1000 = 1.000.000đ). Chỉ nhân viên được phân quyền mới ghi được. Lệnh <b>−</b> KHÔNG tạo đơn hàng, chỉ là bút toán công nợ.</div>' +
        '</div>' +
        '<div class="dbt-btn-row" style="margin-top:10px">' +
          '<button class="dbt-btn" style="flex:1" onclick="quickEntry(\'submit\')">Ghi nhận</button>' +
        '</div>' +
      '</div>';
  }

  // ── Render: Customers ──────────────────────────────────────────────────
  function renderCustomers() {
    var rows = state.customers || [];
    if (!rows.length) {
      return '<div class="dbt-section"><div class="dbt-empty">Không có khách hàng nào được phân công</div></div>';
    }
    var custInfo = paginate(rows, state.customersPage);

    return '<div class="dbt-section">' +
      '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-users"></use></svg> Danh sách khách hàng (' + rows.length + ')</div>' +
      '<div class="dbt-section-desc">Nhấn vào 1 khách để xem chi tiết công nợ.</div>' +
      '<div class="dbt-table-wrap"><table class="dbt-table dbt-table--wide"><thead><tr>' +
        '<th>Tên</th><th>Mã</th><th>Nhóm Zalo</th>' +
        '<th style="text-align:right">Tổng nợ</th>' +
        '<th style="text-align:right">Đã trả</th>' +
        '<th style="text-align:right">Số dư</th>' +
      '</tr></thead><tbody>' +
      custInfo.items.map(function (c) {
        var groups = (c.groups || []).filter(function (g) { return g.status === 'active'; });
        var groupTxt = groups.length
          ? esc(groups[0].group_name || groups[0].group_id)
          : '<span class="dbt-muted">Chưa liên kết</span>';
        var paid = Math.abs((c.breakdown && c.breakdown.payment) || 0);
        return '<tr class="clickable" onclick="openDetail(' + c.id + ')">' +
          '<td class="dbt-name">' + esc(c.name) + '</td>' +
          '<td class="dbt-muted">#' + c.id + '</td>' +
          '<td>' + groupTxt + '</td>' +
          '<td class="dbt-mono" style="text-align:right">' + money((c.breakdown && c.breakdown.orderDebt) || 0) + '</td>' +
          '<td class="dbt-mono dbt-amount-pos" style="text-align:right">' + money(paid) + '</td>' +
          '<td class="dbt-mono ' + (c.balance > 0 ? 'dbt-amount-neg' : '') + '" style="text-align:right">' + money(c.balance) + '</td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>' +
      listPagerHtml('customersPage', custInfo, 'khách') +
      '</div>';
  }

  /**
   * Panel "Thu tiền nhanh" — hiện ngay khi mở chi tiết 1 khách.
   *
   * 2 lựa chọn:
   *   1. Thu Toàn Bộ — thu đúng số dư công nợ hiện tại của khách (1 chạm).
   *   2. Thu (1 Phần)   — mở modal nhập số tiền (mặc định = số dư còn nợ),
   *                      dùng khi khách trả một phần / trả tiền mặt một khoản.
   */
  function renderCollectPanel(d, cust) {
    var balance = Number(d.balance || 0);
    var hasDebt = balance > 0;
    var openOrders = (d.orderDebts || []).filter(function (od) {
      return od.status !== 'paid' && od.status !== 'cancelled' && (od.remaining_amount || 0) > 0;
    });
    var ordersHint = openOrders.length
      ? openOrders.length + ' đơn hàng đang nợ'
      : 'Không có đơn nào đang nợ';

    return '<div class="dbt-collect">' +
      '<div class="dbt-collect-title">' +
        '<span><svg class="ico" aria-hidden="true"><use href="#i-money"></use></svg> Thu tiền nhanh</span>' +
        '<span class="dbt-collect-amount' + (hasDebt ? '' : ' zero') + '">' +
          money(balance) + '</span>' +
      '</div>' +
      '<div class="dbt-quick">' +
        '<button class="dbt-quick-btn plus" ' + (hasDebt ? '' : 'disabled') +
          ' onclick="collectAll(' + cust.id + ')">Thu Toàn Bộ</button>' +
        '<button class="dbt-quick-btn partial" ' + (hasDebt ? '' : 'disabled') +
          ' onclick="collectPartial(' + cust.id + ')">Thu (1 Phần)</button>' +
      '</div>' +
      '<div class="dbt-collect-hint">' + esc(ordersHint) +
        (hasDebt ? ' · Số dư nợ hiện tại của khách.' : ' · Khách không còn nợ.') +
      '</div>' +
    '</div>';
  }

  // ── Render: Detail ─────────────────────────────────────────────────────
  function renderDetail() {
    var d = state.detail;
    if (!d) return '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Đang tải chi tiết...</div>';

    var b = d.breakdown || {};
    var cust = d.customer || {};

    var txInfo = paginate(d.transactions || [], state.detailTxPage);
    var txRows = (d.transactions || []).length
      ? '<div class="dbt-table-wrap"><table class="dbt-table dbt-table--wide"><thead><tr>' +
        '<th>Loại</th><th>Mô tả</th><th>Người tạo</th>' +
        '<th style="text-align:right">Số tiền</th><th style="text-align:right">Số dư</th><th>Thời gian</th>' +
        '</tr></thead><tbody>' +
        txInfo.items.map(function (t) {
          var isDecrease = t.direction === 'DECREASE';
          var amt = Number(t.amount || 0);
          return '<tr>' +
            '<td>' + txBadge(t.transaction_type) + '</td>' +
            '<td>' + esc(t.description || '—') +
              (t.reference_type === 'ORDER' && t.reference_id
                ? ' <span class="dbt-muted">(đơn #' + esc(t.reference_id) + ')</span>' : '') +
            '</td>' +
            '<td class="dbt-muted">' + esc(t.created_by || '—') + '</td>' +
            '<td class="dbt-mono ' + (isDecrease ? 'dbt-amount-pos' : 'dbt-amount-neg') + '" style="text-align:right">' +
              (isDecrease ? '−' : '+') + money(amt) + '</td>' +
            '<td class="dbt-mono" style="text-align:right">' + money(t.balance_after) + '</td>' +
            '<td class="dbt-muted">' + esc(fmtDateTime(t.created_at)) + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<div class="dbt-empty">Chưa có giao dịch nào</div>';

    var groups = (d.groups || []).length
      ? d.groups.map(function (g) {
          return '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)">' +
            '<div><strong>' + esc(g.group_name || g.group_id) + '</strong> ' +
            '<span class="dbt-muted">' + esc(g.platform) + ' · ' + esc(g.group_id) + '</span></div>' +
            '<span class="dbt-badge ' + (g.status === 'active' ? 'dbt-badge-ok' : 'dbt-badge-warn') + '">' + esc(g.status) + '</span>' +
          '</div>';
        }).join('')
      : '<div class="dbt-muted">Chưa liên kết nhóm Zalo nào</div>';

    // Bảng đơn hàng đang nợ — giúp nhân viên biết đơn nào chưa được thanh toán
    var openOrders = (d.orderDebts || []).filter(function (od) {
      return od.status !== 'paid' && od.status !== 'cancelled' && (od.remaining_amount || 0) > 0;
    });
    var orderInfo = paginate(openOrders, state.detailOrderPage);
    var orderRows = openOrders.length
      ? '<div class="dbt-table-wrap"><table class="dbt-table dbt-table--wide"><thead><tr>' +
        '<th>Đơn</th><th>Ngày</th><th>Tổng</th>' +
        '<th style="text-align:right">Đã trả</th><th style="text-align:right">Còn nợ</th><th></th>' +
        '</tr></thead><tbody>' +
        orderInfo.items.map(function (od) {
          var rem = Number(od.remaining_amount || 0);
          return '<tr>' +
            '<td class="dbt-mono">#' + (od.sale_id || '') + '</td>' +
            '<td class="dbt-muted">' + esc(od.sale_date || '—') + '</td>' +
            '<td class="dbt-mono" style="text-align:right">' + money(od.original_amount || 0) + '</td>' +
            '<td class="dbt-mono dbt-amount-pos" style="text-align:right">' + money(od.paid_amount || 0) + '</td>' +
            '<td class="dbt-mono dbt-amount-neg" style="text-align:right">' + money(rem) + '</td>' +
            '<td style="text-align:right"><button class="dbt-btn dbt-btn-sm" onclick="openPaymentModal(' + cust.id + ')"><svg class="ico" aria-hidden="true"><use href="#i-money"></use></svg> Thu tiền</button></td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<div class="dbt-muted">Không có đơn hàng nào đang nợ</div>';

    return '' +
      '<button class="dbt-back" onclick="showTab(\'customers\')">← Quay lại danh sách</button>' +
      '<div class="dbt-section">' +
        '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-user"></use></svg> ' + esc(cust.name || '') + ' <span class="dbt-muted">#' + (cust.id || '') + '</span></div>' +
        '<div class="dbt-section-desc">' + esc(cust.phone || '') + (cust.address ? ' · ' + esc(cust.address) : '') + '</div>' +
        renderCollectPanel(d, cust) +
        '<div class="dbt-detail-grid">' +
          '<div class="dbt-detail-cell"><div class="dbt-detail-label">Đầu kỳ</div><div class="dbt-detail-value">' + money(b.openingBalance) + '</div></div>' +
          '<div class="dbt-detail-cell"><div class="dbt-detail-label">Nợ đơn hàng</div><div class="dbt-detail-value">' + money(b.orderDebt) + '</div></div>' +
          '<div class="dbt-detail-cell"><div class="dbt-detail-label">Nợ tay</div><div class="dbt-detail-value">' + money(b.manualDebt) + '</div></div>' +
          '<div class="dbt-detail-cell"><div class="dbt-detail-label">Đã thanh toán</div><div class="dbt-detail-value dbt-amount-pos">' + money(Math.abs(b.payment || 0)) + '</div></div>' +
          '<div class="dbt-detail-cell"><div class="dbt-detail-label">Điều chỉnh</div><div class="dbt-detail-value">' + money(b.adjustment) + '</div></div>' +
          '<div class="dbt-detail-cell"><div class="dbt-detail-label">Số dư cuối kỳ</div><div class="dbt-detail-value ' + (d.balance > 0 ? 'dbt-amount-neg' : '') + '">' + money(d.balance) + '</div></div>' +
        '</div>' +
        '<div class="dbt-btn-row">' +
          '<button class="dbt-btn" onclick="openClaimContentModal(' + cust.id + ')"><svg class="ico" aria-hidden="true"><use href="#i-send"></use></svg> Tạo nội dung công nợ</button>' +
        '</div>' +
      '</div>' +

      '<details class="dbt-collapse"' + (openOrders.length ? ' open' : '') + '>' +
        '<summary><svg class="ico" aria-hidden="true"><use href="#i-receipt"></use></svg> Đơn hàng đang nợ' +
          (openOrders.length
            ? '<span class="dbt-collapse__count">' + openOrders.length + '</span>'
            : '<span class="dbt-collapse__count is-muted">0</span>') +
        '</summary>' +
        '<div class="dbt-collapse__body">' +
          '<div class="dbt-hint" style="margin:12px 0 0;padding:8px 10px;border-left:3px solid var(--primary);background:var(--card-soft);border-radius:0 6px 6px 0">' +
            'Nhận tiền từ khách → bấm " Nhập thanh toán" ở trên để ghi vào sổ.' +
          '</div>' +
          orderRows +
          listPagerHtml('detailOrderPage', orderInfo, 'đơn') +
        '</div>' +
      '</details>' +

      '<details class="dbt-collapse">' +
        '<summary><svg class="ico" aria-hidden="true"><use href="#i-scroll"></use></svg> Lịch sử giao dịch' +
          '<span class="dbt-collapse__count is-muted">' + ((d.transactions || []).length) + '</span>' +
        '</summary>' +
        '<div class="dbt-collapse__body">' + txRows + listPagerHtml('detailTxPage', txInfo, 'giao dịch') + '</div>' +
      '</details>' +

      '<details class="dbt-collapse">' +
        '<summary><svg class="ico" aria-hidden="true"><use href="#i-chat"></use></svg> Nhóm Zalo liên kết' +
          '<span class="dbt-collapse__count is-muted">' + ((d.groups || []).length) + '</span>' +
        '</summary>' +
        '<div class="dbt-collapse__body">' +
          '<div class="dbt-hint" style="margin:12px 0 0;padding:8px 10px;border-left:3px solid var(--primary);background:var(--card-soft);border-radius:0 6px 6px 0">' +
            'Nhóm Zalo cá nhân (không dùng Zalo OA). Nhân viên được phân công có thể ghi lệnh +/− trong nhóm.' +
          '</div>' +
          groups +
        '</div>' +
      '</details>';
  }

  // ── Render: Sepay ──────────────────────────────────────────────────────
  var SEPAY_STATUS = {
    matched: ['Đã gạch nợ', 'dbt-badge-ok'],
    manual: ['Chờ xử lý', 'dbt-badge-warn'],
    pending: ['Chờ xử lý', 'dbt-badge-info'],
    ignored: ['Bỏ qua', 'dbt-badge-info'],
  };

  function renderSepay() {
    var s = state.sepay;
    if (!s) return '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Đang tải trạng thái Sepay...</div>';

    var sum = s.summary || {};
    var configured = s.hasApiToken || s.hasWebhookSecret;
    var hasToken = !!s.hasApiToken;
    var pollOn = s.autoPollEnabled !== false;

    var statusLine;
    if (!configured) {
      statusLine = 'Chưa cấu hình — cần nhập API token / webhook secret';
    } else if (!s.autoSettle) {
      statusLine = 'Đã cấu hình — đang TẮT tự động gạch nợ';
    } else if (pollOn && hasToken) {
      statusLine = 'Đang hoạt động — tự gạch nợ tự động (tối đa ' + (s.autoPollIntervalMin || 5) + ' phút)';
    } else if (pollOn && !hasToken) {
      statusLine = 'Đang hoạt động — nhận qua webhook (cần API token để bật tự đối soát dự phòng)';
    } else {
      statusLine = 'Đang hoạt động — tự gạch nợ khi nhận tiền';
    }

    var statusHtml =
      '<div class="dbt-sepay-status">' +
        '<span class="dbt-sepay-dot ' + (configured ? (s.autoSettle ? 'on' : 'warn') : 'off') + '"></span>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="font-weight:700;font-size:13px">' +
            esc(statusLine) +
          '</div>' +
          '<div class="dbt-sepay-url" style="margin-top:3px">Webhook: ' +
            esc(location.origin + (s.webhookUrl || '/webhook/sepay')) +
          '</div>' +
        '</div>' +
      '</div>';

    // Hướng dẫn 3 bước khi chưa cấu hình — giúp người dùng không bị "mất".
    var guideHtml = '';
    if (!configured) {
      guideHtml = '<div class="dbt-section" style="margin-bottom:12px;border-left:3px solid var(--primary)">' +
        '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-clipboard"></use></svg> Làm 3 bước để bật tự động gạch nợ</div>' +
        '<div style="font-size:13px;line-height:1.9;color:var(--text-secondary)">' +
          '<div><b>1.</b> Vào <span class="dbt-sepay-code">my.sepay.vn</span> → menu <b>Tích hợp → Webhooks</b> → bấm <b>+ Thêm webhook</b>.</div>' +
          '<div>&nbsp;&nbsp;&nbsp;&nbsp;<b>Bước 1 – Cơ bản:</b> Tên "Gạch nợ Bia Tươi" · URL = <span class="dbt-sepay-code">' +
            esc(location.origin + (s.webhookUrl || '/webhook/sepay')) +
          '</span> · Loại sự kiện = <b>Tiền vào</b> · Content-Type = <b>application/json</b> · Bật "Tự động gửi lại".</div>' +
          '<div>&nbsp;&nbsp;&nbsp;&nbsp;<b>Bước 2 – Tài khoản:</b> Chọn <b>Tất cả tài khoản</b> (để mọi TK ngân hàng đều bắn webhook). Nếu bạn dùng "mã thanh toán" SePay thì mới chọn tiền tố mã — nếu không thì <b>không đặt bộ lọc</b> để không bỏ sót giao dịch.</div>' +
          '<div>&nbsp;&nbsp;&nbsp;&nbsp;<b>Bước 3 – Bảo mật:</b> Chọn <b>HMAC-SHA256</b> → bấm nút tạo <b>Secret Key</b> → <b>copy ngay</b> (SePay chỉ hiện 1 lần).</div>' +
          '<div><b>2.</b> Quay lại tab này → dán Secret Key vào ô <b>Webhook secret</b> → bấm <b><svg class="ico" aria-hidden="true"><use href="#i-save"></use></svg> Lưu cấu hình</b>.</div>' +
          '<div><b>3.</b> (Tuỳ chọn) Lấy API token: <b>Cấu hình Công ty → API Access → + Thêm API</b> → dán vào ô <b>API token</b> → Lưu. Dùng để bấm nút "Đối soát tay" khi webhook lỗi.</div>' +
          '<div style="margin-top:8px"><svg class="ico" aria-hidden="true"><use href="#i-bulb"></use></svg> Kiểm tra ngay: trong SePay bấm <b>⋮ → Gửi thử</b> trên webhook vừa tạo. Giao dịch thử sẽ hiện ở bảng bên dưới (trạng thái "Chờ xử lý" nếu nội dung chưa có mã khách).</div>' +
        '</div>' +
      '</div>';
    }

    var kpiHtml = '<div class="dbt-kpi-grid">' +
      '<div class="dbt-kpi"><div class="dbt-kpi-label">Tổng giao dịch</div><div class="dbt-kpi-value">' + (sum.total || 0) + '</div></div>' +
      '<div class="dbt-kpi"><div class="dbt-kpi-label">Đã gạch nợ</div><div class="dbt-kpi-value" style="color:var(--color-success-text)">' + (sum.matched || 0) + '</div></div>' +
      '<div class="dbt-kpi"><div class="dbt-kpi-label">Chờ xử lý</div><div class="dbt-kpi-value orange">' + ((sum.manual || 0) + (sum.pending || 0)) + '</div></div>' +
      '<div class="dbt-kpi"><div class="dbt-kpi-label">Tiền khách nợ lại</div><div class="dbt-kpi-value">' + money(sum.credit || 0) + '</div></div>' +
    '</div>';

    var filters = [
      { id: '', label: 'Tất cả' },
      { id: 'manual', label: 'Chờ xử lý' },
      { id: 'matched', label: 'Đã gạch nợ' },
      { id: 'ignored', label: 'Bỏ qua' },
    ];
    var filterHtml = '<div class="dbt-sepay-filter">' +
      filters.map(function (f) {
        return '<button class="dbt-sepay-chip' + (state.sepayFilter === f.id ? ' active' : '') +
          '" onclick="filterSepay(\'' + f.id + '\')">' + esc(f.label) + '</button>';
      }).join('') +
    '</div>';

    var items = state.sepayTx || [];
    // Mở mặc định nếu có giao dịch CHỜ XỬ LÝ (cần nhân viên gán tay) → không bỏ sót
    var pendingCount = items.filter(function (t) {
      return t.status === 'manual' || t.status === 'pending';
    }).length;
    var txInfo = paginate(items, state.sepayTxPage);
    var rows = items.length
      ? '<div class="dbt-table-wrap" style="margin-top:12px"><table class="dbt-table dbt-table--wide"><thead><tr>' +
        '<th>Thời gian</th><th>Khách</th><th>Nội dung CK</th>' +
        '<th style="text-align:right">Số tiền</th><th>Trạng thái</th><th></th>' +
        '</tr></thead><tbody>' +
        txInfo.items.map(function (t) {
          var st = SEPAY_STATUS[t.status] || [t.status, 'dbt-badge-info'];
          var actions = '';
          if (t.status === 'manual' || t.status === 'pending') {
            actions = '<button class="dbt-btn" style="padding:5px 10px;font-size:11.5px" onclick="assignSepayCustomer(' + t.id + ')">Gán khách</button> ' +
              '<button class="dbt-btn" style="padding:5px 10px;font-size:11.5px" onclick="ignoreSepayTx(' + t.id + ')">Bỏ qua</button>';
          }
          var detail = '';
          if (t.appliedAmount) detail += 'Gạch ' + money(t.appliedAmount);
          if (t.creditAmount) detail += (detail ? ' · ' : '') + 'Dư ' + money(t.creditAmount);
          if (detail) detail = '<div class="dbt-muted" style="font-size:11px;margin-top:2px">' + esc(detail) + '</div>';

          // Nhãn cách khớp (gạch nợ thông minh)
          var MATCH_LABEL = {
            debt_code: ' Mã KH',
            bank_account: ' Số TK',
            name: ' Tên',
            amount: ' Số tiền',
            manual: ' Gán tay',
          };
          var matchTag = '';
          if (t.matchMethod && t.matchMethod !== 'manual') {
            matchTag = '<div class="dbt-muted" style="font-size:11px;margin-top:2px">' +
              esc(MATCH_LABEL[t.matchMethod] || t.matchMethod) +
              (t.senderAccount ? ' · ' + esc(t.senderAccount) : '') +
              '</div>';
          }

          return '<tr>' +
            '<td style="font-size:11.5px;white-space:nowrap">' + esc(fmtDateTime(t.transactionDate)) + '</td>' +
            '<td>' +
              (t.customerName
                ? '<span class="dbt-name">' + esc(t.customerName) + '</span>'
                : '<span class="dbt-muted">Chưa khớp</span>') +
              (t.debtCode ? '<div class="dbt-sepay-code" style="font-size:11px">' + esc(t.debtCode) + '</div>' : '') +
              matchTag +
            '</td>' +
            '<td><div class="dbt-sepay-content">' + esc(t.content || t.description || '—') + '</div></td>' +
            '<td class="dbt-mono" style="text-align:right">' + money(t.amount) + detail + '</td>' +
            '<td><span class="dbt-badge ' + st[1] + '">' + esc(st[0]) + '</span></td>' +
            '<td style="text-align:right;white-space:nowrap">' + actions + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<div class="dbt-empty" style="margin-top:12px"><svg class="ico" aria-hidden="true"><use href="#i-inbox"></use></svg> Chưa có giao dịch Sepay nào</div>';

    // Bảng giao dịch gói trong accordion — mặc định thu gọn để trang gọn,
    // tự mở nếu có giao dịch chờ xử lý.
    var txTableHtml = '<details class="dbt-collapse"' + (pendingCount > 0 ? ' open' : '') + '>' +
      '<summary><svg class="ico" aria-hidden="true"><use href="#i-scroll"></use></svg> Lịch sử giao dịch' +
        (pendingCount > 0
          ? '<span class="dbt-collapse__count">' + pendingCount + '</span>'
          : '<span class="dbt-collapse__count is-muted">' + items.length + '</span>') +
      '</summary>' +
      '<div class="dbt-collapse__body">' +
        filterHtml +
        rows +
        listPagerHtml('sepayTxPage', txInfo, 'giao dịch') +
      '</div>' +
    '</details>';

    // ── Gạch nợ thông minh: số tài khoản ngân hàng của khách ───────────
    var accounts = state.sepayBankAccounts || [];
    var smartHtml = '';
    if (state.isAdmin) {
      var accInfo = paginate(accounts, state.sepayAccountPage);
      var accRows = accounts.length
        ? '<div class="dbt-table-wrap"><table class="dbt-table"><thead><tr>' +
            '<th>Khách</th><th>Số tài khoản</th><th>Chủ TK</th>' +
            '<th style="text-align:right">Đã khớp</th><th></th>' +
          '</tr></thead><tbody>' +
          accInfo.items.map(function (a) {
            return '<tr>' +
              '<td class="dbt-name">' + esc(a.name) + ' (#' + a.id + ')</td>' +
              '<td class="dbt-mono">' + esc(a.bank_account) + '</td>' +
              '<td class="dbt-muted">' + esc(a.bank_account_name || '—') + '</td>' +
              '<td style="text-align:right" class="dbt-muted">' + (a.matched_by_account || 0) + '</td>' +
              '<td style="text-align:right"><button class="dbt-btn dbt-btn-sm" onclick="openSepayBankAccountModal(' + a.id + ')"><svg class="ico" aria-hidden="true"><use href="#i-edit"></use></svg> Sửa</button></td>' +
            '</tr>';
          }).join('') +
          '</tbody></table></div>'
        : '<div class="dbt-empty">Chưa đăng ký số tài khoản nào cho khách</div>';

      smartHtml = '<details class="dbt-collapse" style="margin-top:12px">' +
        '<summary><svg class="ico" aria-hidden="true"><use href="#i-brain"></use></svg> Gạch nợ thông minh — nhận diện khách theo số tài khoản' +
          '<span class="dbt-collapse__count is-muted">' + accounts.length + '</span>' +
        '</summary>' +
        '<div class="dbt-collapse__body">' +
          '<div class="dbt-hint" style="margin:12px 0 0;padding:8px 10px;border-left:3px solid var(--primary);background:var(--card-soft);border-radius:0 6px 6px 0">' +
            '<svg class="ico" aria-hidden="true"><use href="#i-bulb"></use></svg> Khách chuyển khoản theo SỐ TÀI KHOẢN (không quét mã QR) → nội dung CK không có mã KH. Đăng ký số tài khoản của khách ở đây, hệ thống sẽ tự nhận diện & gạch nợ — không cần nhân viên gán tay.<br>' +
            'Nội dung CK thực tế: <code>NHAN TU 1988888779779 TRACE 104688 ND BUI TRUONG VAN chuyen tien</code> → hệ thống tự lấy <b>số tài khoản gửi</b> & <b>tên người gửi</b> để dò khách.' +
          '</div>' +
          accRows +
          listPagerHtml('sepayAccountPage', accInfo, 'tài khoản') +
          '<div class="dbt-action-bar">' +
            '<button class="dbt-btn" onclick="openSepayBankAccountModal(null)"><svg class="ico" aria-hidden="true"><use href="#i-plus"></use></svg> Đăng ký số tài khoản</button>' +
            '<button class="dbt-btn dbt-btn-secondary" onclick="sepaySmartRematch()"><svg class="ico" aria-hidden="true"><use href="#i-brain"></use></svg> Khớp lại giao dịch chờ</button>' +
          '</div>' +
        '</div>' +
      '</details>';
    }


    var settingsHtml = '';
    if (state.isAdmin) {
      settingsHtml = '<details class="dbt-collapse"' + (configured ? '' : ' open') + ' style="margin-bottom:14px">' +
        '<summary><svg class="ico" aria-hidden="true"><use href="#i-settings"></use></svg> Cấu hình SePay' +
          '<span class="dbt-collapse__count' + (configured ? ' is-muted' : '') + '">' + (configured ? '✓' : '!') + '</span>' +
        '</summary>' +
        '<div class="dbt-collapse__body">' +
          '<div class="dbt-settings-grid" style="margin-top:12px">' +
            '<div class="dbt-field">' +
              '<label class="dbt-label">API token (để đối soát tay)</label>' +
              '<input id="sepApiToken" class="dbt-input" type="password" placeholder="' + (s.hasApiToken ? '•••••••• (đã lưu)' : 'VD: 64 ký tự alphanumeric') + '">' +
              '<div class="dbt-hint"><svg class="ico" aria-hidden="true"><use href="#i-pin"></use></svg> my.sepay.vn → Cấu hình Công ty → API Access → + Thêm API → Trạng thái: Hoạt động → copy API Token.</div>' +
            '</div>' +
            '<div class="dbt-field">' +
              '<label class="dbt-label">Webhook secret (nhận giao dịch tự động)</label>' +
              '<input id="sepWebhookSecret" class="dbt-input" type="password" placeholder="' + (s.hasWebhookSecret ? '•••••••• (đã lưu)' : 'Dán Secret Key') + '">' +
              '<div class="dbt-hint"><svg class="ico" aria-hidden="true"><use href="#i-pin"></use></svg> my.sepay.vn → Tích hợp → Webhooks → + Thêm webhook → Bước 3 "Bảo mật" → HMAC-SHA256 → tạo Secret Key → copy ngay (chỉ hiện 1 lần).</div>' +
            '</div>' +
          '</div>' +
          '<div class="dbt-field" style="margin-top:12px">' +
            '<label class="dbt-label">Tiền tố mã thanh toán của SePay (tuỳ chọn)</label>' +
            '<input id="sepPrefix" class="dbt-input" type="text" value="' + esc(s.paymentCodePrefix || 'DH') + '" placeholder="DH">' +
            '<div class="dbt-hint">Chỉ dùng nếu bạn dùng tính năng "mã thanh toán" của SePay (mã dạng <b>DH123</b>). Hệ thống luôn tự nhận mã khách <b>KHxxxx</b> nhúng trong nội dung chuyển khoản — không cần cấu hình gì thêm. <b>Để trống</b> nếu bạn không dùng mã thanh toán SePay.</div>' +
          '</div>' +
          '<div class="dbt-field" style="margin-top:12px;max-width:280px">' +
            '<label class="dbt-label">Chu kỳ tự động đối soát (phút)</label>' +
            '<input id="sepAutoPollInterval" class="dbt-input" type="number" min="1" max="1440" value="' + (s.autoPollIntervalMin || 5) + '">' +
            '<div class="dbt-hint">Hệ thống tự gọi API SePay mỗi <b>X phút</b> để lấy giao dịch mới và gạch nợ — kể cả khi webhook lỗi. Khuyến nghị <b>5 phút</b>. Cần API token.</div>' +
          '</div>' +
          '<div class="dbt-sepay-row">' +
            '<span class="dbt-sepay-row-label">Tự động gạch nợ khi nhận tiền</span>' +
            '<button class="dbt-sepay-toggle' + (s.autoSettle ? ' on' : '') + '" id="sepAutoSettle" onclick="toggleSepayAutoSettle()"></button>' +
          '</div>' +
          '<div class="dbt-sepay-row">' +
            '<span class="dbt-sepay-row-label">Tự động đối soát định kỳ (dự phòng webhook)</span>' +
            '<button class="dbt-sepay-toggle' + (s.autoPollEnabled !== false ? ' on' : '') + '" id="sepAutoPoll" onclick="toggleSepayAutoPoll()"></button>' +
          '</div>' +
          '<div class="dbt-action-bar">' +
            '<button class="dbt-btn" onclick="saveSepaySettings()"><svg class="ico" aria-hidden="true"><use href="#i-save"></use></svg> Lưu cấu hình</button>' +
            '<button class="dbt-btn dbt-btn-secondary" onclick="reconcileSepay()"><svg class="ico" aria-hidden="true"><use href="#i-refresh"></use></svg> Đối soát tay (API)</button>' +
            '<button class="dbt-btn dbt-btn-secondary" onclick="repairSepayCodes()"><svg class="ico" aria-hidden="true"><use href="#i-tool"></use></svg> Sửa mã khách</button>' +
          '</div>' +
          '<div class="dbt-hint" style="margin-top:10px">Sau khi lưu, copy URL webhook ở trên và dán vào ô "URL" khi tạo webhook trong SePay. Dùng nút <b>⋮ → Gửi thử</b> để kiểm tra ngay.</div>' +
        '</div>' +
      '</details>';
    }

    return '<div class="dbt-section">' +
      '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-bank"></use></svg> Sepay — Gạch nợ tự động</div>' +
      '<div class="dbt-section-desc">Khách quét QR → chuyển tiền → hệ thống tự gạch nợ nhờ mã khách nhúng trong nội dung chuyển khoản.</div>' +
      settingsHtml +
      statusHtml +
      guideHtml +
      kpiHtml +
      txTableHtml +
      smartHtml +
    '</div>';
  }

  // ── Render: Groups (mapping) ───────────────────────────────────────────
  function renderGroups() {
    // Chỉ hiển thị nhóm ĐANG liên kết (status='active').
    // Backend đã lọc, nhưng lọc thêm ở UI để chắc chắn dòng đã "Gỡ" biến mất
    // ngay cả khi response đến từ cache cũ.
    var rows = (state.groups || []).filter(function (g) { return g.status === 'active'; });

    // ── Danh sách KHÁCH CHƯA liên kết nhóm Zalo ──────────────────────
    // Mục đích: nhanh chóng thấy khách nào còn thiếu nhóm để link.
    // Nguồn: state.groups (mapping) + state.customers[].groups (mapping từ API).
    var linkedIds = {};
    rows.forEach(function (g) { linkedIds[String(g.customer_id)] = true; });
    (state.customers || []).forEach(function (c) {
      if (c.groups && c.groups.length) linkedIds[String(c.id)] = true;
    });
    var unlinked = (state.customers || []).filter(function (c) {
      return !linkedIds[String(c.id)];
    });

    var filter = state.groupFilter || 'linked';

    // Chips bộ lọc
    var chips = [
      { id: 'linked', label: ' Đã liên kết', count: rows.length },
      { id: 'unlinked', label: ' Chưa liên kết', count: unlinked.length },
      { id: 'all', label: ' Tất cả khách', count: (state.customers || []).length },
    ].map(function (ch) {
      return '<button class="dbt-chip' + (filter === ch.id ? ' active' : '') +
        '" aria-pressed="' + (filter === ch.id ? 'true' : 'false') + '" onclick="setGroupFilter(\'' + ch.id + '\')">' + ch.label +
        '<span class="dbt-chip-count">' + ch.count + '</span></button>';
    }).join('');

    // ── Nội dung theo filter ──────────────────────────────────────────
    var body = '';

    var groupInfo = paginate(filter === 'linked' ? rows : (filter === 'unlinked' ? unlinked : (state.customers || [])), state.groupListPage);
    if (filter === 'linked') {
      body = rows.length
        ? '<div class="dbt-table-wrap"><table class="dbt-table dbt-table--wide"><thead><tr>' +
          '<th>Khách</th><th>Nhóm</th><th>Group ID</th><th>Trạng thái</th><th>Ngày liên kết</th>' +
          (state.isAdmin ? '<th></th>' : '') +
          '</tr></thead><tbody>' +
          groupInfo.items.map(function (g) {
            return '<tr>' +
              '<td class="dbt-name">' + esc(g.customer_name || ('#' + g.customer_id)) + '</td>' +
              '<td>' + esc(g.group_name || '—') + '</td>' +
              '<td class="dbt-muted" style="font-size:11px">' + esc(g.group_id || '—') + '</td>' +
              '<td><span class="dbt-badge ' + (g.status === 'active' ? 'dbt-badge-ok' : 'dbt-badge-warn') + '">' +
                (g.status === 'active' ? 'Đang liên kết' : 'Đã gỡ') + '</span></td>' +
              '<td class="dbt-muted" style="font-size:11px">' + esc(fmtDateTime(g.created_at)) + '</td>' +
              (state.isAdmin
                ? '<td style="text-align:right;white-space:nowrap">' +
                    '<button class="dbt-btn dbt-btn-sm" onclick="openGroupModalFor(' + g.customer_id + ')"><svg class="ico" aria-hidden="true"><use href="#i-edit"></use></svg> Sửa</button> ' +
                    '<button class="dbt-btn dbt-btn-sm dbt-btn-danger" onclick="unlinkGroup(' + g.id + ')">Gỡ</button>' +
                  '</td>'
                : '') +
            '</tr>';
          }).join('') +
          '</tbody></table></div>' + listPagerHtml('groupListPage', groupInfo, 'khách')
        : '<div class="dbt-empty">Chưa liên kết nhóm Zalo nào</div>';

    } else if (filter === 'unlinked') {
      body = unlinked.length
        ? '<div class="dbt-table-wrap"><table class="dbt-table"><thead><tr>' +
          '<th>Khách</th><th>SĐT</th><th>Công nợ</th><th></th>' +
          '</tr></thead><tbody>' +
          groupInfo.items.map(function (c) {
            var debt = Number(c.balance || 0);
            return '<tr>' +
              '<td class="dbt-name">' + esc(c.name) + ' (#' + c.id + ')</td>' +
              '<td class="dbt-muted">' + esc(c.phone || '—') + '</td>' +
              '<td class="dbt-muted">' + (debt > 0 ? money(debt) : '—') + '</td>' +
              (state.isAdmin
                ? '<td style="text-align:right"><button class="dbt-btn dbt-btn-sm" onclick="openGroupModalFor(' + c.id + ')"><svg class="ico" aria-hidden="true"><use href="#i-chat"></use></svg> Liên kết</button></td>'
                : '<td></td>') +
            '</tr>';
          }).join('') +
          '</tbody></table></div>' + listPagerHtml('groupListPage', groupInfo, 'khách') +
          '<div class="dbt-hint" style="margin-top:10px"><svg class="ico" aria-hidden="true"><use href="#i-bulb"></use></svg> Bấm <b><svg class="ico" aria-hidden="true"><use href="#i-chat"></use></svg> Liên kết</b> để gán nhóm Zalo cho khách này. Khách có công nợ > 0 nên gán nhóm để nhận thông báo tự động.</div>'
        : '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-check-circle"></use></svg> Tất cả khách hàng đều đã có nhóm Zalo</div>';

    } else {
      // Tất cả khách — đánh dấu khách đã có nhóm
      var allC = (state.customers || []);
      body = allC.length
        ? '<div class="dbt-table-wrap"><table class="dbt-table"><thead><tr>' +
          '<th>Khách</th><th>Nhóm Zalo</th><th></th>' +
          '</tr></thead><tbody>' +
          groupInfo.items.map(function (c) {
            var mine = rows.filter(function (g) { return String(g.customer_id) === String(c.id); });
            if (!mine.length && c.groups && c.groups.length) {
              mine = c.groups.map(function (g) { return { group_name: g.group_name, group_id: g.group_id }; });
            }
            var names = mine.map(function (g) { return g.group_name || g.group_id; }).join(', ');
            return '<tr>' +
              '<td class="dbt-name">' + esc(c.name) + ' (#' + c.id + ')</td>' +
              '<td class="dbt-muted">' + (mine.length ? esc(names) : '<span style="color:var(--warning)">— Chưa có —</span>') + '</td>' +
              (state.isAdmin
                ? '<td style="text-align:right"><button class="dbt-btn dbt-btn-sm" onclick="openGroupModalFor(' + c.id + ')"><svg class="ico" aria-hidden="true"><use href="#i-chat"></use></svg> Liên kết</button></td>'
                : '<td></td>') +
            '</tr>';
          }).join('') +
          '</tbody></table></div>' + listPagerHtml('groupListPage', groupInfo, 'khách')
        : '<div class="dbt-empty">Chưa có khách hàng</div>';
    }

    // Nút "Liên kết nhóm Zalo" đã đưa lên đầu trang Cài đặt Zalo
    // (xem renderZaloHub) — không lặp nút ở cuối khối này nữa.
    var addBtn = '';

    return '<div class="dbt-section">' +
      '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-chat"></use></svg> Nhóm Zalo ↔ Khách hàng</div>' +
      '<div class="dbt-section-desc">Quy tắc <b>1 khách = 1 nhóm Zalo = 1 Group ID</b>. Hệ thống KHÔNG dùng Zalo OA. <b>Group ID</b> = id nhóm Zalo thật trong BeerZaloHub — dùng để gửi tin nhắn thông báo công nợ (xem tab <svg class="ico" aria-hidden="true"><use href="#i-bell"></use></svg> Thông báo).</div>' +
      '<div class="dbt-chips">' + chips + '</div>' +
      body + addBtn +
    '</div>';
  }

  /**
   * Đổi bộ lọc tab "Nhóm Zalo" (đã liên kết / chưa liên kết / tất cả).
   */
  function setGroupFilter(filter) {
    state.groupFilter = filter;
    state.groupListPage = 1;
    render();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PHASE 2K — Catalog + Mapping của BeerZaloHub
  // ═══════════════════════════════════════════════════════════════════════════
  // Mô hình: BeerPOS là MIRROR, BeerZaloHub là NGUỒN SỰ THẬT.
  //   - Danh mục nhóm: đọc từ BeerZaloHub (Catalog API).
  //   - Liên kết khách ↔ nhóm: tạo/huỷ ở BeerZaloHub (Mapping API) theo
  //     đúng thứ tự C2.8 (mirror trước → mapping sau → mới bật active).
  //   - Chỉ liên kết ACTIVE **và** đã đồng bộ mới được gửi tin (maySend).
  // ═══════════════════════════════════════════════════════════════════════════

  var P2K_API = API + '/phase2k';

  /**
   * Render tab Phase 2K.
   */
  function renderPhase2K() {
    var cfg = state.p2kConfig;
    if (!cfg) {
      return '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Đang tải cấu hình BeerZaloHub...</div>';
    }

    var catalogOk = !!(cfg.catalog && cfg.catalog.configured);
    var mappingOk = !!(cfg.mapping && cfg.mapping.configured);
    var testSendOk = !!(cfg.testSend && cfg.testSend.configured);

    // ── Banner cấu hình ──────────────────────────────────────────────────
    var configBanner =
      '<div class="dbt-sepay-status">' +
        '<span class="dbt-sepay-dot ' + (catalogOk ? 'on' : 'off') + '"></span>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="font-weight:700;font-size:13px">BeerZaloHub Catalog ' +
            (catalogOk ? 'đã cấu hình' : 'chưa cấu hình') + '</div>' +
          '<div class="dbt-muted">Đọc danh mục nhóm Zalo từ ' + esc(cfg.catalog.baseUrl) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="dbt-sepay-status">' +
        '<span class="dbt-sepay-dot ' + (mappingOk ? 'on' : 'off') + '"></span>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="font-weight:700;font-size:13px">BeerZaloHub Mapping ' +
            (mappingOk ? 'đã cấu hình' : 'chưa cấu hình') + '</div>' +
          '<div class="dbt-muted">Tạo / gỡ liên kết khách hàng ↔ nhóm Zalo</div>' +
        '</div>' +
      '</div>' +
      '<div class="dbt-sepay-status">' +
        '<span class="dbt-sepay-dot ' + (testSendOk ? 'on' : 'off') + '"></span>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="font-weight:700;font-size:13px">BeerZaloHub Test-send ' +
            (testSendOk ? 'đã cấu hình' : 'chưa cấu hình') + '</div>' +
          '<div class="dbt-muted">Gửi tin thử qua BeerZaloHub (secret riêng, quyền ghi duy nhất)</div>' +
        '</div>' +
      '</div>';

    var notConfigured = '';
    if (!catalogOk || !mappingOk || !testSendOk) {
      notConfigured =
        '<div class="dbt-hint" style="margin:12px 0;padding:8px 10px;border-left:3px solid var(--warning);background:var(--card-soft);border-radius:0 6px 6px 0">' +
          '<b>Chưa cấu hình đủ secret.</b> ' +
          (!catalogOk ? 'Catalog (đọc danh mục nhóm) ' : '') +
          (!catalogOk && !mappingOk ? 'và ' : '') +
          (!mappingOk ? 'Mapping (tạo/gỡ liên kết) ' : '') +
          (!mappingOk && !testSendOk ? 'và ' : '') +
          (!testSendOk ? 'Test-send (gửi tin thử) ' : '') +
          'chưa có secret ≥ 32 ký tự → các thao tác tương ứng sẽ bị từ chối (fail-closed). ' +
          'Đặt <code>BEERPOS_CATALOG_SECRET</code> / <code>BEERPOS_MAPPING_SECRET</code> / <code>BEERPOS_TEST_SEND_SECRET</code> rồi khởi động lại server.' +
        '</div>';
    }

    // ── Bảng liên kết ───────────────────────────────────────────────────
    var linkRows = (state.groups || []).filter(function (g) { return g.status === 'active'; });
    var linkInfo = paginate(linkRows, state.p2kLinkPage);
    var linkBody = linkRows.length
      ? '<div class="dbt-table-wrap"><table class="dbt-table dbt-table--wide"><thead><tr>' +
          '<th>Khách</th><th>Nhóm Zalo</th><th>Group ID</th><th>Đồng bộ</th><th>Có thể gửi</th>' +
          (state.isAdmin ? '<th></th>' : '') +
        '</tr></thead><tbody>' +
        linkInfo.items.map(function (g) {
          var st = state.p2kLinkStates[String(g.customer_id)] || null;
          var synced = st ? !!st.synced : !!g.mapping_id;
          var maySend = st ? !!st.maySend : (synced && g.status === 'active');
          var unknown = st && st.hubSendable === null && !synced;
          var drift = st && st.drift;
          var sendText = maySend ? (drift ? 'Có (lệch nhóm)' : 'Có') : (unknown ? 'Chưa rõ' : 'Không');
          var sendClass = maySend ? 'dbt-badge-ok' : (unknown || drift ? 'dbt-badge-warn' : 'dbt-badge-info');
          return '<tr>' +
            '<td class="dbt-name">' + esc(g.customer_name || ('#' + g.customer_id)) + '</td>' +
            '<td>' + esc(g.group_name || '—') + '</td>' +
            '<td class="dbt-muted" style="font-size:11px">' + esc(g.group_id || '—') + '</td>' +
            '<td><span class="dbt-badge ' + (synced ? 'dbt-badge-ok' : 'dbt-badge-warn') + '">' +
              (synced ? 'Đã đồng bộ' : 'Chưa đồng bộ') + '</span></td>' +
            '<td><span class="dbt-badge ' + sendClass + '">' + sendText + '</span></td>' +
            (state.isAdmin
              ? '<td style="text-align:right;white-space:nowrap">' +
                  '<button class="dbt-btn dbt-btn-sm dbt-btn-danger" onclick="p2kUnlink(' + g.customer_id + ')">Gỡ</button>' +
                '</td>'
              : '') +
          '</tr>';
        }).join('') +
        '</tbody></table></div>' + listPagerHtml('p2kLinkPage', linkInfo, 'liên kết')
      : '<div class="dbt-empty">Chưa có liên kết nào. Bấm <b>Liên kết nhóm Zalo</b> ở đầu trang để liên kết khách với nhóm.</div>';

    // Không hiển thị "Danh mục nhóm Zalo": chọn nhóm diễn ra trong modal
    // Liên kết (nút đầu trang) — modal tự đồng bộ rồi tải nhóm đang hoạt động.
    // Khối này chỉ còn cấu hình connector/mapping + bảng liên kết hiện tại.
    return '<div class="dbt-section">' +
      '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-link"></use></svg> BeerZaloHub — Liên kết</div>' +
      '<div class="dbt-section-desc">BeerZaloHub là <b>nguồn sự thật</b> về việc có gửi tin hay không. ' +
        'Cột <b>Đồng bộ</b> chỉ nói mirror BeerPOS đã lưu <code>mapping_id</code> hay chưa. ' +
        'Khi mở trang, hệ thống gắn lại id nếu nhóm Zalo trên hub trùng Group ID cục bộ. ' +
        'Cột <b>Có thể gửi</b> theo mapping đang có hiệu lực trên BeerZaloHub.</div>' +
      configBanner +
      notConfigured +
      '<div class="dbt-section-title" style="margin-top:16px">Liên kết hiện tại</div>' +
      linkBody +
    '</div>';
  }

  /**
   * Tải cấu hình + trạng thái đồng bộ của các liên kết.
   * Không tải danh mục nhóm nữa: khối "Danh mục nhóm Zalo" đã bỏ khỏi UI —
   * chọn nhóm diễn ra trong modal Liên kết (modal tự đồng bộ rồi tải).
   */
  function loadPhase2K() {
    return api(P2K_API + '/catalog/config')
      .then(function (res) {
        state.p2kConfig = res.data;
        render();
        // Cần danh sách liên kết hiện tại để biết trạng thái đồng bộ.
        return loadGroups();
      })
      .then(function () {
        return p2kLoadLinkStates();
      })
      .catch(function (e) {
        state.p2kConfig = state.p2kConfig || { catalog: { configured: false, baseUrl: '' }, mapping: { configured: false, baseUrl: '' } };
        state.p2kGroupsError = e.message;
        render();
      });
  }

  /**
   * Tải trạng thái đồng bộ (synced / maySend) của các liên kết hiện tại.
   *
   * Gọi song song theo từng khách — số lượng nhóm nhỏ nên không cần batch.
   */
  function p2kLoadLinkStates() {
    var rows = (state.groups || []).filter(function (g) { return g.status === 'active'; });
    state.p2kLinkStates = {};
    if (!rows.length) return Promise.resolve();

    return Promise.all(
      rows.map(function (g) {
        return api(P2K_API + '/mapping/' + g.customer_id)
          .then(function (res) {
            state.p2kLinkStates[String(g.customer_id)] = res.data || {};
          })
          .catch(function () {
            // Không lấy được thì dùng fallback từ `mapping_id` trong list.
            state.p2kLinkStates[String(g.customer_id)] = {
              synced: !!g.mapping_id,
              maySend: !!g.mapping_id
            };
          });
      })
    );
  }

  /**
   * Tải danh mục nhóm từ BeerZaloHub.
   */
  function p2kLoadGroups(page) {
    state.p2kGroupsLoading = true;
    state.p2kGroupsError = null;
    if (page) state.p2kPage = page;
    render();

    var q = state.p2kGroupQuery ? '?keyword=' + encodeURIComponent(state.p2kGroupQuery) + '&limit=50' : '?limit=50';
    return Promise.all([
      api(P2K_API + '/catalog/groups' + q),
      p2kLoadLinkStates()
    ]).then(function (res) {
      state.p2kGroups = res[0].data || { items: [] };
      state.p2kTotal = Number(res[0].data && res[0].data.total) || 0;
      state.p2kGroupsLoading = false;
      render();
    }).catch(function (e) {
      state.p2kGroupsLoading = false;
      state.p2kGroupsError = e.message;
      render();
    });
  }

  /**
   * Tìm kiếm danh mục (debounce nhẹ để không spam API).
   */
  var _p2kSearchTimer = null;
  function p2kSearchGroups(keyword) {
    state.p2kGroupQuery = String(keyword || '').trim();
    if (_p2kSearchTimer) clearTimeout(_p2kSearchTimer);
    _p2kSearchTimer = setTimeout(function () {
      p2kLoadGroups(1);
    }, 350);
  }

  /**
   * Kích hoạt một lần đồng bộ danh mục nhóm từ phía nhận.
   *
   * ⚠️ KHÔNG gửi `accountId` giả.
   *
   *    BeerPOS không biết UUID nội bộ của tài khoản ở phía nhận. Gửi
   *    `accountId: 'default'` là một id KHÔNG tồn tại → phía nhận trả 404
   *    ACCOUNT_NOT_FOUND → nút "Đồng bộ danh mục" LUÔN thất bại, và lỗi
   *    trông giống "không có nhóm nào" chứ không giống "yêu cầu sai".
   *
   *    Gửi body rỗng: phía nhận tự chọn tài khoản Zalo Personal đang hoạt
   *    động.
   */
  function p2kSyncCatalog(onDone) {
    var done = typeof onDone === 'function' ? onDone : function () {};
    toast(' Đang đồng bộ danh mục nhóm từ BeerZaloHub...');
    return api(P2K_API + '/catalog/sync', { method: 'POST', body: JSON.stringify({}) })
      .then(function (res) {
        var d = (res && res.data) || {};
        var status = d.status || 'accepted';
        toast(
          status === 'success'
            ? ' Đã đồng bộ danh mục nhóm Zalo'
            : ' Đã gửi yêu cầu đồng bộ (trạng thái: ' + status + ') — đang tải lại danh mục',
          status === 'success' ? 'ok' : 'err'
        );
        // Hub đồng bộ bất đồng bộ: chờ ngắn rồi tải lại catalog đã cập nhật.
        return new Promise(function (resolve) { setTimeout(resolve, 1500); })
          .then(function () { return p2kLoadGroups(1); })
          .then(function () { done(); });
      })
      .catch(function (e) {
        toast(' Đồng bộ thất bại: ' + e.message + ' — vẫn tải danh mục hiện có', 'err');
        return p2kLoadGroups(1).then(function () { done(); });
      });
  }

  /**
   * Mở modal liên kết 1 nhóm trong catalog với 1 khách hàng.
   */
  function p2kOpenLink(catalogId, nativeGroupId, groupName) {
    if (!state.isAdmin) return;

    var options = (state.customers || []).map(function (c) {
      return '<option value="' + c.id + '">' + esc(c.name) + ' (#' + c.id + ')' +
        (c.phone ? ' — ' + esc(c.phone) : '') + '</option>';
    }).join('');

    showModal('Liên kết nhóm Zalo ↔ khách hàng', '' +
      '<div class="dbt-hint" style="margin-bottom:10px;padding:8px 10px;border-left:3px solid var(--primary);background:var(--card-soft);border-radius:0 6px 6px 0">' +
        'Thứ tự an toàn: <b>BeerPOS tạo mirror</b> → <b>BeerZaloHub tạo mapping</b> → <b>BeerPOS bật active</b>. ' +
        'Chỉ khi xong bước 3, mapping mới được gửi tin. Nếu bước 2 lỗi, liên kết giữ nguyên ở trạng thái <b>chưa đồng bộ</b>.' +
      '</div>' +
      '<div class="dbt-field"><label class="dbt-label">Nhóm Zalo</label>' +
        '<input class="dbt-input" value="' + esc(groupName || '') + '" disabled></div>' +
      '<div class="dbt-field"><label class="dbt-label">Group ID</label>' +
        '<input class="dbt-input" value="' + esc(nativeGroupId || '') + '" disabled></div>' +
      '<div class="dbt-field"><label class="dbt-label">Khách hàng</label>' +
        '<select id="p2kCustomer" class="dbt-select"><option value="">— Chọn khách hàng —</option>' + options + '</select></div>' +
      '<div class="dbt-btn-row"><button class="dbt-btn dbt-btn-secondary" onclick="closeModal()">Hủy</button>' +
        '<button class="dbt-btn" style="flex:1" onclick="p2kSubmitLink(' + jsArg(catalogId) + ',' + jsArg(nativeGroupId) + ',' + jsArg(groupName) + ')">Liên kết</button></div>');
  }

  /**
   * Gửi yêu cầu liên kết khách ↔ nhóm.
   */
  function p2kSubmitLink(catalogId, nativeGroupId, groupName) {
    var sel = document.getElementById('p2kCustomer');
    var customerId = sel ? parseInt(sel.value, 10) : 0;
    if (!customerId) { toast(' Chọn khách hàng', 'err'); return; }

    api(P2K_API + '/mapping', {
      method: 'POST',
      body: JSON.stringify({
        customerId: customerId,
        groupId: nativeGroupId,
        groupName: groupName,
        conversationId: catalogId
      })
    }).then(function (res) {
      closeModal();
      toast(res.alreadyLinked ? ' Khách đã được liên kết với nhóm này' : ' Đã liên kết khách với nhóm Zalo', 'ok');
      state.p2kLinkStates[String(customerId)] = res.data || {};
      loadGroups();
      render();
    }).catch(function (e) {
      toast(' ' + e.message, 'err');
    });
  }

  /**
   * Gỡ liên kết (disable ở phía nhận theo mapping_id, rồi soft-unlink cục bộ).
   */
  function p2kUnlink(customerId) {
    if (!window.confirm('Gỡ liên kết nhóm Zalo của khách này?')) return;

    api(P2K_API + '/mapping/' + customerId + '?reason=thu-ngon-dung', { method: 'DELETE' })
      .then(function (res) {
        toast(res.localOnly ? ' Đã gỡ liên kết cục bộ (chưa từng đồng bộ với BeerZaloHub)' : ' Đã gỡ liên kết', 'ok');
        delete state.p2kLinkStates[String(customerId)];
        loadGroups();
        render();
      })
      .catch(function (e) {
        // Không gỡ cục bộ khi phía nhận lỗi → an toàn để retry.
        toast(' ' + e.message, 'err');
      });
  }

  // ── Render: Thông báo Zalo (BeerZaloHub) ───────────────────────────────
  function renderNotify() {
    var n = state.notify;
    if (!n) return '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Đang tải cấu hình thông báo...</div>';

    var sum = n.summary || {};
    // ⚠️ CP11 — OmniCall đã bị gỡ. Cấu hình thông báo giờ đọc thẳng bảng
    // `settings` (module `NotificationSettings`), nên không còn "API key" để
    // nhập. "Đã cấu hình" = cờ bật/tắt + kênh hợp lệ.
    var configured = n.channelIsKnown !== false;

    var statusHtml =
      '<div class="dbt-sepay-status">' +
        '<span class="dbt-sepay-dot ' + (configured && n.enabled ? 'on' : (configured ? 'warn' : 'off')) + '"></span>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="font-weight:700;font-size:13px">' +
            (!configured
              ? 'Kênh chưa hợp lệ — cần chọn lại kênh gửi'
              : (n.enabled
                ? 'Đang hoạt động — tự gửi tin nhắn khi ghi nhận thanh toán'
                : 'Đã cấu hình — đang TẮT gửi tin nhắn')) +
          '</div>' +
          '<div class="dbt-sepay-url" style="margin-top:3px">Kênh: ' + esc(n.channel || '—') +
            ' · Provider: ' + esc(n.provider || '—') +
          '</div>' +
        '</div>' +
      '</div>';

    var kpiHtml = '<div class="dbt-kpi-grid">' +
      '<div class="dbt-kpi"><div class="dbt-kpi-label">Tổng lần gửi</div><div class="dbt-kpi-value">' + (sum.total || 0) + '</div></div>' +
      '<div class="dbt-kpi"><div class="dbt-kpi-label">Thành công</div><div class="dbt-kpi-value" style="color:var(--color-success-text)">' + (sum.sent || 0) + '</div></div>' +
      '<div class="dbt-kpi"><div class="dbt-kpi-label">Thất bại</div><div class="dbt-kpi-value" style="color:var(--color-danger-text)">' + (sum.failed || 0) + '</div></div>' +
      '<div class="dbt-kpi"><div class="dbt-kpi-label">Bỏ qua</div><div class="dbt-kpi-value">' + (sum.skipped || 0) + '</div></div>' +
    '</div>';

    var guideHtml = '<div class="dbt-section" style="margin-bottom:12px;border-left:3px solid var(--primary)">' +
      '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-clipboard"></use></svg> Cách hoạt động</div>' +
      '<div style="font-size:13px;line-height:1.9;color:var(--text-secondary)">' +
        '<div><b>1.</b> Mỗi khách cần được liên kết với <b>một nhóm Zalo</b> (tab <b><svg class="ico" aria-hidden="true"><use href="#i-chat"></use></svg> Nhóm Zalo</b>). Nhóm do BeerZaloHub quản lý — nhóm Zalo Personal không dùng Zalo OA.</div>' +
        '<div><b>2.</b> Khi sổ công nợ ghi nhận tiền khách trả (khách quét QR hoá đơn qua Sepay, hoặc nhân viên ghi nợ tay / lệnh <b>+</b>), hệ thống tự gửi tin nhắn vào nhóm Zalo của khách: <b>đã nhận bao nhiêu, còn nợ bao nhiêu</b>.</div>' +
        '<div><b>3.</b> Khách chuyển <b>DƯ</b> → tin nhắn ghi rõ phần tiền còn dư. Khách chuyển <b>THIẾU</b> → hệ thống gạch một phần, tin nhắn báo rõ số dư còn nợ.</div>' +
        '<div><b>4.</b> Gửi tin nhắn <b>KHÔNG</b> làm hỏng việc ghi sổ công nợ — nếu BeerZaloHub lỗi, giao dịch vẫn được ghi bình thường và lỗi nằm trong bảng lịch sử bên dưới.</div>' +
      '</div>' +
    '</div>';

    var settingsHtml = '';
    if (state.isAdmin) {
      settingsHtml = '<details class="dbt-collapse"' + (configured ? '' : ' open') + ' style="margin-bottom:14px">' +
        '<summary><svg class="ico" aria-hidden="true"><use href="#i-settings"></use></svg> Cấu hình thông báo' +
          '<span class="dbt-collapse__count' + (configured ? ' is-muted' : '') + '">' + (configured ? '✓' : '!') + '</span>' +
        '</summary>' +
        '<div class="dbt-collapse__body">' +
          '<div class="dbt-field" style="margin-top:12px">' +
            '<label class="dbt-label">Tiêu đề tin nhắn</label>' +
            '<input id="omiTitle" class="dbt-input" type="text" value="' + esc(n.title || '') + '">' +
          '</div>' +
          '<div class="dbt-sepay-row">' +
            '<span class="dbt-sepay-row-label">Tự động gửi tin nhắn khi ghi nhận thanh toán</span>' +
            '<button class="dbt-sepay-toggle' + (n.enabled ? ' on' : '') + '" id="omiEnabled" onclick="toggleNotifyEnabled()"></button>' +
          '</div>' +
          '<div class="dbt-sepay-row">' +
            '<span class="dbt-sepay-row-label">Gửi cả khi ghi nợ tay (lệnh −)</span>' +
            '<button class="dbt-sepay-toggle' + (n.notifyManualDebt ? ' on' : '') + '" id="omiManualDebt" onclick="toggleNotifyManualDebt()"></button>' +
          '</div>' +
          '<div class="dbt-sepay-row">' +
            '<span class="dbt-sepay-row-label">Cảnh báo vỏ thất lạc qua Zalo (KEG_LOST)</span>' +
            '<button class="dbt-sepay-toggle' + (n.kegLostNotifyEnabled !== false ? ' on' : '') + '" id="omiKegLost" onclick="toggleNotifyKegLost()"></button>' +
          '</div>' +
          '<div class="dbt-field" style="margin-top:12px">' +
            '<label class="dbt-label" for="kegLostBody">Nội dung cảnh báo vỏ thiếu</label>' +
            '<div class="dbt-hint" style="margin:4px 0 8px">Đây là toàn bộ câu chữ khách đọc trên Zalo. Sửa rồi bấm Lưu. Biến được thay bằng số thật khi gửi: ' +
              '<code>{{lost_kegs}}</code> <code>{{customer_name}}</code> <code>{{holding_before}}</code> <code>{{delivered_kegs}}</code> <code>{{returned_empty}}</code> <code>{{full_in_stock}}</code> <code>{{delivery_id}}</code> <code>{{driver_username}}</code>.' +
            '</div>' +
            (state.kegLostTemplateError
              ? '<div class="dbt-hint" style="color:var(--color-danger-text)">' + esc(state.kegLostTemplateError) + '</div>'
              : '<textarea id="kegLostBody" class="dbt-input" rows="12" style="width:100%;font-family:inherit;line-height:1.45;resize:vertical">' +
                  esc((state.kegLostTemplate && state.kegLostTemplate.body) || '') +
                '</textarea>') +
          '</div>' +
          '<div class="dbt-action-bar">' +
            '<button class="dbt-btn" onclick="saveNotifySettings()"><svg class="ico" aria-hidden="true"><use href="#i-save"></use></svg> Lưu cấu hình</button>' +
            '<button class="dbt-btn dbt-btn-secondary" onclick="openNotifyTestSendModal()"><svg class="ico" aria-hidden="true"><use href="#i-mail"></use></svg> Gửi tin thử</button>' +
          '</div>' +
        '</div>' +
      '</details>';
    }

    // Lịch sử gửi
    var hist = state.notifyHistory;
    var items = (hist && hist.items) || [];

    // ── Tin chưa gửi (giao dịch đã gạch nợ nhưng không có log thông báo) ──
    //    CHỈ LIỆT KÊ — không tự động gửi. Nhân viên bấm "Gửi lại" từng dòng.
    var missing = state.notifyMissing || [];
    var missingInfo = paginate(missing, state.notifyMissingPage);
    var missingHtml = '';
    if (state.isAdmin) {
      missingHtml =
        '<details class="dbt-collapse"' + (missing.length ? ' open' : '') + ' style="margin-top:12px">' +
          '<summary><svg class="ico" aria-hidden="true"><use href="#i-postbox"></use></svg> Tin chưa gửi' +
            (missing.length
              ? '<span class="dbt-collapse__count">' + missing.length + '</span>'
              : '<span class="dbt-collapse__count is-muted">0</span>') +
          '</summary>' +
          '<div class="dbt-collapse__body">' +
            (missing.length
              ? '<div class="dbt-hint" style="margin:12px 0 0;padding:8px 10px;border-left:3px solid var(--primary);background:var(--card-soft);border-radius:0 6px 6px 0">' +
                'Các giao dịch đã gạch nợ nhưng tin thông báo chưa tới khách (VD: server restart đúng lúc gửi). <b>Bấm "Gửi lại"</b> để gửi tin cho từng khách.' +
              '</div>' +
              '<div class="dbt-table-wrap" style="margin-top:12px"><table class="dbt-table dbt-table--wide"><thead><tr>' +
                '<th>Thời gian</th><th>Khách</th><th>Nhóm Zalo</th>' +
                '<th style="text-align:right">Số tiền</th><th style="text-align:right">Còn nợ</th>' +
                '<th></th>' +
              '</tr></thead><tbody>' +
              missingInfo.items.map(function (m) {
                return '<tr>' +
                  '<td style="font-size:11.5px;white-space:nowrap">' + esc(fmtDateTime(m.transactionDate)) + '</td>' +
                  '<td class="dbt-name">' + esc(m.customerName) + '</td>' +
                  '<td class="dbt-muted">' + esc(m.groupName || ' Chưa liên kết nhóm') + '</td>' +
                  '<td class="dbt-mono" style="text-align:right">' + money(m.amount) + '</td>' +
                  '<td class="dbt-mono" style="text-align:right">' + money(m.balanceAfter) + '</td>' +
                  '<td style="text-align:right"><button class="dbt-btn dbt-btn-sm" onclick="resendNotify(' + m.txId + ', ' + jsArg(m.customerName) + ')"><svg class="ico" aria-hidden="true"><use href="#i-upload"></use></svg> Gửi lại</button></td>' +
                '</tr>';
              }).join('') +
              '</tbody></table></div>' + listPagerHtml('notifyMissingPage', missingInfo, 'tin')
              : '<div class="dbt-empty" style="margin-top:12px"><svg class="ico" aria-hidden="true"><use href="#i-check-circle"></use></svg> Không có tin nào bị mất</div>') +
          '</div>' +
        '</details>';
    }

    // ── Provider status (KHÔNG hiển thị credential) ──────────────────────
    var ps = state.notifyProviderStatus;
    var providerStatusHtml = '';
    if (ps) {
      var pDot = ps.simulated ? 'warn' : (ps.available ? 'on' : 'off');
      var pLabel = ps.simulated
        ? 'Provider MÔ PHỎNG (LOCAL) — tin nhắn KHÔNG được gửi vào Zalo thật'
        : (ps.available
          ? 'Provider "' + (ps.configuredProvider || ps.provider) + '" đang hoạt động'
          : 'Provider "' + (ps.configuredProvider || ps.provider) + '" không khả dụng');
      providerStatusHtml =
        '<div class="dbt-sepay-status" style="margin-bottom:12px">' +
          '<span class="dbt-sepay-dot ' + pDot + '"></span>' +
          '<div style="flex:1;min-width:0">' +
            '<div style="font-weight:700;font-size:13px">' + esc(pLabel) + '</div>' +
            '<div class="dbt-sepay-url" style="margin-top:3px">' +
              'Provider: <b>' + esc(ps.configuredProvider || ps.provider || '—') + '</b>' +
              (ps.configured === false ? ' ·  Chưa cấu hình' : '') +
              (ps.reason ? ' · ' + esc(ps.reason) : '') +
            '</div>' +
          '</div>' +
          '<button class="dbt-btn dbt-btn-sm dbt-btn-secondary" onclick="checkProviderConnection()"><svg class="ico" aria-hidden="true"><use href="#i-plug"></use></svg> Kiểm tra</button>' +
        '</div>';
    }

    // ── Chọn kênh gửi (provider) ──────────────────────────────────────
    // ⚠️ CP11 — chuỗi dự phòng (BeerZaloHub → OmniCall) đã bị gỡ. Hệ thống
    //    điều phối DUY NHẤT là BeerZaloHub; khi connector Zalo mất session,
    //    việc dự phòng là Manual Group Relay ở phía BeerZaloHub.
    var providerSwitchHtml = '';
    if (state.isAdmin) {
      var currentProvider = n.provider || 'beer_zalo_hub';

      var providerLabels = {
        beer_zalo_hub: 'BeerZaloHub (kênh duy nhất)',
        gateway: 'BeerPOS Zalo Gateway',
        mock: 'Mô phỏng (KHÔNG gửi tin thật)',
        disabled: 'Tắt hoàn toàn'
      };

      var providerOptions = ['beer_zalo_hub', 'gateway', 'mock', 'disabled']
        .map(function (key) {
          var sel = currentProvider === key ? ' selected' : '';
          return '<option value="' + key + '"' + sel + '>' +
            esc(providerLabels[key] || key) + '</option>';
        }).join('');

      providerSwitchHtml =
        '<details class="dbt-collapse" style="margin-bottom:14px">' +
          '<summary><svg class="ico" aria-hidden="true"><use href="#i-plug"></use></svg> Kênh gửi tin nhắn' +
            '<span class="dbt-collapse__count">' + esc(currentProvider) + '</span>' +
          '</summary>' +
          '<div class="dbt-collapse__body">' +
            '<div class="dbt-field" style="margin-top:12px">' +
              '<label class="dbt-label">Đang dùng kênh</label>' +
              '<select id="notifyProviderSelect" class="dbt-input">' + providerOptions + '</select>' +
              '<div class="dbt-hint">' +
                '<svg class="ico" aria-hidden="true"><use href="#i-info"></use></svg> ' +
                'BeerZaloHub là kênh điều phối duy nhất. Khi connector Zalo mất phiên, ' +
                'nhân viên chuyển tin bằng <b>Manual Group Relay</b> ở phía BeerZaloHub.' +
              '</div>' +
            '</div>' +
            '<div class="dbt-action-bar" style="margin-top:10px">' +
              '<button class="dbt-btn" onclick="switchNotifyProvider()"><svg class="ico" aria-hidden="true"><use href="#i-check"></use></svg> Áp dụng kênh</button>' +
            '</div>' +
          '</div>' +
        '</details>';
    }

    // ── Hàng đợi thông báo (durable queue) ─────────────────────────────
    var jobQueueHtml = renderJobQueue();
    var histInfo = paginate(items, state.notifyHistoryPage);
    var historyHtml =
      '<details class="dbt-collapse" style="margin-top:12px">' +
        '<summary><svg class="ico" aria-hidden="true"><use href="#i-send"></use></svg> Lịch sử gửi tin nhắn' +
          '<span class="dbt-collapse__count is-muted">' + items.length + '</span>' +
        '</summary>' +
        '<div class="dbt-collapse__body">' +
        (items.length
          ? '<div class="dbt-table-wrap" style="margin-top:12px"><table class="dbt-table dbt-table--wide"><thead><tr>' +
            '<th>Thời gian</th><th>Khách</th><th>Loại</th>' +
            '<th style="text-align:right">Số tiền</th><th style="text-align:right">Số dư sau</th>' +
            '<th>Trạng thái</th><th>Ghi chú</th>' +
            '</tr></thead><tbody>' +
            histInfo.items.map(function (x) {
              var isKegLost = x.event_type === 'keg_lost';
              var badge = x.status === 'sent'
                ? '<span class="dbt-badge dbt-badge-ok">Đã gửi</span>'
                : (x.status === 'failed'
                  ? '<span class="dbt-badge dbt-badge-crit">Lỗi</span>'
                  : '<span class="dbt-badge dbt-badge-warn">Bỏ qua</span>');
              var eventLabel = isKegLost
                ? '<span class="dbt-badge dbt-badge-warn">Vỏ thất lạc</span>'
                : esc(x.event_type || '');
              return '<tr>' +
                '<td style="font-size:11.5px;white-space:nowrap">' + esc(fmtDateTime(x.created_at)) + '</td>' +
                '<td class="dbt-name">' + esc(x.customer_name || x.customer_ref_name || '—') + '</td>' +
                '<td class="dbt-muted">' + eventLabel + '</td>' +
                '<td class="dbt-mono" style="text-align:right">' + (isKegLost ? '—' : money(x.amount)) + '</td>' +
                '<td class="dbt-mono" style="text-align:right">' + (isKegLost ? '—' : money(x.balance_after)) + '</td>' +
                '<td>' + badge + '</td>' +
                '<td class="dbt-muted" style="font-size:11px">' + esc(x.error || '') + '</td>' +
              '</tr>';
            }).join('') +
            '</tbody></table></div>' + listPagerHtml('notifyHistoryPage', histInfo, 'tin nhắn')
          : '<div class="dbt-empty" style="margin-top:12px"><svg class="ico" aria-hidden="true"><use href="#i-inbox"></use></svg> Chưa có tin nhắn nào được gửi</div>') +
        '</div>' +
      '</details>';

    return '<div class="dbt-section">' +
      '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-bell"></use></svg> Thông báo công nợ qua Zalo</div>' +
      '<div class="dbt-section-desc">Tự động báo khách trong nhóm Zalo khi sổ công nợ ghi nhận tiền — khách biết ngay đã nhận bao nhiêu và còn nợ bao nhiêu.</div>' +
      providerStatusHtml +
      providerSwitchHtml +
      settingsHtml +
      statusHtml +
      guideHtml +
      kpiHtml +
      jobQueueHtml +
      missingHtml +
      historyHtml +
    '</div>';
  }

  // ── Render: Hàng đợi thông báo (durable queue) ─────────────────────────
  //  Hiển thị các job thông báo đang chờ / lỗi / đã gửi, kèm nút gửi lại.
  var JOB_STATUS_LABEL = {
    queued: 'Đang chờ',
    processing: 'Đang xử lý',
    sent: 'Đã gửi',
    retry: 'Chờ thử lại',
    failed: 'Lỗi',
    no_group: 'Chưa có nhóm',
    cancelled: 'Đã huỷ',
    unknown: 'Không xác định',
  };

  function jobBadge(status) {
    var cls = 'dbt-badge-info';
    if (status === 'sent') cls = 'dbt-badge-ok';
    else if (status === 'failed') cls = 'dbt-badge-crit';
    else if (status === 'retry' || status === 'unknown' || status === 'no_group') cls = 'dbt-badge-warn';
    else if (status === 'cancelled') cls = 'dbt-badge';
    var label = JOB_STATUS_LABEL[status] || status || '-';
    return '<span class="dbt-badge ' + cls + '">' + esc(label) + '</span>';
  }


  // Số thông báo hiển thị mỗi trang ở Hàng đợi (tránh đổ hàng trăm dòng một lần)
  var JOB_PAGE_SIZE = LIST_PAGE_SIZE;

  // Query phân trang cho API /notify/jobs (limit + offset), kèm bộ lọc trạng thái
  function notifyJobsUrl() {
    var page = Math.max(1, parseInt(state.notifyJobPage, 10) || 1);
    var offset = (page - 1) * JOB_PAGE_SIZE;
    var q = '/notify/jobs?limit=' + JOB_PAGE_SIZE + '&offset=' + offset;
    if (state.notifyJobFilter) q += '&status=' + encodeURIComponent(state.notifyJobFilter);
    return q;
  }

  function renderJobQueue() {
    var data = state.notifyJobs;
    var sum = state.notifyJobSummary || {};

    var kpi =
      '<div class="dbt-kpi-grid">' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Tổng job</div><div class="dbt-kpi-value">' + (sum.total || 0) + '</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Đã gửi</div><div class="dbt-kpi-value" style="color:var(--color-success-text)">' + (sum.sent || 0) + '</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Đang chờ</div><div class="dbt-kpi-value">' + ((sum.queued || 0) + (sum.processing || 0) + (sum.retry || 0)) + '</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Lỗi</div><div class="dbt-kpi-value" style="color:var(--color-danger-text)">' + ((sum.failed || 0) + (sum.unknown || 0)) + '</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Chưa có nhóm</div><div class="dbt-kpi-value">' + (sum.no_group || 0) + '</div></div>' +
      '</div>';

    var filters = [
      { id: '', label: 'Tất cả', count: sum.total || 0 },
      { id: 'queued,processing,retry', label: 'Đang chờ', count: (sum.queued || 0) + (sum.processing || 0) + (sum.retry || 0) },
      { id: 'sent', label: 'Thành công', count: sum.sent || 0 },
      { id: 'failed', label: 'Lỗi', count: sum.failed || 0 },
      { id: 'no_group', label: 'Chưa có nhóm', count: sum.no_group || 0 },
      { id: 'unknown', label: 'Không xác định', count: sum.unknown || 0 },
    ];
    var chips = filters.map(function (f) {
      return '<button class="dbt-chip' + (state.notifyJobFilter === f.id ? ' active' : '') +
        '" aria-pressed="' + (state.notifyJobFilter === f.id ? 'true' : 'false') + '" onclick="setNotifyJobFilter(' + jsArg(f.id) + ')">' + esc(f.label) +
        '<span class="dbt-chip-count">' + f.count + '</span></button>';
    }).join('');


    var items = (data && data.items) || [];
    var rowsHtml = items.length
      ? '<div class="dbt-table-wrap" style="margin-top:12px"><table class="dbt-table dbt-table--wide"><thead><tr>' +
        '<th>Thời gian</th><th>Khách</th><th>Loại</th><th>Group ID</th>' +
        '<th style="text-align:right">Giá trị</th><th>Provider</th>' +
        '<th>Trạng thái</th><th style="text-align:right">Lần thử</th><th></th>' +
        '</tr></thead><tbody>' +
        items.map(function (j) {
          var isKegLost = j.event_type === 'keg_lost' || j.phase2k_event_type === 'KEG_LOST';
          var canRetry = j.status !== 'sent' && j.status !== 'cancelled';
          var retryBtn = '';
          if (canRetry) {
            var isUnknown = j.status === 'unknown';
            retryBtn = '<button class="dbt-btn dbt-btn-sm" onclick="retryNotifyJob(' + j.id + ', ' +
              (isUnknown ? 'true' : 'false') + ')"><svg class="ico" aria-hidden="true"><use href="#i-upload"></use></svg> Gửi lại</button>';
          }
          var err = j.last_error
            ? '<div class="dbt-hint" style="margin:2px 0 0;font-size:10.5px;color:var(--color-danger-text)">' + esc(j.last_error) + '</div>'
            : '';
          var typeCell = isKegLost
            ? '<span class="dbt-badge dbt-badge-warn">Vỏ thất lạc</span>'
            : '<span class="dbt-muted" style="font-size:11px">' + esc(j.event_type || 'payment') + '</span>';
          var valueCell = isKegLost
            ? (j.keg_lost_kegs ? ('−' + j.keg_lost_kegs + ' vỏ') : '—')
            : money(j.amount);
          return '<tr>' +
            '<td style="font-size:11.5px;white-space:nowrap">' + esc(fmtDateTime(j.created_at)) + '</td>' +
            '<td class="dbt-name">' + esc(j.customer_name || j.customer_ref_name || ('#' + j.customer_id)) + '</td>' +
            '<td>' + typeCell + '</td>' +
            '<td class="dbt-muted" style="font-size:11px">' + esc(j.group_id || '—') + '</td>' +
            '<td class="dbt-mono" style="text-align:right">' + valueCell + '</td>' +
            '<td class="dbt-muted" style="font-size:11px">' + esc(j.provider || '—') + '</td>' +
            '<td>' + jobBadge(j.status) + err + '</td>' +
            '<td class="dbt-mono" style="text-align:right">' + (j.attempts || 0) + '/' + (j.max_attempts || 5) + '</td>' +
            '<td style="text-align:right">' + retryBtn + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<div class="dbt-empty" style="margin-top:12px"><svg class="ico" aria-hidden="true"><use href="#i-inbox"></use></svg> Chưa có job thông báo nào</div>';

    // ── Phân trang: chỉ 1 trang JOB_PAGE_SIZE dòng mỗi lần ──
    var totalJobs = data && typeof data.total === 'number' ? data.total : items.length;
    var pageSize = (data && data.limit) || JOB_PAGE_SIZE;
    var totalPages = Math.max(1, Math.ceil(totalJobs / pageSize));
    var curPage = Math.min(Math.max(1, parseInt(state.notifyJobPage, 10) || 1), totalPages);
    var fromRow = totalJobs ? (curPage - 1) * pageSize + 1 : 0;
    var toRow = Math.min(totalJobs, curPage * pageSize);
    var pagerHtml = totalJobs
      ? '<div class="dbt-btn-row" style="margin-top:12px;flex-wrap:wrap;gap:8px;align-items:center">' +
          '<span class="dbt-muted" style="font-size:12px">Hiển thị ' + fromRow + '–' + toRow + ' / ' + totalJobs + ' thông báo · Trang ' + curPage + '/' + totalPages + '</span>' +
          '<button class="dbt-btn dbt-btn-sm dbt-btn-secondary"' + (curPage <= 1 ? ' disabled' : '') + ' onclick="setNotifyJobPage(' + (curPage - 1) + ')">← Trang trước</button>' +
          '<button class="dbt-btn dbt-btn-sm dbt-btn-secondary"' + (curPage >= totalPages ? ' disabled' : '') + ' onclick="setNotifyJobPage(' + (curPage + 1) + ')">Trang sau →</button>' +
        '</div>'
      : '';

    return '<details class="dbt-collapse" style="margin-top:12px" open>' +
      '<summary><svg class="ico" aria-hidden="true"><use href="#i-receipt"></use></svg> Hàng đợi thông báo' +
        '<span class="dbt-collapse__count">' + (sum.total || 0) + '</span>' +
      '</summary>' +
      '<div class="dbt-collapse__body">' +
        '<div class="dbt-hint" style="margin:12px 0 0;padding:8px 10px;border-left:3px solid var(--primary);background:var(--card-soft);border-radius:0 6px 6px 0">' +
          'Mỗi lần ghi nhận thanh toán sẽ tạo <b>1 job</b> trong hàng đợi bền vững. Worker nền tự gửi & thử lại khi lỗi. ' +
          'Job đã gửi thành công <b>không</b> gửi lại được (tránh gửi trùng cho khách).' +
        '</div>' +
        kpi +
        '<div class="dbt-chips" style="margin-top:12px">' + chips + '</div>' +
        rowsHtml +
        pagerHtml +
      '</div>' +
    '</details>';
  }


  /**
   * Đổi bộ lọc trạng thái của hàng đợi thông báo.
   */
  function setNotifyJobFilter(status) {
    state.notifyJobFilter = status || '';
    state.notifyJobPage = 1;
    loadNotifyJobs();
  }

  /**
   * Chuyển trang Hàng đợi thông báo (trang đầu = 1).
   */
  function setNotifyJobPage(page) {
    var p = parseInt(page, 10) || 1;
    state.notifyJobPage = Math.max(1, p);
    loadNotifyJobs();
  }

  /**
   * Gửi lại 1 job thông báo.
   *
   *  Job trạng thái 'unknown' (không xác định kết quả) → BẮT BUỘC xác nhận
   *    mạnh hơn vì tin có thể đã tới khách → gửi lại có thể gây TRÙNG.
   */
  function retryNotifyJob(jobId, isUnknown) {
    var msg = isUnknown
      ? 'Job này đang ở trạng thái "không xác định" — tin CÓ THỂ đã gửi tới khách.\n\n' +
        'Gửi lại có thể gây thông báo TRÙNG. Chỉ tiếp tục nếu bạn đã kiểm tra nhóm Zalo và chắc chắn khách chưa nhận tin.\n\nTiếp tục?'
      : 'Gửi lại thông báo công nợ cho khách này?';
    if (!window.confirm(msg)) return;

    api(API + '/notify/jobs/' + jobId + '/retry', {
      method: 'POST',
      body: JSON.stringify({ force: isUnknown === true }),
    })
      .then(function () {
        toast(' Đã đưa job vào hàng đợi gửi lại', 'ok');
        loadNotifyJobs();
      })
      .catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  /**
   * Kiểm tra kết nối provider (không gửi tin).
   */
  function checkProviderConnection() {
    toast(' Đang kiểm tra kết nối provider…');
    api(API + '/notify/provider-status')
      .then(function (res) {
        var d = res.data || {};
        state.notifyProviderStatus = d;
        render();
        toast(d.available ? ' Provider sẵn sàng: ' + (d.configuredProvider || d.provider) : ' ' + (d.reason || 'Provider không khả dụng'), d.available ? 'ok' : 'err');
      })
      .catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  // ── Render: Cài đặt Zalo (gộp Nhóm Zalo + BeerZaloHub + Thông báo) ─────
  // Đầu trang là thanh thao tác: nút chính "Liên kết nhóm Zalo" (mở modal —
  // modal tự đồng bộ danh mục rồi chỉ hiện nhóm đang hoạt động) + nút phụ
  // "Đồng bộ & tải lại". Không còn khối "Danh mục nhóm Zalo" riêng.
  //   1) Liên kết khách ↔ nhóm   2) Trạng thái đồng bộ   3) Thông báo
  // Các hàm render con được tái dùng nguyên vẹn để không đổi logic gửi tin.
  function renderZaloHub() {
    var topBar = state.isAdmin
      ? '<div class="dbt-btn-row" style="margin-bottom:12px;flex-wrap:wrap;gap:8px">' +
          '<button class="dbt-btn" onclick="openGroupModal()"><svg class="ico" aria-hidden="true"><use href="#i-plus"></use></svg> Liên kết nhóm Zalo</button>' +
          '<button class="dbt-btn dbt-btn-secondary" onclick="p2kSyncCatalog()"><svg class="ico" aria-hidden="true"><use href="#i-refresh"></use></svg> Đồng bộ &amp; tải lại</button>' +
        '</div>'
      : '';
    var step1 = '<div class="dbt-section-title" style="margin-top:4px"><svg class="ico" aria-hidden="true"><use href="#i-link"></use></svg> 1 · Liên kết khách ↔ nhóm Zalo</div>' +
      renderGroups();
    var step2 = '<div class="dbt-section-title" style="margin-top:18px"><svg class="ico" aria-hidden="true"><use href="#i-refresh"></use></svg> 2 · Trạng thái đồng bộ BeerZaloHub</div>' +
      renderPhase2K();
    var step3 = '<div class="dbt-section-title" style="margin-top:18px"><svg class="ico" aria-hidden="true"><use href="#i-bell"></use></svg> 3 · Thông báo công nợ</div>' +
      renderNotify();
    return topBar + step1 + step2 + step3;
  }

  /** Nạp cả 3 khối của trang Cài đặt Zalo (danh mục/phase2k rồi thông báo). */
  function loadZaloHub() {
    if (state.zaloHubLoading) return Promise.resolve();
    state.zaloHubLoading = true;
    return loadPhase2K()
      .then(function () { return loadNotify(); })
      .catch(function () { /* loadPhase2K/loadNotify đã tự toast + render lỗi */ })
      .then(function () { state.zaloHubLoading = false; });
  }

  // ── Render: Permissions ────────────────────────────────────────────────
  function renderPermissions() {
    var p = state.permissions || { permissions: [], staff: [] };
    var perms = p.permissions || [];
    var staff = p.staff || [];

    var permInfo = paginate(perms, state.permPage);
    var body = perms.length
      ? '<div class="dbt-table-wrap"><table class="dbt-table dbt-table--wide"><thead><tr>' +
        '<th>Nhân viên</th><th>Khách</th><th>Ghi thanh toán</th><th>Trạng thái</th>' +
        (state.isAdmin ? '<th></th>' : '') +
        '</tr></thead><tbody>' +
        permInfo.items.map(function (x) {
          return '<tr>' +
            '<td class="dbt-name">' + esc(x.staff_id) + '</td>' +
            '<td>' + esc(x.customer_name || ('#' + x.customer_id)) + '</td>' +
            '<td>' + (Number(x.can_record_payment) === 1 ? ' Có' : ' Không') + '</td>' +
            '<td><span class="dbt-badge ' + (x.status === 'active' ? 'dbt-badge-ok' : 'dbt-badge-warn') + '">' + esc(x.status) + '</span></td>' +
            (state.isAdmin ? '<td style="text-align:right"><button class="dbt-btn dbt-btn-danger dbt-btn-sm" onclick="revokePerm(' + jsArg(x.staff_id) + ',' + x.customer_id + ')">Thu hồi</button></td>' : '') +
          '</tr>';
        }).join('') +
        '</tbody></table></div>' + listPagerHtml('permPage', permInfo, 'phân quyền')
      : '<div class="dbt-empty">Chưa phân quyền cho nhân viên nào</div>';

    var addBtn = state.isAdmin && staff.length
      ? '<div class="dbt-btn-row" style="margin-top:12px">' +
        '<button class="dbt-btn" onclick="openPermModal()"><svg class="ico" aria-hidden="true"><use href="#i-plus"></use></svg> Phân quyền nhân viên</button></div>'
      : '';

    return '<div class="dbt-section">' +
      '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-key"></use></svg> Phân quyền nhân viên</div>' +
      '<div class="dbt-section-desc">Nhân viên chỉ ghi được thanh toán / ghi nợ cho khách hàng được phân công. Quản trị viên có toàn quyền.</div>' +
      body + addBtn +
    '</div>';
  }

  // ── Render: Reconciliation ─────────────────────────────────────────────
  function renderReconciliation() {
    var r = state.reconciliation;
    if (!r) return '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Đang chạy đối soát...</div>';

    var s = r.summary || {};
    var issues = r.issues || [];

    var issueInfo = paginate(issues, state.reconPage);
    var issueRows = issues.length
      ? '<div class="dbt-table-wrap"><table class="dbt-table dbt-table--wide"><thead><tr>' +
        '<th>Mức độ</th><th>Loại</th><th>Chi tiết</th><th style="text-align:right">Giá trị</th>' +
        '</tr></thead><tbody>' +
        issueInfo.items.map(function (i) {
          var sev = i.severity === 'critical' ? 'dbt-badge-crit' : (i.severity === 'warning' ? 'dbt-badge-warn' : 'dbt-badge-info');
          var sevTxt = i.severity === 'critical' ? 'Nghiêm trọng' : (i.severity === 'warning' ? 'Cảnh báo' : 'Thông tin');
          return '<tr>' +
            '<td><span class="dbt-badge ' + sev + '">' + sevTxt + '</span></td>' +
            '<td class="dbt-muted">' + esc(i.type) + '</td>' +
            '<td>' + esc(i.message) + '</td>' +
            '<td class="dbt-mono" style="text-align:right">' + money(i.amount || 0) + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>' + listPagerHtml('reconPage', issueInfo, 'lỗi')
      : '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-check-circle"></use></svg> Không phát hiện sai lệch</div>';

    return '<div class="dbt-section">' +
      '<div class="dbt-section-title"><svg class="ico" aria-hidden="true"><use href="#i-search"></use></svg> Đối soát sổ công nợ</div>' +
      '<div class="dbt-section-desc">Đối chiếu đơn hàng DELIVERED với bút toán ORDER_DEBT, phát hiện giao dịch trùng và số dư không khớp.</div>' +
      '<div class="dbt-kpi-grid">' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Tổng lỗi</div><div class="dbt-kpi-value">' + (s.total || 0) + '</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Nghiêm trọng</div><div class="dbt-kpi-value red">' + (s.critical || 0) + '</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Cảnh báo</div><div class="dbt-kpi-value orange">' + (s.warning || 0) + '</div></div>' +
        '<div class="dbt-kpi"><div class="dbt-kpi-label">Thiếu bút toán</div><div class="dbt-kpi-value">' + (s.missingOrderDebt || 0) + '</div></div>' +
      '</div>' +
      (state.isAdmin && (s.total || 0) > 0
        ? '<div class="dbt-btn-row" style="margin-bottom:12px">' +
          '<button class="dbt-btn" onclick="applyReconciliation()"><svg class="ico" aria-hidden="true"><use href="#i-tool"></use></svg> Xử lý tự động (có audit log)</button></div>'
        : '') +
      issueRows +
    '</div>';
  }

  // ── Render shell ───────────────────────────────────────────────────────
  var TABS = [
    { id: 'overview', label: ' Tổng quan' },
    { id: 'customers', label: ' Khách hàng' },
    { id: 'sepay', label: ' Sepay' },
    { id: 'zalohub', label: ' Cài đặt Zalo' },
    { id: 'permissions', label: ' Phân quyền' },
    { id: 'reconciliation', label: ' Đối soát' },
  ];

  // Mô tả ngắn cho từng tab → hiển thị ngay dưới dãy tab,
  // giúp người dùng biết mình đang ở đâu và tab này dùng để làm gì.
  var TAB_DESC = {
    overview: 'Số tổng công nợ, nợ phát sinh & tiền thu hôm nay. Ghi nhanh thu tiền / ghi nợ tại đây.',
    customers: 'Danh sách khách đang nợ. Bấm vào 1 khách để xem chi tiết & thu tiền.',
    sepay: 'Cấu hình kết nối ngân hàng SePay để tự động gạch nợ khi khách chuyển khoản.',
    groups: 'Liên kết từng khách với nhóm Zalo để gửi thông báo công nợ tự động.',
    phase2k: 'Danh mục nhóm Zalo & liên kết khách hàng theo chuẩn BeerZaloHub (nguồn sự thật bên nhận).',
    notify: 'Cấu hình thông báo để tự động báo khách trong nhóm Zalo khi ghi nhận thanh toán.',
    zalohub: 'Bấm Liên kết nhóm Zalo ở đầu trang để gán khách với nhóm → kiểm tra trạng thái đồng bộ → bật thông báo. Tất cả thao tác Zalo nằm trên một trang.',
    permissions: 'Phân quyền nhân viên được ghi thanh toán / ghi nợ cho từng khách hàng.',
    reconciliation: 'Đối chiếu đơn hàng với bút toán sổ công nợ, phát hiện sai lệch.',
  };

  // ── Giữ vị trí cuộn khi render lại ─────────────────────────────────────
  // render() cũ thay toàn bộ #app (kèm <main id="main"> là vùng cuộn chính)
  // nên khung cuộn bị tạo lại từ đầu → trình duyệt đưa về đầu trang mỗi lần
  // chuyển trang. Cách triệt để: GIỮ NGUYÊN phần tử <main id="main">, chỉ
  // thay innerHTML bên trong nó — scrollTop tự được giữ. Chỉ các lần vẽ
  // "đổi ngữ cảnh" (đổi tab / mở chi tiết khách, gọi render(false)) mới vẽ
  // lại toàn bộ và đưa về đầu trang. Fallback (không có getContent) dùng
  // lưu/khôi phục scrollTop như trước.
  function captureScroll() {
    var main = document.getElementById('main');
    var bodyWrap = document.querySelector('.app-body');
    return {
      mainTop: main ? main.scrollTop : 0,
      bodyTop: bodyWrap ? bodyWrap.scrollTop : 0,
      winY: window.scrollY || document.documentElement.scrollTop || 0,
    };
  }

  function restoreScroll(saved) {
    if (!saved) return;
    var main = document.getElementById('main');
    if (main) main.scrollTop = saved.mainTop;
    var bodyWrap = document.querySelector('.app-body');
    if (bodyWrap) bodyWrap.scrollTop = saved.bodyTop;
    window.scrollTo(0, saved.winY);
  }

  function render(keepScroll) {
    var savedScroll = keepScroll === false ? null : captureScroll();
    var tabsHtml = TABS.map(function (t) {
      var isActive = state.tab === t.id ||
        (t.id === 'zalohub' && ['groups', 'phase2k', 'notify'].indexOf(state.tab) >= 0);
      return '<button class="dbt-tab' + (isActive ? ' active' : '') + '" onclick="showTab(\'' + t.id + '\')">' + t.label + '</button>';
    }).join('');

    var body = '';
    if (state.tab === 'overview') body = renderOverview();
    else if (state.tab === 'customers') body = renderCustomers();
    else if (state.tab === 'detail') body = renderDetail();
    else if (state.tab === 'sepay') body = renderSepay();
    else if (state.tab === 'zalohub' || state.tab === 'groups' || state.tab === 'phase2k' || state.tab === 'notify') body = renderZaloHub();
    else if (state.tab === 'permissions') body = renderPermissions();
    else if (state.tab === 'reconciliation') body = renderReconciliation();

    // Dải mô tả tab (ẩn ở tab "detail" vì có tiêu đề riêng của khách)
    var descHtml = (state.tab !== 'detail' && TAB_DESC[state.tab])
      ? '<div class="dbt-tab-desc">' + esc(TAB_DESC[state.tab]) + '</div>'
      : '';

    var pageInner =
      '<div class="dbt-page">' +
        '<div class="dbt-tabs">' + tabsHtml + '</div>' +
        descHtml +
        '<div id="dbtBody">' + body + '</div>' +
      '</div>';

    // Giữ khung cuộn #main: khi chuyển trang (keepScroll !== false) và đã có
    // #main từ lần vẽ trước, chỉ thay nội dung bên trong nó — trình duyệt
    // giữ nguyên scrollTop, không nhảy về đầu trang.
    var existingMain = keepScroll === false ? null : document.getElementById('main');
    if (existingMain && typeof getContent === 'function') {
      existingMain.innerHTML = pageInner;
      fillCustomerSelect();
      setQuickSign(state.quickSign);
      bindQuickInput();
      return;
    }

    document.getElementById('app').innerHTML =
      (typeof getHeader === 'function' ? getHeader('Sổ công nợ', '') : '') +
      (typeof getContent === 'function'
        ? getContent(pageInner)
        : '<div class="dbt-page" style="padding:16px">' +
            '<div class="dbt-tabs">' + tabsHtml + '</div>' +
            descHtml +
            '<div id="dbtBody">' + body + '</div>' +
          '</div>') +
      (typeof getBottomNav === 'function' ? getBottomNav('/dashboard') : '');

    fillCustomerSelect();
    setQuickSign(state.quickSign);
    bindQuickInput();
    restoreScroll(savedScroll);
  }

  /**
   * Gắn sự kiện cho ô nhập lệnh:
   *  - Chỉ cho nhập CHỮ SỐ (bàn phím mobile không có phím "+", nhưng có
   *    thể dính ký tự thừa từ clipboard).
   *  - Enter → ghi nhận ngay (tiện khi dùng bàn phím ngoài).
   *
   * Gắn qua dataset để không nhân đôi listener khi render lại.
   */
  function bindQuickInput() {
    var input = document.getElementById('qeCommand');
    if (!input || input.dataset.bound === '1') return;
    input.dataset.bound = '1';

    input.addEventListener('input', function () {
      // Bỏ mọi ký tự không phải số (giữ dấu +/− nếu có, để tương thích cũ)
      var cleaned = input.value.replace(/[^0-9+-]/g, '');
      // Chỉ giữ 1 dấu ở đầu
      cleaned = cleaned.replace(/^([+-])\1+/, '$1');
      if (cleaned !== input.value) input.value = cleaned;
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        quickEntry('submit');
      }
    });
    var methodSel = document.getElementById('qePaymentMethod');
    if (methodSel) {
      methodSel.addEventListener('change', function () {
        setQuickPaymentMethod(methodSel.value);
      });
    }
  }

  function fillCustomerSelect() {
    var sel = document.getElementById('qeCustomer');
    if (!sel) return;
    var current = sel.value;
    var opts = ['<option value="">— Chọn khách hàng —</option>'];
    (state.customers || []).forEach(function (c) {
      opts.push('<option value="' + c.id + '">' + esc(c.name) + ' (#' + c.id + ')</option>');
    });
    sel.innerHTML = opts.join('');
    if (current) sel.value = current;
  }

  // Realtime event tới từ server phải tải lại dữ liệu đang xem, kể cả khi
  // tab đã mở sẵn từ trước (không có init fetch trong khoảng thử nghiệm).
  window.addEventListener('realtime:refetch', function (evt) {
    var entities = evt && evt.detail && Array.isArray(evt.detail.entities)
      ? evt.detail.entities : [];
    if (entities.length === 0 ||
        entities.indexOf('all') !== -1 ||
        entities.indexOf('orders') !== -1 ||
        entities.indexOf('customers') !== -1) {
      loadForTab(state.tab);
    }
  });

  // ── Actions ────────────────────────────────────────────────────────────
  function showTab(tab) {
    state.tab = tab;
    render(false);
    loadForTab(tab);
  }

  function openDetail(customerId) {
    state.tab = 'detail';
    state.detailCustomerId = customerId;
    state.detailTxPage = 1;
    state.detailOrderPage = 1;
    state.detail = null;
    render(false);
    api(API + '/customers/' + customerId).then(function (res) {
      state.detail = res.data;
      render(false);
    }).catch(function (e) {
      toast(' ' + e.message, 'err');
      state.tab = 'customers';
      render(false);
    });
  }

  /**
   * Chọn DẤU của lệnh nhập nhanh (+ hoặc −).
   *
   * Vì sao cần: bàn phím điện thoại KHÔNG có phím "+" / "−" → người dùng
   * không gõ được lệnh "+1000". Nay chọn dấu bằng NÚT, ô nhập chỉ nhận số.
   *
   * @param {string} sign '+' hoặc '−'
   */
  function setQuickSign(sign) {
    state.quickSign = (sign === '-') ? '-' : '+';

    var btnPlus = document.getElementById('qeSignPlus');
    var btnMinus = document.getElementById('qeSignMinus');
    if (btnPlus) btnPlus.classList.toggle('active', state.quickSign === '+');
    if (btnMinus) btnMinus.classList.toggle('active', state.quickSign === '-');

    var methodWrap = document.getElementById('qeMethodWrap');
    if (methodWrap) methodWrap.hidden = state.quickSign !== '+';
    var methodSel = document.getElementById('qePaymentMethod');
    if (methodSel) methodSel.value = state.quickPaymentMethod;

    var badge = document.getElementById('qeSignBadge');
    if (badge) {
      badge.textContent = state.quickSign;
      badge.className = 'dbt-amount-badge ' + (state.quickSign === '+' ? 'plus' : 'minus');
    }

    var input = document.getElementById('qeCommand');
    if (input) {
      input.setAttribute('placeholder', state.quickSign === '+' ? '1000' : '1000');
      input.setAttribute('aria-label',
        state.quickSign === '+' ? 'Số tiền khách thanh toán (nghìn đồng)' : 'Số tiền ghi nợ (nghìn đồng)');
    }
  }

  function setQuickPaymentMethod(method) {
    state.quickPaymentMethod = ['command', 'manual', 'sepay'].indexOf(method) !== -1
      ? method : 'command';
  }

  /**
   * Chuẩn hoá nội dung ô nhập → lệnh đầy đủ có dấu.
   * Chấp nhận cả 2 kiểu:
   *   - người dùng gõ "1000" → ghép dấu đang chọn → "+1000"
   *   - người dùng gõ "+1000" / "-1000" → giữ nguyên (bàn phím máy tính)
   */
  function buildQuickContent(raw, sign) {
    var text = String(raw || '').trim();
    if (!text) return '';
    // Đã có dấu ở đầu → dùng luôn
    if (text.charAt(0) === '+' || text.charAt(0) === '-') return text;
    // Chỉ là số → ghép dấu đang chọn
    if (/^\d+$/.test(text)) return (sign || '+') + text;
    return text;
  }

  function quickEntry(mode) {
    var sel = document.getElementById('qeCustomer');
    var input = document.getElementById('qeCommand');
    var customerId = sel && sel.value;
    var content = input ? input.value.trim() : '';

    if (!customerId) { toast(' Chọn khách hàng trước', 'err'); return; }

    if (mode === '+' || mode === '-') {
      // Nút "+ Thu tiền" / "− Ghi nợ": chỉ CHỌN DẤU rồi focus ô nhập.
      // Không dùng hộp thoại nhập của trình duyệt — rất bất tiện trên điện thoại.
      setQuickSign(mode);
      var focusTarget = document.getElementById('qeCommand');
      if (focusTarget) {
        focusTarget.focus();
        if (!focusTarget.value) {
          toast('Nhập số tiền (nghìn đồng) — VD: 1000 = 1.000.000đ');
        }
      }
      return;
    } else {
      // Ô nhập chỉ chứa số → ghép dấu đang chọn (nút +/−)
      content = buildQuickContent(content, state.quickSign);
    }

    if (!content) { toast(' Nhập số tiền (VD: 1000)', 'err'); return; }

    api(API + '/quick-entry', {
      method: 'POST',
      body: JSON.stringify({
        customerId: parseInt(customerId, 10),
        content: content,
        paymentMethod: state.quickSign === '+' ? state.quickPaymentMethod : null
      })
    }).then(function (res) {
      toast(' ' + (res.reply || 'Đã ghi nhận').split('\n').filter(Boolean).slice(-2).join(' · '), 'ok');
      if (input) input.value = '';
      refreshOverview();
      if (state.detail) openDetail(state.detailCustomerId);
    }).catch(function (e) {
      toast(' ' + e.message, 'err');
    });
  }

  function refreshOverview() {
    return api(API + '/overview').then(function (res) {
      state.overview = res.data;
      state.isAdmin = res.data.scope === 'ALL';
      return api(API + '/customers');
    }).then(function (res) {
      state.customers = res.data || [];
      render();
    }).catch(function () { /* ignore */ });
  }

  // ══════════════════════════════════════════════════════════════════════
  // MODAL: TẠO NỘI DUNG CÔNG NỢ (nhắc nhở + QR gửi khách)
  // ══════════════════════════════════════════════════════════════════════
  // Mục đích: nhân viên cần 1 nút duy nhất để:
  //   1. Soạn lời nhắc "còn nợ X, thanh toán trước ngày Y" (CẢNH BÁO về
  //      tiến độ trả thưởng tháng sau — khách nắm trước để chủ động).
  //   2. Đính kèm mã QR ngân hàng + số tài khoản để khách quét chuyển khoản.
  //   3. Copy nội dung / gửi qua Zalo (không ghi thay đổi vào sổ — thu tiền
  //      vẫn dùng nút "Thu Toàn Bộ" / "Thu (1 Phần)" ở panel Thu tiền nhanh).
  // ──────────────────────────────────────────────────────────────────────
  var claimState = {
    qrAccounts: [],
    qrSelected: null,
    amount: 0,
    customerId: null,
    orders: [],
    // Mã khách Sepay (KHxxxx) — nhúng vào nội dung chuyển khoản của mã QR
    // để khi khách quét QR & chuyển tiền, hệ thống tự gạch nợ đúng khách.
    debtCode: null,
  };

  // ══════════════════════════════════════════════════════════════════════
  // MODAL XEM TRƯỚC CÔNG NỢ (mở từ nút "Gửi Zalo" ở modal soạn nội dung)
  // ══════════════════════════════════════════════════════════════════════
  // Mục đích: nhân viên XEM TRƯỚC đầy đủ thông báo công nợ + QR trước khi
  //   tự chia sẻ qua Zalo (chụp màn hình / gửi ảnh QR cho khách).
  //  KHÔNG tự động gửi Zalo — người dùng tự chia sẻ.
  // Dữ liệu lấy nguyên từ modal soạn nội dung (không tính lại).
  var previewState = {
    refNo: '',
    message: '',
    amount: 0,
    qr: null,
    qrUrl: '',
    customer: null,
    orders: [],
  };

  /**
   * Sinh số phiếu công nợ (mã tham chiếu hiển thị ở header, kiểu "HÓA ĐƠN").
   * Dạng: CN-<YYMMDD>-<KH>-<số thứ tự trong ngày>
   *   YY   = 2 năm cuối, MMDD = ngày
   *   KH   = mã khách (2–4 chữ số)
   *   seq  = số thứ tự phiếu trong ngày (đếm từ localStorage để không cần
   *          thêm bảng DB — chỉ dùng để hiển thị cho nhân viên)
   */
  function buildClaimRefNo(customerId) {
    var now = new Date();
    var yy = String(now.getFullYear()).slice(-2);
    var mm = String(now.getMonth() + 1).padStart(2, '0');
    var dd = String(now.getDate()).padStart(2, '0');
    var custPart = String(customerId || 0).replace(/\D/g, '').slice(-4).padStart(2, '0');

    var dayKey = 'dbt_ref_' + yy + mm + dd;
    var seq = 0;
    try {
      seq = parseInt(localStorage.getItem(dayKey) || '0', 10) || 0;
      seq += 1;
      localStorage.setItem(dayKey, String(seq));
    } catch (e) {
      seq = 1;
    }

    return 'CN-' + yy + mm + dd + '-' + custPart + '-' + String(seq).padStart(2, '0');
  }

  /**
   * Tải pool QR ngân hàng (active) — dùng chung endpoint với modal hoá đơn.
   */
  function loadClaimQRAccounts() {
    return api('/api/settings/qr-accounts/active')
      .then(function (res) {
        claimState.qrAccounts = Array.isArray(res) ? res : (res.data || []);
        return claimState.qrAccounts;
      })
      .catch(function () {
        claimState.qrAccounts = [];
        return [];
      });
  }

  /**
   * Sinh URL ảnh VietQR cho số tiền công nợ.
   * @param {number} amount - số tiền khách cần trả
   * @param {object} qr - row qr_accounts đang chọn
   */
  function buildClaimQRUrl(amount, qr) {
    if (!qr) return '';
    var bankCode = String(qr.bank_code || 'ICB').toUpperCase();
    var accountNo = String(qr.account_no || '');
    var accountName = String(qr.account_name || '').toUpperCase();
    var template = qr.template || 'compact2';
    var content = String(qr.default_content || 'Thanh toan HD {invoice_id}');
    // Màn công nợ đại diện cho nhiều đơn: nếu có đơn đang nợ, nhúng ID đơn
    // đầu tiên để Sepay gạch đúng hóa đơn được chỉ định trong nội dung QR.
    var invoiceId = '';
    if (Array.isArray(claimState.orders) && claimState.orders.length) {
      var firstOrder = claimState.orders[0] || {};
      invoiceId = firstOrder.sale_id || firstOrder.saleId || firstOrder.id || '';
    }
    content = content.replace(/\{invoice_id\}/gi, String(invoiceId || claimState.customerId || ''));
    // Sepay: nhúng mã khách (KHxxxx) vào nội dung chuyển khoản → khi khách
    // quét QR & chuyển tiền, hệ thống tự biết tiền của ai để gạch nợ.
    if (claimState.debtCode) {
      content = content.replace(new RegExp('\\b' + claimState.debtCode + '\\b', 'gi'), '');
      content = (content.replace(/\s+/g, ' ').trim() + ' ' + claimState.debtCode).trim();
    }
    // SePay: nội dung PHẢI bắt đầu bằng "SEVQR" (mọi ngân hàng) thì mới
    // nhận được thông báo biến động số dư.
    if (!/^SEVQR\b/i.test(content)) {
      content = ('SEVQR ' + content).trim();
    }
    return 'https://img.vietqr.io/image/' + bankCode + '-' + accountNo + '-' + template +
      '.png?amount=' + Math.round(Number(amount) || 0) +
      '&addInfo=' + encodeURIComponent(content) +
      '&accountName=' + encodeURIComponent(accountName);
  }

  /**
   * Sinh nội dung nhắc nhở mặc định.
   * ── Nội dung GỬI KHÁCH (ngắn gọn, đúng nhu cầu):
   *    Xin chào <tên>,
   *     THÔNG BÁO CÔNG NỢ
   *    Số dư công nợ hiện tại: <số tiền>
   *    Các đơn hàng đang nợ:
   *      • Đơn #... : <số tiền>
   *     Lưu ý: Công nợ chưa được thanh toán đầy đủ sẽ ảnh hưởng đến tiến
   *      độ xét thưởng doanh số tháng sau của quý khách.
   * ── KHÔNG có hạn thanh toán / lời cảm ơn / chữ ký trong nội dung này.
   */
  function buildClaimMessage(cust, balance, orders) {
    var name = (cust && cust.name) || 'Quý khách';
    var lines = [];
    lines.push('Xin chào ' + name + ',');
    lines.push('');
    lines.push(' THÔNG BÁO CÔNG NỢ');
    lines.push('Số dư công nợ hiện tại: ' + money(balance));

    if (orders && orders.length) {
      lines.push('Các đơn hàng đang nợ:');
      orders.slice(0, 8).forEach(function (od) {
        var rem = Number(od.remaining_amount || 0);
        lines.push('  • Đơn #' + (od.sale_id || '') + ' (' + (od.sale_date || '') + '): ' + money(rem));
      });
      if (orders.length > 8) lines.push('  • ... và ' + (orders.length - 8) + ' đơn khác');
    }

    lines.push('');
    lines.push(' Lưu ý: Công nợ chưa được thanh toán đầy đủ sẽ ảnh hưởng đến tiến độ xét thưởng doanh số tháng sau của quý khách.');
    return lines.join('\n');
  }


  function openClaimContentModal(customerId) {
    var id = parseInt(customerId, 10);
    var d = state.detail;
    var cust = (d && d.customer) || {};
    var balance = Number((d && d.balance) || 0);
    var orders = ((d && d.orderDebts) || []).filter(function (od) {
      return od.status !== 'paid' && od.status !== 'cancelled' && (od.remaining_amount || 0) > 0;
    });

    claimState.customerId = id;
    claimState.amount = balance;
    claimState.orders = orders;
    // Mã khách Sepay (nếu chưa có thì tự sinh) → nhúng vào nội dung CK trong QR
    claimState.debtCode = (cust && cust.debt_code) || null;
    if (!claimState.debtCode) {
      api(SEPAY_API + '/customer-code', {
        method: 'POST',
        body: JSON.stringify({ customerId: id }),
      }).then(function (res) {
        if (res && res.data && res.data.debtCode) {
          claimState.debtCode = res.data.debtCode;
          renderClaimQR();
        }
      }).catch(function () { /* không có mã → QR vẫn dùng được */ });
    }

    var msg = buildClaimMessage(cust, balance, orders);

    // Mở modal NGAY (không chờ tải QR) → không bị giật nếu mạng chậm.
    showModal('Tạo nội dung công nợ — ' + (cust.name || ''), '' +
      '<div class="dbt-claim-warn">' +
        '<strong><svg class="ico" aria-hidden="true"><use href="#i-alert"></use></svg> Cảnh báo về tiến độ trả thưởng:</strong> ' +
        'Nội dung dưới đây sẽ được gửi cho khách để họ nắm trước rằng công nợ chưa trả sẽ ảnh hưởng đến tiến độ xét thưởng doanh số tháng sau.' +
      '</div>' +
      '<div class="dbt-claim-grid">' +
        '<div>' +
          '<div class="dbt-field"><label class="dbt-label">Nội dung gửi khách</label>' +
            '<textarea id="clMessage" class="dbt-claim-msg">' + esc(msg) + '</textarea>' +
            '<div class="dbt-hint">Có thể sửa nội dung trước khi gửi.</div>' +
          '</div>' +
          '<div class="dbt-field"><label class="dbt-label">Số tiền trong QR (đ)</label>' +
            '<input id="clAmount" class="dbt-input" inputmode="numeric" data-format-number value="' + balance + '">' +
            '<div class="dbt-hint">Số tiền nhúng vào mã QR (mặc định = số dư công nợ).</div>' +
          '</div>' +
        '</div>' +
        '<div class="dbt-claim-qr">' +
          '<div class="dbt-field"><label class="dbt-label">Tài khoản nhận</label>' +
            '<select id="clQRSelect" class="dbt-select" onchange="onClaimQRChange(this.value)"></select>' +
          '</div>' +
          '<div class="dbt-claim-qr-box" id="clQRBox" style="display:none">' +
            '<img id="clQRImage" src="" alt="QR thanh toán" onerror="this.style.display=\'none\'">' +
          '</div>' +
          '<div class="dbt-claim-qr-label" id="clQRLabel"></div>' +
          '<div class="dbt-hint" id="clDebtCodeHint" style="margin-top:6px"></div>' +
        '</div>' +
      '</div>' +
      '<div class="dbt-claim-actions">' +
        '<button class="dbt-btn dbt-btn-secondary" onclick="closeModal()">Hủy</button>' +
        '<button class="dbt-btn dbt-btn-secondary" onclick="regenerateClaimMessage()"><svg class="ico" aria-hidden="true"><use href="#i-refresh"></use></svg> Tạo lại nội dung</button>' +
        '<button class="dbt-btn dbt-btn-secondary" onclick="copyClaimMessage()"><svg class="ico" aria-hidden="true"><use href="#i-clipboard"></use></svg> Sao chép nội dung</button>' +
        '<button class="dbt-btn" onclick="openClaimPreviewModal()"><svg class="ico" aria-hidden="true"><use href="#i-chat"></use></svg> Gửi Zalo</button>' +
      '</div>', true);

    populateClaimQRSelect();
    // Tải pool QR bất đồng bộ (nếu chưa có) → điền lại dropdown + vẽ QR.
    ensureClaimQRAccounts();
    // `initAllNumberFormats` xoá inline oninput → gắn listener thủ công để
    // cập nhật lại QR khi nhân viên sửa số tiền.
    var amountInput = document.getElementById('clAmount');
    if (amountInput) {
      amountInput.addEventListener('input', renderClaimQR);
    }
  }

  /**
   * Tải pool QR (nếu chưa có) rồi điền dropdown + vẽ QR.
   */
  function ensureClaimQRAccounts() {
    if (claimState.qrAccounts && claimState.qrAccounts.length) {
      populateClaimQRSelect();
      return Promise.resolve(claimState.qrAccounts);
    }
    return loadClaimQRAccounts().then(function (list) {
      populateClaimQRSelect();
      return list;
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  // MODAL XEM TRƯỚC CÔNG NỢ
  // ══════════════════════════════════════════════════════════════════════
  // Mở từ nút " Gửi Zalo" ở modal Tạo nội dung công nợ.
  //
  //  KHÔNG gửi Zalo tự động — chỉ mở modal xem trước để nhân viên tự
  //    chụp màn hình / chia sẻ ảnh QR cho khách.
  //
  // Dữ liệu lấy NGUYÊN TỪ modal soạn nội dung (message đã soạn, số tiền
  // đã nhập, tài khoản đã chọn) — KHÔNG tính lại.
  function openClaimPreviewModal() {
    // 1) Gom dữ liệu từ modal soạn nội dung (đang mở)
    var msgEl = document.getElementById('clMessage');
    var amountEl = document.getElementById('clAmount');
    var qr = claimState.qrSelected;

    var d = state.detail;
    var cust = (d && d.customer) || {};
    var orders = ((d && d.orderDebts) || []).filter(function (od) {
      return od.status !== 'paid' && od.status !== 'cancelled' && (od.remaining_amount || 0) > 0;
    });

    // Số tiền: lấy đúng giá trị đã nhập ở modal trước (không tính lại).
    var amount = amountEl ? parseMoney(amountEl.value) : Number((d && d.balance) || 0);
    var message = msgEl ? String(msgEl.value || '') : '';

    if (!message.trim()) {
      toast(' Chưa có nội dung công nợ', 'err');
      return;
    }
    if (!qr) {
      toast(' Chưa chọn tài khoản nhận tiền', 'err');
      return;
    }

    // 2) Lưu state cho modal xem trước
    previewState.refNo = buildClaimRefNo(claimState.customerId);
    previewState.message = message;
    previewState.amount = amount;
    previewState.qr = qr;
    previewState.qrUrl = buildClaimQRUrl(amount, qr);
    previewState.customer = cust;
    previewState.orders = orders;

    // 3) Đóng modal soạn nội dung, mở modal xem trước
    closeModal();
    renderClaimPreviewModal();
  }

  /**
   * Render modal xem trước công nợ (kiểu modal hoá đơn POS).
   */
  function renderClaimPreviewModal() {
    var cust = previewState.customer || {};
    var phone = String(cust.phone || '');

    var el = document.getElementById('dbtModal');
    if (!el) {
      el = document.createElement('div');
      el.id = 'dbtModal';
      el.className = 'dbt-modal hidden';
      el.onclick = function (e) { if (e.target === el) closeModal(); };
      document.body.appendChild(el);
    }

    el.innerHTML = '<div class="dbt-preview-box">' +
      /* ── Header (giống HÓA ĐƠN: × + tiêu đề + số phiếu) ── */
      '<div class="dbt-preview-header">' +
        '<button class="dbt-preview-close" onclick="closeModal()">×</button>' +
        '<div class="dbt-preview-title">CÔNG NỢ</div>' +
        '<div class="dbt-preview-order">' + esc(previewState.refNo) + '</div>' +
      '</div>' +
      /* Tên khách */
      '<div class="dbt-preview-customer-row">' +
        esc(cust.name || 'Quý khách') +
      '</div>' +

      /* ── Body (1 vùng scroll) ── */
      '<div class="dbt-preview-body"><div class="dbt-preview-inner">' +

        /* Tổng tiền công nợ */
        '<div class="dbt-preview-total">' +
          '<div class="dbt-preview-total-label">TỔNG CÔNG NỢ CẦN THANH TOÁN</div>' +
          '<div class="dbt-preview-total-value">' + money(previewState.amount) + '</div>' +
        '</div>' +

        /* Thông tin khách */
        '<div class="dbt-preview-info">' +
          '<div class="dbt-preview-info-name">' + esc(cust.name || 'Quý khách') +
            (phone ? ' · ' + esc(phone) : '') + '</div>' +
        '</div>' +

        '<hr class="dbt-preview-divider">' +

        /* Nội dung thông báo công nợ (đã soạn) */
        '<div class="dbt-preview-msg">' + esc(previewState.message) + '</div>' +


        '<hr class="dbt-preview-divider">' +

        /* QR thanh toán */
        '<div class="dbt-preview-qr">' +
          '<div class="dbt-preview-qr-box">' +
            '<img id="claimPreviewQR" src="' + esc(previewState.qrUrl) + '" alt="QR thanh toán công nợ" onerror="this.style.display=\'none\'">' +
          '</div>' +
        '</div>' +

      '</div></div>' +
      '</div>';

    el.classList.add('dbt-modal--preview');
    el.classList.remove('hidden');
  }


  /**
   * Tạo lại nội dung nhắc nhở từ dữ liệu hiện tại (dùng sau khi sửa số tiền).
   */
  function regenerateClaimMessage() {
    var d = state.detail;
    var cust = (d && d.customer) || {};
    var orders = ((d && d.orderDebts) || []).filter(function (od) {
      return od.status !== 'paid' && od.status !== 'cancelled' && (od.remaining_amount || 0) > 0;
    });
    var amountEl = document.getElementById('clAmount');
    var balance = amountEl ? parseMoney(amountEl.value) : Number((d && d.balance) || 0);
    var msg = buildClaimMessage(cust, balance, orders);
    var ta = document.getElementById('clMessage');
    if (ta) ta.value = msg;
    toast(' Đã tạo lại nội dung', 'ok');
  }

  function populateClaimQRSelect() {
    var select = document.getElementById('clQRSelect');
    if (!select) return;

    var list = claimState.qrAccounts || [];
    if (!list.length) {
      select.innerHTML = '<option value="">— Chưa cấu hình tài khoản —</option>';
      select.disabled = true;
      var box = document.getElementById('clQRBox');
      if (box) box.style.display = 'none';
      var lbl = document.getElementById('clQRLabel');
      if (lbl) lbl.textContent = 'Chưa có tài khoản QR. Thêm tại Cài đặt → QR ngân hàng.';
      return;
    }

    var html = '';
    list.forEach(function (qr) {
      var label = qr.label + ' — ' + qr.bank_code + ' ' + qr.account_no;
      html += '<option value="' + qr.id + '">' + esc(label) + '</option>';
    });
    select.innerHTML = html;
    select.disabled = false;
    select.value = String(list[0].id);
    claimState.qrSelected = list[0];
    renderClaimQR();
  }

  function onClaimQRChange(qrId) {
    var id = parseInt(qrId, 10);
    var list = claimState.qrAccounts || [];
    var qr = null;
    for (var i = 0; i < list.length; i++) {
      if (parseInt(list[i].id, 10) === id) { qr = list[i]; break; }
    }
    claimState.qrSelected = qr;
    renderClaimQR();
  }

  function renderClaimQR() {
    var img = document.getElementById('clQRImage');
    var box = document.getElementById('clQRBox');
    var lbl = document.getElementById('clQRLabel');
    var amountEl = document.getElementById('clAmount');
    var amount = amountEl ? parseMoney(amountEl.value) : claimState.amount;

    var qr = claimState.qrSelected;
    if (!qr) {
      if (box) box.style.display = 'none';
      return;
    }
    var url = buildClaimQRUrl(amount, qr);
    if (img) { img.src = url; img.style.display = ''; }
    if (box) box.style.display = '';
    if (lbl) {
      lbl.textContent = qr.account_name + ' · ' + qr.bank_code + ' ' + qr.account_no;
    }
    // Gợi ý: mã khách đã nhúng trong nội dung CK → hệ thống tự gạch nợ
    var hintEl = document.getElementById('clDebtCodeHint');
    if (hintEl) {
      hintEl.innerHTML = claimState.debtCode
        ? '<svg class="ico" aria-hidden="true"><use href="#i-bookmark"></use></svg> Mã khách <span class="dbt-sepay-code">' + esc(claimState.debtCode) + '</span> đã được nhúng vào nội dung chuyển khoản — tiền vào là tự gạch nợ.'
        : ' Mã khách chưa có — sẽ tự sinh sau vài giây.';
    }
  }

  /**
   * Copy nội dung + thông tin tài khoản vào clipboard.
   */
  function copyClaimMessage() {
    var ta = document.getElementById('clMessage');
    if (!ta) return;
    var text = ta.value;
    var done = function () { toast(' Đã sao chép nội dung', 'ok'); };
    var fail = function () { toast(' Không sao chép được, hãy chọn và copy thủ công', 'err'); };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fail);
    } else {
      ta.focus();
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { fail(); }
    }
  }

  function openPaymentModal(customerId) {
    showModal('Nhập thanh toán công nợ', '' +
      '<div class="dbt-field"><label class="dbt-label">Khách hàng</label>' +
        '<select id="pmCustomer" class="dbt-select">' + customerOptions(customerId) + '</select></div>' +
      '<div class="dbt-field"><label class="dbt-label">Số tiền (đ)</label>' +
        '<input id="pmAmount" class="dbt-input" inputmode="numeric" data-format-number placeholder="1.000.000">' +
        '<div class="dbt-hint">Không được vượt quá số dư công nợ hiện tại.</div></div>' +
      '<div class="dbt-field"><label class="dbt-label">Ghi chú</label>' +
        '<input id="pmNote" class="dbt-input" placeholder="VD: Khách trả tiền mặt"></div>' +
      '<div class="dbt-btn-row"><button class="dbt-btn dbt-btn-secondary" onclick="closeModal()">Hủy</button>' +
        '<button class="dbt-btn" style="flex:1" onclick="submitPayment()"><svg class="ico" aria-hidden="true"><use href="#i-money"></use></svg> Ghi nhận thanh toán</button></div>');
  }

  function openGroupModal(customerId) {
    // Prefill khi SỬA nhóm đã liên kết (1 khách = 1 nhóm).
    var existing = null;
    var cid = customerId ? parseInt(customerId, 10) : null;
    if (cid) {
      existing = (state.groups || []).filter(function (g) {
        return String(g.customer_id) === String(cid) && g.status === 'active';
      })[0] || null;
    }
    var isEdit = !!existing;
    showModal(isEdit ? 'Sửa nhóm Zalo của khách' : 'Liên kết nhóm Zalo ↔ Khách hàng', '' +
      (isEdit
        ? '<div class="dbt-hint" style="margin-bottom:10px;padding:8px 10px;border-left:3px solid var(--primary);background:var(--card-soft);border-radius:0 6px 6px 0">' +
            'Quy tắc <b>1 khách = 1 nhóm</b>: sửa ở đây sẽ <b>thay thế</b> nhóm cũ (không tạo nhóm thứ 2).' +
          '</div>'
        : '') +
      '<div class="dbt-field"><label class="dbt-label">Khách hàng</label>' +
        '<select id="gpCustomer" class="dbt-select"' + (isEdit ? ' disabled' : '') + '>' + customerOptions(customerId) + '</select></div>' +
      '<div class="dbt-field"><label class="dbt-label">Nhóm Zalo (BeerZaloHub)</label>' +
        '<button class="dbt-btn dbt-btn-secondary" style="width:100%" id="gpLoadBtn" onclick="loadOmiGroups()"><svg class="ico" aria-hidden="true"><use href="#i-refresh"></use></svg> Đồng bộ & tải danh sách nhóm đang hoạt động</button>' +
        '<div class="dbt-search-wrap">' +
          '<span class="dbt-search-icon"><svg class="ico" aria-hidden="true"><use href="#i-search"></use></svg></span>' +
          '<input id="gpGroupSearch" class="dbt-input" placeholder="Tìm nhóm theo tên (gõ rồi Enter)…" ' +
            'onkeydown="if(event.key===\'Enter\'){event.preventDefault();searchOmiGroups(this.value);}" ' +
            'oninput="filterOmiGroups(this.value)" autocomplete="off"></div>' +
        '<select id="gpOmiGroup" class="dbt-select" style="margin-top:8px" onchange="onPickOmiGroup()">' +
          '<option value="">— Chọn nhóm Zalo —</option></select>' +
        '<div class="dbt-hint" id="gpGroupCount">Chỉ hiển thị <b>nhóm Zalo đang hoạt động</b> (không hiển thị nhóm đã chết) (không hiển thị chat cá nhân) để tránh gửi nhầm cho khách. <b>Nhóm vừa tạo</b> (chưa có tin nhắn) không có trong danh sách mặc định — gõ tên nhóm hoặc Group ID rồi nhấn <b>Enter</b> để tìm.</div></div>' +
      '<div class="dbt-field"><label class="dbt-label">Group ID</label>' +
        '<div style="display:flex;gap:8px;align-items:stretch">' +
          '<input id="gpGroupId" class="dbt-input dbt-input--copyable" placeholder="VD: 6afe6913fca59218a5d662a9" ' +
            'value="' + (existing ? esc(existing.group_id || '') : '') + '" ' +
            'onfocus="this.select()" onclick="this.select()">' +
          '<button class="dbt-copy-btn" id="gpCopyBtn" onclick="copyGroupId()" disabled><svg class="ico" aria-hidden="true"><use href="#i-clipboard"></use></svg><span>Chép</span></button>' +
        '</div>' +
        '<div class="dbt-hint">Đây là <b>id nhóm Zalo thật</b> trong BeerZaloHub — dùng để gửi tin nhắn thông báo công nợ tới nhóm. Bấm <b><svg class="ico" aria-hidden="true"><use href="#i-clipboard"></use></svg> Chép</b> để sao chép.</div></div>' +
      '<div class="dbt-field"><label class="dbt-label">Tên nhóm</label>' +
        '<input id="gpGroupName" class="dbt-input" placeholder="VD: Nhóm Zalo Anh Hùng" ' +
          'value="' + (existing ? esc(existing.group_name || '') : '') + '"></div>' +
      '<div class="dbt-field"><label class="dbt-label">Nền tảng</label>' +
        '<select id="gpPlatform" class="dbt-select"><option value="zalo_personal">Zalo cá nhân</option></select>' +
        '<div class="dbt-hint">Chỉ hỗ trợ nhóm Zalo cá nhân. Hệ thống KHÔNG dùng Zalo OA.</div></div>' +
      '<div class="dbt-btn-row"><button class="dbt-btn dbt-btn-secondary" onclick="closeModal()">Hủy</button>' +
        '<button class="dbt-btn" style="flex:1" onclick="submitGroup()">' +
          (isEdit ? ' Lưu thay đổi' : ' Liên kết') + '</button></div>');
  }

  /**
   * Mở modal liên kết cho 1 khách cụ thể (dùng từ bộ lọc "Chưa liên kết").
   */
  function openGroupModalFor(customerId) {
    openGroupModal(customerId);
  }

  // Cache nhóm đã tải để lọc client-side không gọi lại API.
  var _omiGroupsCache = [];

  /**
   * Tải danh sách nhóm Zalo từ catalog BeerZaloHub (chỉ lấy nhóm, bỏ qua
   * chat cá nhân).
   *
   * Lưu ý: backend đã tự gom tối đa 10 trang, nhưng để không bỏ sót nhóm ở
   * các trang sâu hơn ta cho phép tải thêm trang khi người dùng bấm
   * "Tải thêm".
   */
  function isActiveOmiGroup(c) {
    if (!c || c.convSubType !== 'group' || c.isStale) return false;
    if (c.isActive === false) return false;
    if (c.status && String(c.status).trim().toLowerCase() !== 'active') return false;
    return true;
  }

  function loadOmiGroups(append, opts) {
    var sel = document.getElementById('gpOmiGroup');
    var btn = document.getElementById('gpLoadBtn');
    var countEl = document.getElementById('gpGroupCount');
    if (!sel) return;

    // Bấm "Tải danh sách" = đồng bộ danh mục từ BeerZaloHub trước, rồi mới tải.
    // Người dùng không cần nhớ qua tab BeerZaloHub bấm "Đồng bộ danh mục" trước.
    // (Tải thêm trang append=true thì không đồng bộ lại.)
    if (!append && !(opts && opts.skipSync) && !state._omiSyncing) {
      state._omiSyncing = true;
      if (btn) { btn.disabled = true; }
      sel.innerHTML = '<option value="">— Đang đồng bộ danh mục từ BeerZaloHub…</option>';
      return p2kSyncCatalog(function () {
        state._omiSyncing = false;
        loadOmiGroups(false, { skipSync: true });
      });
    }

    var page = append ? (state.omiGroupPage || 1) + 1 : 1;

    if (!append) {
      _omiGroupsCache = [];
      state.omiGroupPage = 1;
      sel.innerHTML = '<option value=""><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Đang tải…</option>';
    } else {
      var optMore = document.createElement('option');
      optMore.value = '';
      optMore.textContent = ' Đang tải thêm…';
      sel.appendChild(optMore);
    }
    if (btn) btn.disabled = true;

    api(API + '/notify/conversations?size=100&page=' + page + '&groupsOnly=1').then(function (res) {
      var list = (res.data && res.data.conversations) || [];
      // Chỉ nhóm Zalo ĐANG HOẠT ĐỘNG (bỏ conv đã chết/archived).
      var groups = list.filter(isActiveOmiGroup);

      // Gộp, loại trùng theo convId
      var seen = {};
      var merged = _omiGroupsCache.slice();
      merged.forEach(function (g) { seen[g.convId] = true; });
      groups.forEach(function (g) {
        if (!seen[g.convId]) { seen[g.convId] = true; merged.push(g); }
      });
      _omiGroupsCache = merged;
      state.omiGroupPage = page;

      if (!_omiGroupsCache.length) {
        sel.innerHTML = '<option value="">— Không tìm thấy nhóm Zalo nào —</option>';
        toast(' Không tìm thấy nhóm Zalo nào trong BeerZaloHub', 'err');
        return;
      }

      renderOmiGroupOptions();

      // Backend tu dong va link nhom Zalo dang tro den conv da chet.
      var healed = (res.data && res.data.healedLinks) || [];
      if (healed.length) {
        toast(' Đã tự động cập nhật ' + healed.length + ' nhóm Zalo đã chết → nhóm mới', 'ok');
      }

      if (countEl) {
        countEl.innerHTML = 'Đã tải <b>' + _omiGroupsCache.length + '</b> nhóm Zalo' +
          (groups.length >= 100 ? ' · <a href="#" onclick="loadOmiGroups(true);return false;">Tải thêm nhóm</a>' : '');
      }
      toast(' Đã tải ' + _omiGroupsCache.length + ' nhóm Zalo', 'ok');
    }).catch(function (e) {
      if (!append) sel.innerHTML = '<option value="">— Lỗi tải danh sách —</option>';
      toast(' ' + e.message, 'err');
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  /**
   * Tìm nhóm Zalo trên SERVER (keyword search của catalog BeerZaloHub).
   *
   *  Nhóm vừa tạo (chưa có tin nhắn) xếp CUỐI → không có trong danh sách mặc
   *  định, nhưng LUÔN tìm được bằng keyword (tên nhóm hoặc id nhóm).
   */
  function searchOmiGroups(query) {
    var sel = document.getElementById('gpOmiGroup');
    var countEl = document.getElementById('gpGroupCount');
    if (!sel) return;
    var kw = String(query || '').trim();
    if (!kw) { loadOmiGroups(); return; }

    sel.innerHTML = '<option value=""><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Đang tìm "' + esc(kw) + '"…</option>';

    api(API + '/notify/conversations?size=100&keyword=' + encodeURIComponent(kw)).then(function (res) {
      var list = (res.data && res.data.conversations) || [];
      // Chỉ nhóm Zalo ĐANG HOẠT ĐỘNG (bỏ conv đã chết/archived).
      var groups = list.filter(isActiveOmiGroup);
      // Gộp vào cache để lọc client-side tiếp vẫn thấy
      var seen = {};
      var merged = _omiGroupsCache.slice();
      merged.forEach(function (g) { seen[g.convId] = true; });
      groups.forEach(function (g) {
        if (!seen[g.convId]) { seen[g.convId] = true; merged.push(g); }
      });
      _omiGroupsCache = merged;

      if (!groups.length) {
        sel.innerHTML = '<option value="">— Không tìm thấy nhóm nào khớp "' + esc(kw) + '"</option>';
        if (countEl) countEl.innerHTML = 'Không tìm thấy nhóm nào khớp "<b>' + esc(kw) + '</b>". Thử tìm theo <b>Group ID</b>.';
        return;
      }
      state.omiGroupQuery = '';
      var searchInput = document.getElementById('gpGroupSearch');
      if (searchInput) searchInput.value = '';
      renderOmiGroupOptions();
      if (countEl) {
        countEl.innerHTML = 'Tìm "<b>' + esc(kw) + '</b>": <b>' + groups.length + '</b> nhóm' +
          ' · <a href="#" onclick="loadOmiGroups();return false;">Xem tất cả</a>';
      }
      toast(' Tìm thấy ' + groups.length + ' nhóm', 'ok');
    }).catch(function (e) {
      sel.innerHTML = '<option value="">— Lỗi tìm kiếm —</option>';
      toast(' ' + e.message, 'err');
    });
  }

  /**
   * Render lại danh sách option nhóm (dùng sau khi tải hoặc khi lọc).
   */
  function renderOmiGroupOptions() {
    var sel = document.getElementById('gpOmiGroup');
    if (!sel) return;
    var q = String((state.omiGroupQuery || '')).toLowerCase().trim();
    var list = _omiGroupsCache;
    if (q) {
      list = list.filter(function (g) {
        return String(g.name || '').toLowerCase().indexOf(q) >= 0 ||
               String(g.convId || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    sel.innerHTML = '<option value="">— Chọn nhóm Zalo —</option>' + list.map(function (c) {
      // Hiện ID để phân biệt 2 conv trùng tên không bị nhầm.
      var label = esc(c.name || '(không tên)');
      var shortId = String(c.convId || '').slice(-6);
      return '<option value="' + esc(c.convId) + '" data-name="' + esc(c.name || '') + '">' +
        label + ' · <span style="opacity:.6">#' + esc(shortId) + '</span></option>';
    }).join('');
  }

  /**
   * Lọc danh sách nhóm theo tên (client-side, không gọi lại API).
   */
  function filterOmiGroups(query) {
    state.omiGroupQuery = query || '';
    renderOmiGroupOptions();
    var countEl = document.getElementById('gpGroupCount');
    if (countEl && _omiGroupsCache.length) {
      var sel = document.getElementById('gpOmiGroup');
      var shown = sel ? sel.options.length - 1 : 0;
      var q = String(state.omiGroupQuery || '').trim();
      countEl.innerHTML = (q
        ? 'Lọc "<b>' + esc(q) + '</b>": <b>' + shown + '</b>/' + _omiGroupsCache.length + ' nhóm'
        : 'Đã tải <b>' + _omiGroupsCache.length + '</b> nhóm Zalo');
    }
  }

  function onPickOmiGroup() {
    var sel = document.getElementById('gpOmiGroup');
    if (!sel) return;
    var opt = sel.options[sel.selectedIndex];
    if (!opt || !opt.value) {
      var idEl0 = document.getElementById('gpGroupId');
      var nameEl0 = document.getElementById('gpGroupName');
      var copyBtn0 = document.getElementById('gpCopyBtn');
      if (idEl0) idEl0.value = '';
      if (nameEl0) nameEl0.value = '';
      if (copyBtn0) copyBtn0.disabled = true;
      return;
    }
    var idEl = document.getElementById('gpGroupId');
    var nameEl = document.getElementById('gpGroupName');
    var copyBtn = document.getElementById('gpCopyBtn');
    if (idEl) idEl.value = opt.value;
    if (nameEl) nameEl.value = opt.getAttribute('data-name') || '';
    if (copyBtn) copyBtn.disabled = !opt.value;
  }

  /**
   * Sao chép Group ID vào clipboard.
   * Fallback cho trình duyệt không hỗ trợ navigator.clipboard (HTTP cũ, Safari
   * khi không secure context) → dùng execCommand('copy').
   */
  function copyGroupId() {
    var input = document.getElementById('gpGroupId');
    var btn = document.getElementById('gpCopyBtn');
    if (!input) return;
    var val = String(input.value || '');
    if (!val) { toast(' Chưa có Group ID để sao chép', 'err'); return; }

    var done = function () {
      if (btn) {
        btn.classList.add('ok');
        btn.innerHTML = '✓<span>Đã chép</span>';
        setTimeout(function () {
          btn.classList.remove('ok');
          btn.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-clipboard"></use></svg><span>Chép</span>';
        }, 1800);
      }
      toast(' Đã sao chép Group ID', 'ok');
    };

    // Ưu tiên execCommand('copy') vì:
    //  1. Chạy ĐỒNG BỘ trong user gesture → copy được ngay, không cần permission.
    //  2. navigator.clipboard.writeText() bị Chrome reject (NotAllowedError) khi
    //     document không có focus hoặc gọi ngoài user gesture.
    //  3. Safari iOS cũng hỗ trợ execCommand khi input đang được select.
    var fallback = function () {
      input.removeAttribute('readonly');
      input.focus();
      input.select();
      try { input.setSelectionRange(0, val.length); } catch (_) {}
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
      input.setAttribute('readonly', '');
      if (ok) { done(); return true; }
      return false;
    };

    // Thử clipboard API trước (Chrome desktop, secure context, có permission)
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(done).catch(function () {
        // Clipboard API bị từ chối → fallback execCommand
        if (!fallback()) {
          toast(' Không copy được — hãy bấm vào ô và copy thủ công', 'err');
        }
      });
    } else if (!fallback()) {
      toast(' Không copy được — hãy bấm vào ô và copy thủ công', 'err');
    }
  }

  function openPermModal() {
    var staffOpts = (state.permissions.staff || []).map(function (s) {
      return '<option value="' + esc(s.username) + '">' + esc(s.full_name || s.username) + ' (' + esc(s.role) + ')</option>';
    }).join('');

    showModal('Phân quyền nhân viên', '' +
      '<div class="dbt-field"><label class="dbt-label">Nhân viên</label>' +
        '<select id="pmStaff" class="dbt-select">' + staffOpts + '</select></div>' +
      '<div class="dbt-field"><label class="dbt-label">Khách hàng</label>' +
        '<select id="pmPermCustomer" class="dbt-select">' + customerOptions() + '</select></div>' +
      '<div class="dbt-btn-row"><button class="dbt-btn dbt-btn-secondary" onclick="closeModal()">Hủy</button>' +
        '<button class="dbt-btn" style="flex:1" onclick="submitPerm()"><svg class="ico" aria-hidden="true"><use href="#i-key"></use></svg> Phân quyền</button></div>');
  }

  function customerOptions(selectedId) {
    return (state.customers || []).map(function (c) {
      return '<option value="' + c.id + '"' + (String(selectedId) === String(c.id) ? ' selected' : '') + '>' +
        esc(c.name) + ' (#' + c.id + ')</option>';
    }).join('');
  }

  function showModal(title, html, wide) {
    var el = document.getElementById('dbtModal');
    if (!el) {
      el = document.createElement('div');
      el.id = 'dbtModal';
      el.className = 'dbt-modal hidden';
      el.onclick = function (e) { if (e.target === el) closeModal(); };
      document.body.appendChild(el);
    }
    el.innerHTML = '<div class="dbt-modal-box' + (wide ? ' dbt-modal-box--wide' : '') + '">' +
      '<div class="dbt-modal-title">' + esc(title) + '<button class="dbt-modal-close" onclick="closeModal()">×</button></div>' +
      html + '</div>';
    el.classList.remove('hidden');
    if (typeof initAllNumberFormats === 'function') initAllNumberFormats();
  }

  function closeModal() {
    var el = document.getElementById('dbtModal');
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('dbt-modal--preview');
    }
  }

  /**
   * Thu TOÀN BỘ số dư công nợ hiện tại của khách (1 chạm).
   * Dùng khi khách trả đủ số nợ đang có.
   */
  function collectAll(customerId) {
    var id = parseInt(customerId, 10);
    if (!id) { toast(' Khách hàng không hợp lệ', 'err'); return; }

    var d = state.detail;
    var balance = d && d.customer && String(d.customer.id) === String(id)
      ? Number(d.balance || 0)
      : 0;

    if (balance <= 0) { toast(' Khách không có công nợ', 'err'); return; }
    if (!window.confirm('Thu toàn bộ ' + money(balance) + ' cho khách này?')) return;

    api(API + '/payment', {
      method: 'POST',
      body: JSON.stringify({ customerId: id, amount: balance, note: 'Thu toàn bộ công nợ' })
    }).then(function (res) {
      toast(' Đã thu ' + money(res.data.appliedAmount) + ' · Còn nợ ' + money(res.data.balanceAfter), 'ok');
      refreshOverview();
      if (state.detail) openDetail(state.detailCustomerId);
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  /**
   * Thu MỘT PHẦN — mở modal nhập số tiền, mặc định = số dư còn nợ.
   * Dùng khi khách trả một khoản nhỏ hơn tổng nợ.
   */
  function collectPartial(customerId) {
    var id = parseInt(customerId, 10);
    if (!id) { toast(' Khách hàng không hợp lệ', 'err'); return; }

    var d = state.detail;
    var balance = d && d.customer && String(d.customer.id) === String(id)
      ? Number(d.balance || 0)
      : 0;

    if (balance <= 0) { toast(' Khách không có công nợ', 'err'); return; }

    showModal('Thu một phần — ' + ((d && d.customer && d.customer.name) || ''), '' +
      '<div class="dbt-field"><label class="dbt-label">Số tiền thu (đ)</label>' +
        '<input id="cpAmount" class="dbt-input" inputmode="numeric" data-format-number value="' + balance + '">' +
        '<div class="dbt-hint">Tối đa ' + money(balance) + ' (số dư công nợ hiện tại).</div></div>' +
      '<div class="dbt-field"><label class="dbt-label">Ghi chú</label>' +
        '<input id="cpNote" class="dbt-input" placeholder="VD: Khách trả một phần"></div>' +
      '<div class="dbt-btn-row"><button class="dbt-btn dbt-btn-secondary" onclick="closeModal()">Hủy</button>' +
        '<button class="dbt-btn" style="flex:1" onclick="submitCollectPartial()"><svg class="ico" aria-hidden="true"><use href="#i-money"></use></svg> Thu tiền</button></div>');
  }

  function submitCollectPartial() {
    var customerId = parseInt(state.detailCustomerId, 10);
    var amount = parseMoney(document.getElementById('cpAmount').value);
    var note = document.getElementById('cpNote').value;

    if (!customerId || !amount) { toast(' Thiếu khách hàng hoặc số tiền', 'err'); return; }

    api(API + '/payment', {
      method: 'POST',
      body: JSON.stringify({ customerId: customerId, amount: amount, note: note || 'Thu một phần' })
    }).then(function (res) {
      closeModal();
      toast(' Đã thu ' + money(res.data.appliedAmount) + ' · Còn nợ ' + money(res.data.balanceAfter), 'ok');
      refreshOverview();
      if (state.detail) openDetail(state.detailCustomerId);
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function submitPayment() {
    var customerId = parseInt(document.getElementById('pmCustomer').value, 10);
    var amount = parseMoney(document.getElementById('pmAmount').value);
    var note = document.getElementById('pmNote').value;
    if (!customerId || !amount) { toast(' Thiếu khách hàng hoặc số tiền', 'err'); return; }

    api(API + '/payment', {
      method: 'POST',
      body: JSON.stringify({ customerId: customerId, amount: amount, note: note })
    }).then(function (res) {
      closeModal();
      toast(' Đã thu ' + money(res.data.appliedAmount) + ' · Còn nợ ' + money(res.data.balanceAfter), 'ok');
      refreshOverview();
      if (state.detail) openDetail(state.detailCustomerId);
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function submitGroup() {
    var customerId = parseInt(document.getElementById('gpCustomer').value, 10);
    var groupId = document.getElementById('gpGroupId').value.trim();
    var groupName = document.getElementById('gpGroupName').value.trim();
    var platform = document.getElementById('gpPlatform').value;
    if (!customerId || !groupId) { toast(' Thiếu khách hàng hoặc Group ID', 'err'); return; }

    api(API + '/notify/customer-groups', {
      method: 'POST',
      body: JSON.stringify({ customerId: customerId, groupId: groupId, groupName: groupName, platform: platform })
    }).then(function () {
      closeModal();
      toast(' Đã liên kết nhóm Zalo cho khách', 'ok');
      loadGroups();
      if (state.tab === 'zalohub' || state.tab === 'notify') loadNotify();
    }).catch(function (e) {
      toast(' ' + (e.message || 'Không liên kết được'), 'err');
    });
  }

  function unlinkGroup(id) {
    if (!window.confirm('Gỡ liên kết nhóm Zalo này?')) return;
    api(API + '/groups/' + id, { method: 'DELETE' }).then(function () {
      toast(' Đã gỡ liên kết', 'ok');
      // Xoá khỏi state NGAY để dòng biến mất tức thì (không phụ thuộc
      // request GET lại) → tránh cảm giác "đã gỡ nhưng vẫn hiện".
      state.groups = (state.groups || []).filter(function (g) { return g.id !== id; });
      render();
      loadGroups();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function submitPerm() {
    var staffId = document.getElementById('pmStaff').value;
    var customerId = parseInt(document.getElementById('pmPermCustomer').value, 10);
    if (!staffId || !customerId) { toast(' Thiếu nhân viên hoặc khách hàng', 'err'); return; }

    api(API + '/permissions', {
      method: 'POST',
      body: JSON.stringify({ staffId: staffId, customerId: customerId, canRecordPayment: true })
    }).then(function () {
      closeModal();
      toast(' Đã phân quyền', 'ok');
      loadPermissions();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function revokePerm(staffId, customerId) {
    if (!window.confirm('Thu hồi quyền của ' + staffId + '?')) return;
    api(API + '/permissions', {
      method: 'DELETE',
      body: JSON.stringify({ staffId: staffId, customerId: customerId })
    }).then(function () {
      toast(' Đã thu hồi quyền', 'ok');
      loadPermissions();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function applyReconciliation() {
    if (!window.confirm('Xử lý các sai lệch đối soát?\n\n• Ghi bút toán ORDER_DEBT cho đơn thiếu\n• Đồng bộ số dư khách với sổ công nợ\n\nMọi thay đổi đều được ghi audit log.')) return;
    api(API + '/reconciliation', { method: 'POST', body: JSON.stringify({ apply: true }) })
      .then(function (res) {
        toast(' Đã xử lý ' + res.data.summary.fixed + ' vấn đề', 'ok');
        loadReconciliation();
        refreshOverview();
      }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  // ── Loaders ────────────────────────────────────────────────────────────
  function loadGroups() {
    // Cần cả danh sách KHÁCH để dựng bộ lọc "Chưa liên kết nhóm Zalo".
    // Nếu chưa có customers → gọi /customers trước.
    var needCustomers = !(state.customers && state.customers.length);
    var pGroups = api(API + '/groups').then(function (res) {
      state.groups = res.data || [];
    });
    var p = needCustomers
      ? pGroups.then(function () {
          return api(API + '/customers').then(function (res) {
            state.customers = res.data || [];
          }).catch(function () { /* giữ nguyên danh sách cũ */ });
        })
      : pGroups;
    return p.then(function () {
      render();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function loadPermissions() {
    return api(API + '/permissions').then(function (res) {
      state.permissions = res.data || { permissions: [], staff: [] };
      render();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function loadReconciliation() {
    state.reconciliation = null;
    render();
    return api(API + '/reconciliation').then(function (res) {
      state.reconciliation = res.data;
      render();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  // ── Thông báo Zalo (BeerZaloHub) ───────────────────────────────────────
  function loadNotify() {
    state.notify = null;
    state.notifyHistory = null;
    render();
    return Promise.all([
      api(API + '/notify/settings'),
      api(API + '/notify/history?limit=100'),
      // Danh sách nhóm Zalo để chọn khi gửi tin thử
      state.groups && state.groups.length ? Promise.resolve({ data: state.groups }) : api(API + '/groups'),
      // Giao dịch đã gạch nợ nhưng chưa gửi tin (chỉ liệt kê, không gửi)
      api(API + '/notify/missing?lookbackDays=30'),
      // Hàng đợi thông báo bền vững + thống kê + trạng thái provider
      // (chỉ tải 1 trang JOB_PAGE_SIZE dòng — phân trang ở server)
      api(API + notifyJobsUrl()),
      api(API + '/notify/summary'),
      api(API + '/notify/provider-status'),
      api(API + '/notify/keg-lost-template').catch(function (e) {
        return { success: false, error: e && e.message ? e.message : 'Không đọc được mẫu tin' };
      }),
    ]).then(function (res) {
      state.notify = res[0].data;
      state.notifyHistory = res[1].data;
      state.groups = res[2].data || [];
      state.notifyMissing = (res[3].data && res[3].data.items) || [];
      state.notifyJobs = res[4].data || null;
      state.notifyJobSummary = (res[5].data && res[5].data.jobs) || null;
      state.notifyProviderStatus = res[6].data || null;
      state.notifyFallbackStatus = null;
      if (res[7] && res[7].success && res[7].data) {
        state.kegLostTemplate = res[7].data;
        state.kegLostTemplateError = null;
      } else {
        state.kegLostTemplate = state.kegLostTemplate || null;
        state.kegLostTemplateError = (res[7] && res[7].error) || 'Không đọc được mẫu cảnh báo vỏ thiếu';
      }
      render();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  /**
   * Tải lại riêng hàng đợi thông báo (dùng sau khi gửi lại / bộ lọc đổi).
   */
  function loadNotifyJobs() {
    var q = notifyJobsUrl();
    return Promise.all([
      api(API + q),
      api(API + '/notify/summary'),
    ]).then(function (res) {
      state.notifyJobs = res[0].data || null;
      state.notifyJobSummary = (res[1].data && res[1].data.jobs) || null;
      render();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function toggleNotifyEnabled() {
    var btn = document.getElementById('omiEnabled');
    if (!btn) return;
    var on = !btn.classList.contains('on');
    btn.classList.toggle('on', on);
    if (state.notify) state.notify.enabled = on;
  }

  /**
   * Gửi lại tin thông báo cho 1 giao dịch (được nhân viên xác nhận).
   *  Gửi THẬT vào nhóm Zalo của khách — luôn hỏi trước.
   */
  function resendNotify(txId, customerName) {
    if (!window.confirm('Gửi tin thông báo công nợ tới nhóm Zalo của "' + customerName + '"?')) return;
    api(API + '/notify/resend', {
      method: 'POST',
      body: JSON.stringify({ txId: txId }),
    })
      .then(function () {
        toast(' Đã gửi lại tin thông báo', 'ok');
        loadNotify();
      })
      .catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function toggleNotifyManualDebt() {
    var btn = document.getElementById('omiManualDebt');
    if (!btn) return;
    var on = !btn.classList.contains('on');
    btn.classList.toggle('on', on);
    if (state.notify) state.notify.notifyManualDebt = on;
  }

  function toggleNotifyKegLost() {
    var btn = document.getElementById('omiKegLost');
    if (!btn) return;
    var on = !btn.classList.contains('on');
    btn.classList.toggle('on', on);
    if (state.notify) state.notify.kegLostNotifyEnabled = on;
  }

  function saveNotifySettings() {
    // ⚠️ CP11 — không còn ô "OmiCall API key" / "Base URL": OmniCall đã bị
    // gỡ khỏi runtime. Cấu hình thông báo giờ chỉ gồm bật/tắt, kênh và
    // tiêu đề — tất cả đọc thẳng từ bảng `settings`.
    var titleEl = document.getElementById('omiTitle');
    var enEl = document.getElementById('omiEnabled');
    var mdEl = document.getElementById('omiManualDebt');
    var klEl = document.getElementById('omiKegLost');

    var patch = {};
    if (titleEl && titleEl.value.trim()) patch.title = titleEl.value.trim();
    if (enEl) patch.enabled = enEl.classList.contains('on');
    if (mdEl) patch.notifyManualDebt = mdEl.classList.contains('on');
    if (klEl) patch.kegLostNotifyEnabled = klEl.classList.contains('on');

    var bodyEl = document.getElementById('kegLostBody');
    var templateSave = bodyEl
      ? api(API + '/notify/keg-lost-template', {
          method: 'PUT',
          body: JSON.stringify({ body: bodyEl.value }),
        })
      : Promise.resolve(null);

    Promise.all([
      api(API + '/notify/settings', {
        method: 'POST',
        body: JSON.stringify(patch),
      }),
      templateSave,
    ]).then(function () {
      toast(' Đã lưu cấu hình thông báo', 'ok');
      loadNotify();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  /**
   * Chuyển kênh gửi tin nhắn.
   *
   * ⚠️ Rollback chỉ là đổi ngược giá trị — không xoá dữ liệu.
   */
  function switchNotifyProvider() {
    var sel = document.getElementById('notifyProviderSelect');
    if (!sel) return;
    var requested = String(sel.value || '').trim();
    if (!requested) return;

    if (!window.confirm('Đổi kênh gửi tin nhắn sang "' + requested + '"?')) return;

    api(API + '/notify/gateway/provider', {
      method: 'POST',
      body: JSON.stringify({ provider: requested }),
    }).then(function () {
      toast(' Đã đổi kênh gửi tin nhắn', 'ok');
      loadNotify();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  /**
   * ⚠️ CP11 — `saveFallbackChain()` và `moveFallbackProvider()` đã bị gỡ.
   *
   * Chuỗi dự phòng (BeerZaloHub → OmniCall) không còn tồn tại. Khi connector
   * Zalo mất session, việc dự phòng là **Manual Group Relay** ở phía
   * BeerZaloHub (nhân viên chép & xác nhận) — không phải một provider khác.
   */

  /**
   * ⚠️ CP11 — `testOmiCallConnection()` đã bị gỡ.
   *
   * OmniCall không còn tồn tại nên không có "API key" để dán và không có
   * endpoint OmniCall để kiểm tra. Việc kiểm tra kết nối của hệ thống bây
   * giờ là trạng thái connector BeerZaloHub (xem mục "Trạng thái kết nối"
   * trong phần trên).
   */

  function openNotifyTestSendModal() {
    // CHỈ cho phép gửi thử vào nhóm đã liên kết trong tab "Nhóm Zalo" của Sổ công nợ.
    var groups = state.groups || [];
    var opts = groups.map(function (g) {
      return '<option value="' + esc(g.group_id) + '">' +
        esc((g.customer_name || ('#' + g.customer_id)) + ' — ' + (g.group_name || g.group_id)) +
        '</option>';
    }).join('');
    var body =
      '<div class="dbt-field">' +
        '<label class="dbt-label">Chọn nhóm Zalo</label>' +
        '<select id="ntConvId" class="dbt-select">' +
          (opts ? opts : '<option value="">— Chưa có nhóm nào được liên kết —</option>') +
        '</select>' +
        '<div class="dbt-hint">Chỉ gửi thử vào nhóm đã liên kết trong tab <b><svg class="ico" aria-hidden="true"><use href="#i-chat"></use></svg> Nhóm Zalo</b> của Sổ công nợ.</div>' +
      '</div>' +
      '<div class="dbt-field">' +
        '<label class="dbt-label">Nội dung tin nhắn</label>' +
        '<textarea id="ntText" class="dbt-input" rows="3" placeholder="Để trống để dùng tin nhắn mặc định"></textarea>' +
      '</div>';
    showModal(' Gửi tin thử qua BeerZaloHub', body +
      '<div class="dbt-btn-row">' +
        '<button class="dbt-btn dbt-btn-secondary" onclick="closeModal()">Huỷ</button>' +
        '<button class="dbt-btn" style="flex:1" onclick="sendNotifyTest()"><svg class="ico" aria-hidden="true"><use href="#i-mail"></use></svg> Gửi tin</button>' +
      '</div>');
  }

  function sendNotifyTest() {
    var selEl = document.getElementById('ntConvId');
    var txtEl = document.getElementById('ntText');
    // CHỈ gửi vào nhóm đã liên kết trong Sổ công nợ — không nhận conv_id tự do.
    var convId = (selEl && selEl.value) || '';
    if (!convId) { toast(' Chưa chọn nhóm Zalo', 'err'); return; }

    api(API + '/notify/test-send', {
      method: 'POST',
      body: JSON.stringify({ convId: convId, text: txtEl ? txtEl.value : '' }),
    }).then(function () {
      toast(' Đã gửi tin nhắn thử', 'ok');
      closeModal();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  // ── Sepay ──────────────────────────────────────────────────────────────
  function loadSepay() {
    state.sepay = null;
    render();
    return Promise.all([
      api(SEPAY_API + '/status'),
      api(SEPAY_API + '/transactions' + (state.sepayFilter ? '?status=' + state.sepayFilter : '')),
      api(SEPAY_API + '/bank-accounts'),
    ]).then(function (res) {
      state.sepay = res[0].data;
      state.sepayTx = (res[1].data && res[1].data.items) || [];
      state.sepayBankAccounts = res[2].data || [];
      render();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function filterSepay(status) {
    state.sepayFilter = status || '';
    state.sepayTxPage = 1;
    loadSepay();
  }

  function toggleSepayAutoSettle() {
    var btn = document.getElementById('sepAutoSettle');
    if (!btn) return;
    var on = !btn.classList.contains('on');
    btn.classList.toggle('on', on);
    if (state.sepay) state.sepay.autoSettle = on;
  }

  function toggleSepayAutoPoll() {
    var btn = document.getElementById('sepAutoPoll');
    if (!btn) return;
    var on = !btn.classList.contains('on');
    btn.classList.toggle('on', on);
    if (state.sepay) state.sepay.autoPollEnabled = on;
  }

  function saveSepaySettings() {
    var patch = {};
    var tokenEl = document.getElementById('sepApiToken');
    var secretEl = document.getElementById('sepWebhookSecret');
    var prefixEl = document.getElementById('sepPrefix');
    var autoEl = document.getElementById('sepAutoSettle');
    var pollEl = document.getElementById('sepAutoPoll');
    var pollIntEl = document.getElementById('sepAutoPollInterval');

    // Chỉ gửi field có thay đổi (để không xoá secret đã lưu)
    if (tokenEl && tokenEl.value.trim()) patch.apiToken = tokenEl.value.trim();
    if (secretEl && secretEl.value.trim()) patch.webhookSecret = secretEl.value.trim();
    if (prefixEl && prefixEl.value.trim()) patch.paymentCodePrefix = prefixEl.value.trim();
    if (autoEl) patch.autoSettle = autoEl.classList.contains('on');
    if (pollEl) patch.autoPollEnabled = pollEl.classList.contains('on');
    if (pollIntEl) {
      var iv = parseInt(pollIntEl.value, 10);
      if (!isNaN(iv) && iv >= 1) patch.autoPollIntervalMin = iv;
    }

    api(SEPAY_API + '/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }).then(function () {
      toast(' Đã lưu cấu hình Sepay', 'ok');
      loadSepay();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function reconcileSepay() {
    toast(' Đang đối soát với Sepay...');
    api(SEPAY_API + '/reconcile', { method: 'POST', body: JSON.stringify({}) })
      .then(function (res) {
        var d = res.data || {};
        var msg = ' Đối soát xong — thêm ' + (d.added || 0) + ', gạch nợ ' + (d.settled || 0) + ', lỗi ' + (d.failed || 0);
        var repaired = d.repairedCodes && d.repairedCodes.fixed;
        if (repaired) msg += ' · đã sửa ' + repaired + ' mã khách';
        toast(msg, 'ok');
        loadSepay();
        refreshOverview();
      }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  /**
   * Sửa mã khách lưu sai trong giao dịch Sepay.
   *
   *  Lỗi lịch sử: bản cũ bỏ hết dấu phân tách rồi match `KH\d{3,8}` (greedy)
   * → nội dung "…KH0006-211126-18:37:58…" bị trích thành "KH00062111".
   * Nút này trích lại mã đúng cho toàn bộ giao dịch đã lưu.
   */
  function repairSepayCodes() {
    toast(' Đang sửa mã khách trong giao dịch Sepay...');
    api(SEPAY_API + '/repair-codes', { method: 'POST', body: JSON.stringify({}) })
      .then(function (res) {
        var d = res.data || {};
        if (d.fixed) {
          toast(' Đã sửa ' + d.fixed + '/' + d.scanned + ' mã khách', 'ok');
        } else {
          toast(' Tất cả mã khách đều đúng (không cần sửa)', 'ok');
        }
        loadSepay();
      }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function assignSepayCustomer(txId) {
    var custId = prompt('Nhập ID khách hàng cần gạch nợ (ví dụ 9):');
    if (!custId) return;
    api(SEPAY_API + '/transactions/' + txId + '/assign', {
      method: 'POST',
      body: JSON.stringify({ customerId: parseInt(custId, 10) }),
    }).then(function (res) {
      var d = res.data || {};
      toast(' Đã gạch nợ ' + money(d.applied || 0) + (d.credit ? ' · Dư ' + money(d.credit) : ''), 'ok');
      loadSepay();
      refreshOverview();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function ignoreSepayTx(txId) {
    if (!window.confirm('Bỏ qua giao dịch này?')) return;
    api(SEPAY_API + '/transactions/' + txId + '/ignore', {
      method: 'POST',
      body: JSON.stringify({ note: 'Bỏ qua bởi nhân viên' }),
    }).then(function () {
      toast(' Đã bỏ qua', 'ok');
      loadSepay();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  // ── Gạch nợ thông minh: đăng ký số tài khoản cho khách ──────────────
  function openSepayBankAccountModal(customerId) {
    var acc = null;
    (state.sepayBankAccounts || []).forEach(function (a) {
      if (String(a.id) === String(customerId)) acc = a;
    });

    var cid = acc ? acc.id : '';
    var name = acc ? acc.name : '';
    if (!acc) {
      var raw = prompt('Nhập ID khách hàng cần đăng ký số tài khoản (ví dụ 29):');
      if (!raw) return;
      cid = parseInt(raw, 10);
      if (!cid || isNaN(cid)) { toast(' ID khách không hợp lệ', 'err'); return; }
    }

    var number = prompt(
      'Số tài khoản ngân hàng của khách ' + (name || ('#' + cid)) +
      '\n(VD: 1988888779779)\n\n' +
      '→ Hệ thống sẽ tự nhận diện giao dịch gửi từ số tài khoản này.',
      acc ? acc.bank_account : ''
    );
    if (number === null) return;
    number = String(number).replace(/\D/g, '');
    if (!number) { toast(' Số tài khoản không được để trống', 'err'); return; }

    var holder = prompt('Tên chủ tài khoản (VD: BUI TRUONG VAN) — có thể bỏ trống:', acc ? (acc.bank_account_name || '') : '');
    if (holder === null) holder = '';

    api(SEPAY_API + '/bank-accounts', {
      method: 'POST',
      body: JSON.stringify({
        customerId: cid,
        accountNumber: number,
        accountHolder: holder || null,
      }),
    }).then(function (res) {
      var d = res.data || {};
      var msg = ' Đã đăng ký số TK ' + d.accountNumber + ' cho khách #' + cid;
      if (d.resmart && d.resmart.settled > 0) {
        msg += ' · Đã gạch nợ ' + d.resmart.settled + ' giao dịch chờ';
      }
      toast(msg, 'ok');
      loadSepay();
      refreshOverview();
    }).catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function sepaySmartRematch() {
    if (!window.confirm('Chạy lại gạch nợ thông minh cho toàn bộ giao dịch đang chờ?')) return;
    api(SEPAY_API + '/smart-rematch', { method: 'POST' })
      .then(function (res) {
        var d = res.data || {};
        toast(
          ' Đã xử lý ' + d.scanned + ' giao dịch · gạch nợ ' + d.settled +
          ' · còn lại ' + d.failed,
          d.settled > 0 ? 'ok' : 'info'
        );
        loadSepay();
        refreshOverview();
      })
      .catch(function (e) { toast(' ' + e.message, 'err'); });
  }

  function loadForTab(tab) {
    if (tab === 'overview' || tab === 'customers') return refreshOverview();
    if (tab === 'sepay') return loadSepay();
    if (tab === 'zalohub') return loadZaloHub();
    if (tab === 'groups' || tab === 'phase2k' || tab === 'notify') return loadZaloHub();
    if (tab === 'permissions') return loadPermissions();
    if (tab === 'reconciliation') return loadReconciliation();
    return Promise.resolve();
  }

  // ── Init ───────────────────────────────────────────────────────────────
  (async function init() {
    try {
      await refreshOverview();
    } catch (e) {
      document.getElementById('app').innerHTML =
        '<div class="dbt-empty"><svg class="ico" aria-hidden="true"><use href="#i-close"></use></svg> Không tải được dữ liệu: ' + esc(e.message) + '</div>';
    }
  })();

  // Expose cho onclick inline
  window.showTab = showTab;
  window.openDetail = openDetail;
  window.quickEntry = quickEntry;
  window.closeModal = closeModal;
    window.submitPayment = submitPayment;
    window.submitGroup = submitGroup;
  window.unlinkGroup = unlinkGroup;
  window.submitPerm = submitPerm;
  window.revokePerm = revokePerm;
  window.applyReconciliation = applyReconciliation;
    window.openPaymentModal = openPaymentModal;
    window.openClaimContentModal = openClaimContentModal;
    window.onClaimQRChange = onClaimQRChange;
    window.renderClaimQR = renderClaimQR;
    window.copyClaimMessage = copyClaimMessage;
    window.openClaimPreviewModal = openClaimPreviewModal;
    window.regenerateClaimMessage = regenerateClaimMessage;
  window.openGroupModal = openGroupModal;
  window.openGroupModalFor = openGroupModalFor;
  // Phase 2K (BeerZaloHub catalog + mapping)
  window.p2kSearchGroups = p2kSearchGroups;
  window.p2kSyncCatalog = p2kSyncCatalog;
  window.p2kOpenLink = p2kOpenLink;
  window.p2kSubmitLink = p2kSubmitLink;
  window.p2kUnlink = p2kUnlink;
  window.setGroupFilter = setGroupFilter;
  window.loadOmiGroups = loadOmiGroups;
  window.onPickOmiGroup = onPickOmiGroup;
  window.filterOmiGroups = filterOmiGroups;
  window.searchOmiGroups = searchOmiGroups;
  window.copyGroupId = copyGroupId;
  window.openPermModal = openPermModal;
  window.collectAll = collectAll;
  window.collectPartial = collectPartial;
  // Sepay — gạch nợ tự động
  window.filterSepay = filterSepay;
  window.toggleSepayAutoSettle = toggleSepayAutoSettle;
  window.toggleSepayAutoPoll = toggleSepayAutoPoll;
  window.saveSepaySettings = saveSepaySettings;
  window.reconcileSepay = reconcileSepay;
  window.repairSepayCodes = repairSepayCodes;
  window.assignSepayCustomer = assignSepayCustomer;
  window.ignoreSepayTx = ignoreSepayTx;
  window.submitCollectPartial = submitCollectPartial;
  // Thông báo Zalo qua BeerZaloHub
  window.loadNotify = loadNotify;
  window.toggleNotifyEnabled = toggleNotifyEnabled;
  window.toggleNotifyManualDebt = toggleNotifyManualDebt;
  window.toggleNotifyKegLost = toggleNotifyKegLost;
  window.saveNotifySettings = saveNotifySettings;
  // CP11 — testOmiCallConnection đã bị gỡ (OmniCall không còn tồn tại)
  window.openNotifyTestSendModal = openNotifyTestSendModal;
  window.sendNotifyTest = sendNotifyTest;
  window.resendNotify = resendNotify;
  // Kênh gửi (CP11: đã bỏ chuỗi dự phòng)
  window.switchNotifyProvider = switchNotifyProvider;
  // Hàng đợi thông báo (notification jobs) + trạng thái provider
  window.setNotifyJobFilter = setNotifyJobFilter;
  window.setNotifyJobPage = setNotifyJobPage;
  // Phân trang client 5 dòng/trang cho mọi danh sách
  window.setListPage = setListPage;
  window.retryNotifyJob = retryNotifyJob;
  window.checkProviderConnection = checkProviderConnection;
  // Gạch nợ thông minh (Sepay)
  window.openSepayBankAccountModal = openSepayBankAccountModal;
  window.sepaySmartRematch = sepaySmartRematch;
  // Helper escape chuỗi cho inline onclick — PHẢI export vì inline handler
  // chạy ở global scope (không thấy hàm trong IIFE).
  window.jsArg = jsArg;
  // Chọn dấu +/− cho lệnh nhập nhanh (bàn phím mobile không có phím "+")
  window.setQuickSign = setQuickSign;
  window.setQuickPaymentMethod = setQuickPaymentMethod;
})();
