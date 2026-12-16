// Sales Page JavaScript — Card-Based POS v2
// Single column layout: customer search → product cards → total/checkout

// ============================================================
// SAFE JSON — never crash on non-JSON / offline responses
// ============================================================
async function safeJson(res) {
  if (!res || !res.ok) {
    try {
      const clone = res.clone();
      const text = await clone.text();
      if (text && text.length < 200) {
        try {
          const parsed = JSON.parse(text);
          if (parsed.offline || (parsed.error && parsed.error.toLowerCase().includes('offline'))) {
            return { _offline: true, _raw: text };
          }
        } catch (_) {}
      }
    } catch (_) {}
    return null;
  }
  try {
    return await res.json();
  } catch (e) {
    try {
      const text = await res.clone().text();
      return null;
    } catch (_) {
      return null;
    }
  }
}

/**
 * SAFE JSON (giữ lỗi HTTP) — dùng khi cần biết server TỪ CHỐI vì lý do gì.
 * Khác safeJson: trả về body JSON của lỗi 4xx/5xx (vd 409 DUPLICATE_SAME_DAY_SALE)
 * thay vì null (null dễ bị hiểu nhầm là "mất mạng").
 */
async function safeJsonKeepError(res) {
  if (!res || !res.ok) {
    try {
      const text = await res.clone().text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (parsed.offline || (parsed.error && String(parsed.error).toLowerCase().includes('offline'))) {
            return { _offline: true, _raw: text };
          }
          return parsed;
        } catch (_) {}
      }
    } catch (_) {}
    return null;
  }
  try {
    return await res.json();
  } catch (e) {
    return null;
  }
}

// ============================================================
// STATE
// ============================================================
let products = [];
let customers = [];
let priceMap = {};
let editingSaleId = null;
let kegEditSaleId = null;  // Sale ID đang thao tác vỏ
let kegSubmitting = false; // Guard: prevent double click submit

// ============================================================
// CURRENCY HELPERS
// ============================================================

/**
 * Format number → "1.000.000"
 */
function _fmt(n) {
  if (n == null || isNaN(n)) return '0';
  return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(n);
}

function formatVND(n) {
  if (n == null || isNaN(n)) return '0đ';
  return _fmt(n) + 'đ';
}

// ============================================================
// INPUT HANDLERS (gắn vào paymentAmount input)
// ============================================================


/**
 * Gọi trong onChange của input.
 * - Strip dots → parse number
 * - Auto-format hiển thị
 */
// Expose helpers for HTML oninput
window._fmt = _fmt;

let saleState = {
  customerId: null,
  items: [],  // [{productId, qty, price}]
  newShopEligible: false,
  newShopCreatedDay: null,
  promotionEnabled: true,
  promoSettings: null,  // Cài đặt khuyến mãi từ server
  newShopSummary: null,  // Tổng sản lượng + lít tặng trong tháng mở quán (từ API)
  isInNewShopPeriod: false,  // Khách đang trong thời gian quán mới
  canReceiveReward: false,  // Có thể nhận thưởng tháng
  qrConfig: null,  // Cài đặt QR fallback từ server
  qrAccountsCache: [],  // Danh sách QR account active
  currentInvoiceQR: null,  // QR đang chọn cho hoá đơn hiện tại
  driverUsername: null,  // Tài xế được gán đơn (Admin chọn)
  preorderDate: null,  // Ngày giao của đơn đặt trước (YYYY-MM-DD, null = giao ngay)
  driversCache: null  // Danh sách tài xế (lazy-load 1 lần)
};

let _productById = new Map();
let _productBySlug = new Map();
let _customerById = new Map();
const _LOW_STOCK_THRESHOLD = 30;

// ============================================================
// MAPS
// ============================================================
function _rebuildMaps() {
  _productById.clear();
  _productBySlug.clear();
  products.forEach(function(p) {
    _productById.set(p.id, p);
    if (p.slug) _productBySlug.set(p.slug, p);
  });
  _customerById.clear();
  customers.forEach(function(c) { _customerById.set(c.id, c); });
}

function getProduct(productId) {
  if (productId == null) return null;
  return _productById.get(Number(productId)) || null;
}

function getCustomer(customerId) {
  if (customerId == null) return null;
  return _customerById.get(Number(customerId)) || null;
}

function getProductBySlug(slug) {
  if (!slug) return null;
  return _productBySlug.get(String(slug)) || null;
}

// ============================================================
// PRICING
// ============================================================
/* ── Giá theo khách hàng ────────────────────────────────────────
 * Thứ tự ưu tiên (giống server routes/api/sales.js getEffectivePrice):
 *   1. priceMap[customerId][productId]
 *   2. priceMap[customerId]._bySlug[productSlug]
 *   3. product.sell_price
 */
function getCustomerPrice(customerId, product) {
  if (!product) return 0;
  var cid = customerId ? String(customerId) : null;
  var pid = product.id;
  var pslug = product.slug || '';

  if (cid && priceMap[cid]) {
    var cmap = priceMap[cid];
    if (cmap[pid] !== undefined && cmap[pid] !== null && cmap[pid] !== '') {
      var p = Number(cmap[pid]);
      if (Number.isFinite(p) && p > 0) return p;
    }
    if (cmap._bySlug && cmap._bySlug[pslug] !== undefined) {
      var sp = Number(cmap._bySlug[pslug]);
      if (Number.isFinite(sp) && sp > 0) return sp;
    }
  }
  return product.sell_price || 0;
}

function getEffectivePrice(product) {
  return getCustomerPrice(saleState.customerId, product);
}

// ============================================================
// INIT
// ============================================================
window.addEventListener('data:mutated', function(e) {
  var ent = e.detail && e.detail.entity;
  if (ent === 'sale' || ent === 'product') {
    loadSaleHistory();
  }
  // Reload products when inventory changes (after sale/delete/edit)
  if (ent === 'inventory' || ent === 'sale') {
    reloadSaleProducts();
  }
  if (ent === 'product' && typeof window.loadSalesData === 'function') {
    window.loadSalesData();
  }
});

window.addEventListener('realtime:refetch', function(e) {
  var entities = e.detail && e.detail.entities ? e.detail.entities : [];
  if (entities.indexOf('all') !== -1 || entities.indexOf('orders') !== -1 ||
      entities.indexOf('sales') !== -1 || entities.indexOf('inventory') !== -1 ||
      entities.indexOf('products') !== -1) {
    loadSaleHistory();
  }
});

// Refresh QR pool khi user quay lại tab (admin vừa đổi QR ở tab khác)
document.addEventListener('visibilitychange', function() {
  if (!document.hidden && saleState.qrAccountsCache) {
    loadQRAccountsForInvoice().catch(function() {});
  }
});

function initSalesPage(data) {
  products = data.products || [];
  customers = (data.customers || []).sort(function(a, b) {
    return (a.name || '').localeCompare(b.name || '', 'vi');
  });
  priceMap = data.priceMap || {};

  // Load promotion settings từ server
  loadPromoSettings();

  // Load QR config từ server
  loadQRConfig();

  // Close dropdown when clicking outside the customer search area
  // Guarded by a flag to prevent duplicate listeners if initSalesPage is re-called
  if (!window._salesOutsideClickBound) {
    window._salesOutsideClickBound = true;
    document.addEventListener('click', function(e) {
      var search = document.getElementById('customerSearch');
      var dropdown = document.getElementById('customerDropdown');
      if (!search || !dropdown) return;
      var searchBox = search.closest('.sale-section-customer');
      if (searchBox && searchBox.contains(e.target)) return;
      if (e.target === search) return;
      showCustomerDropdown(false);
    });
  }

  Object.keys(priceMap).forEach(function(cid) {
    var cmap = priceMap[cid];
    if (cmap._bySlug === undefined) {
      var bySlug = {};
      Object.keys(cmap).forEach(function(key) {
        if (key !== '_bySlug') {
          var product = getProductBySlug(key);
          if (product) bySlug[key] = cmap[key];
        }
      });
      cmap._bySlug = bySlug;
    }
  });

  _rebuildMaps();
  renderProducts();
  populateSaleHistoryMonthFilter();
  loadSaleHistory();
}

// Refresh tồn vỏ (keg_balance) của khách trong cache sau khi sửa đơn
async function refreshCustomerKegBalance(customerId) {
  if (!customerId) return;
  try {
    var res = await fetch('/api/customers/' + customerId + '?fields=keg_balance', { cache: 'no-store' });
    if (!res.ok) return;
    var data = await res.json();
    if (data == null || data.keg_balance == null) return;
    var cached = getCustomer(customerId);
    if (cached) {
      cached.keg_balance = Number(data.keg_balance) || 0;
    }
  } catch (e) { /* im lặng — không chặn luồng chính */ }
}

// Reload products from server (for inventory/sale changes)
async function reloadSaleProducts() {  try {
    const res = await fetch('/api/products');
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data)) {
      products = data;
      _rebuildMaps();
      renderProducts();
    }
  } catch (e) {
    console.error('[SALES] reloadSaleProducts error:', e);
  }
}

// Load promotion settings từ server
async function loadPromoSettings() {
  try {
    const res = await fetch('/api/promotions/settings');
    if (!res.ok) return null;
    const data = await res.json();
    if (data.success) {
      saleState.promoSettings = data.data;
      return data.data;
    }
  } catch (err) {
    // silent
  }
  return null;
}

// Load QR config từ server
async function loadQRConfig() {
  try {
    const res = await fetch('/api/settings/qr-config', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data) {
      saleState.qrConfig = data;
      return data;
    }
  } catch (err) {
    // silent
  }
  return null;
}

let saleHistoryPage = 1;
let saleHistoryYear = null;
let saleHistoryMonth = null;
let saleHistoryTotalPages = 1;
// Lọc "HÔM NAY" (2026-11-29): chỉ hiện đơn lập trong ngày hôm nay.
// MẶC ĐỊNH = BẬT. Chỉ tắt khi người dùng CHỌN THÁNG trong dropdown.
let saleHistoryOnlyToday = true;

function loadSaleHistory() {
  var page = saleHistoryPage || 1;
  var year = saleHistoryYear;
  var month = saleHistoryMonth;
  var onlyToday = saleHistoryOnlyToday;

  var url = '/sale/history?page=' + page;
  // Khi lọc "HÔM NAY" → bỏ qua bộ lọc tháng (ngày hôm nay luôn thuộc
  // tháng hiện tại; giữ cả 2 sẽ tạo giao nhau rỗng khi đang xem tháng khác).
  if (!onlyToday && year && month) {
    url += '&year=' + year + '&month=' + month;
  }
  if (onlyToday) {
    url += '&today=1';
  }

  fetch(url, { cache: 'no-store' })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data) return;
      var sales = data.sales || [];
      saleHistoryTotalPages = data.totalPages || 1;
      renderSaleHistory(sales, data.page || 1, saleHistoryTotalPages);
    })
    .catch(function() {
      var el = document.getElementById('saleHistoryList');
      if (el) el.innerHTML = '<div class="sale-history-empty">Không tải được lịch sử</div>';
    });
}

function goSaleHistoryPage(page) {
  if (page < 1 || page > saleHistoryTotalPages) return;
  saleHistoryPage = page;
  loadSaleHistory();
}

function filterSaleHistoryByMonth(year, month) {
  saleHistoryYear = year;
  saleHistoryMonth = month;
  saleHistoryPage = 1;
  // Chọn THÁNG → tắt lọc "HÔM NAY" (xem trong tháng).
  // Chọn "HÔM NAY" / "Tất cả" → bật lọc "HÔM NAY" (mặc định của trang).
  saleHistoryOnlyToday = !(year && month);
  loadSaleHistory();
}

function onSaleHistoryMonthChange(value) {
  // "HÔM NAY" (mặc định) và "Tất cả" → xem đơn hôm nay.
  if (!value || value === 'today' || value === 'all') {
    filterSaleHistoryByMonth(null, null);
    return;
  }
  var parts = value.split('-');
  filterSaleHistoryByMonth(parseInt(parts[0]), parseInt(parts[1]));
}

/**
 * Bật/tắt bộ lọc "HÔM NAY" cho danh sách ĐƠN GẦN ĐÂY.
 *
 * @param {boolean} [force] - bật (true) / tắt (false). Bỏ trống → toggle.
 *   (Giữ lại để các nơi khác gọi được; dropdown dùng onSaleHistoryMonthChange.)
 */
function toggleSaleHistoryToday(force) {
  var next = (typeof force === 'boolean') ? force : !saleHistoryOnlyToday;
  saleHistoryOnlyToday = next;
  saleHistoryPage = 1;
  loadSaleHistory();
}

/**
 * Đổ danh sách bộ lọc "ĐƠN GẦN ĐÂY".
 *
 *  MẶC ĐỊNH = "HÔM NAY" (2026-11-29):
 *   Trang Bán hàng phải luôn mở ra bằng đơn CỦA HÔM NAY. Khi người dùng
 *   chọn tháng → xem đơn trong tháng đó; chọn lại "Hôm nay" → về ngày.
 */
function populateSaleHistoryMonthFilter() {
  var sel = document.getElementById('saleHistoryMonth');
  if (!sel) return;
  var now = new Date();
  // Option đầu tiên = HÔM NAY (mặc định).
  var options = [{ label: 'Hôm nay', value: 'today' }];
  for (var i = 0; i < 12; i++) {
    var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    var y = d.getFullYear();
    var m = d.getMonth() + 1;
    var label = 'Tháng ' + m + ' / ' + y;
    var val = y + '-' + String(m).padStart(2, '0');
    options.push({ label: label, value: val });
  }
  options.push({ label: 'Tất cả', value: 'all' });
  sel.innerHTML = options.map(function(o) {
    return '<option value="' + o.value + '">' + o.label + '</option>';
  }).join('');
  // Mặc định chọn "HÔM NAY".
  sel.value = 'today';
  // Also add event listener as backup
  sel.addEventListener('change', function(e) {
    onSaleHistoryMonthChange(e.target.value);
  });
  //  CHỈ set state, KHÔNG gọi loadSaleHistory() ở đây.
  // initSalesPage() gọi loadSaleHistory() ngay sau → tránh fetch trùng 2 lần.
  saleHistoryYear = null;
  saleHistoryMonth = null;
  saleHistoryPage = 1;
  saleHistoryOnlyToday = true;
}

function renderSaleHistory(sales, page, totalPages) {
  var container = document.getElementById('saleHistoryList');
  if (!container) return;

  if (sales.length === 0) {
    container.innerHTML = '<div class="sale-history-empty">Chưa có đơn nào gần đây</div>';
    renderSaleHistoryPagination(page, totalPages);
    return;
  }

  container.innerHTML = sales.map(function(s) {
    var customerName = s.customer_name || 'Khách lẻ';

    // Format date with sale_time if available
    var dateStr = '';
    if (s.date) {
      var dateParts = s.date.split('-');
      if (s.sale_time) {
        // Use sale_time for accurate time
        var timeParts = s.sale_time.split(':');
        var d = new Date(parseInt(dateParts[0]), parseInt(dateParts[1]) - 1, parseInt(dateParts[2]),
                         parseInt(timeParts[0]), parseInt(timeParts[1]), 0);
      } else {
        var d = new Date(parseInt(dateParts[0]), parseInt(dateParts[1]) - 1, parseInt(dateParts[2]), 7, 0, 0);
      }
      dateStr = d.toLocaleString('vi-VN', {
        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
      });
    }
    var itemNames = (s.items || []).map(function(i) {
      return (i.product_name || 'SP') + ' x' + i.quantity;
    }).join(', ');

    // Tính tổng số lít từ items (tìm số trong tên sản phẩm VD: "Bia 30L" x 5 = 150L)
    // Nếu tên không chứa số L (VD: bia bom vàng, bia pet) → mặc định 1 lít / dòng
    var totalLiters = 0;
    (s.items || []).forEach(function(item) {
      var name = item.product_name || '';
      var match = name.match(/(\d+)\s*[Ll]/);
      var per = match ? (parseInt(match[1], 10) || 1) : 1;
      totalLiters += per * (parseInt(item.quantity, 10) || 0);
    });

    var totalStr = formatVND(s.total || 0);
    var isReturned = s.status === 'returned';
    var typeLabel = '';
    if (s.type === 'replacement') typeLabel = '<span style="color:var(--warning);font-size:11px;margin-left:6px;">Đổi lỗi</span>';
    else if (s.type === 'damage_return') typeLabel = '<span style="color:var(--red);font-size:11px;margin-left:6px;">Trả hàng</span>';

    // Badge đơn đặt trước (chờ giao 07:00 / đã đẩy giao)
    var preorderLabel = '';
    if (s.preorder_status === 'SCHEDULED') {
      preorderLabel = '<span class="sale-history-preorder sale-history-preorder--wait"><svg class="ico" aria-hidden="true"><use href="#i-clock-alert"></use></svg> Đặt trước: ' +
        escHtml(formatVnDate(s.preorder_date)) + ' (Chờ giao 07:00)</span>';
    } else if (s.preorder_status === 'RELEASED') {
      preorderLabel = '<span class="sale-history-preorder sale-history-preorder--done"><svg class="ico" aria-hidden="true"><use href="#i-box"></use></svg> Đã đẩy giao ' +
        escHtml(formatVnDate(s.preorder_date)) + '</span>';
    }

    // Hiển thị kegs info
    var kegsInfo = '';
    if (totalLiters > 0 || s.deliver_kegs > 0 || s.return_kegs > 0) {
      var parts = [];
      if (totalLiters > 0) parts.push('Số lượng: ' + totalLiters + 'L');
      if (s.deliver_kegs > 0) parts.push('Giao: ' + s.deliver_kegs);
      if (s.return_kegs > 0) parts.push('Thu: ' + s.return_kegs);
      kegsInfo = '<div class="sale-history-kegs">' + parts.join('   |   ') + '</div>';
    }

    return '<div class="sale-history-item" onclick="viewSale(' + s.id + ')">' +
      '<div class="sale-history-top">' +
        '<div class="sale-history-customer">' + escHtml(customerName) + typeLabel + '</div>' +
        '<div class="sale-history-total">' + totalStr + '</div>' +
      '</div>' +
      '<div class="sale-history-meta">#' + s.id + ' · ' + dateStr + '</div>' +
      (preorderLabel ? '<div class="sale-history-preorder-row">' + preorderLabel + '</div>' : '') +
      '<div class="sale-history-items">' + escHtml(itemNames) + '</div>' +
      kegsInfo +
      '<div class="sale-history-actions">' +
        '<button class="action-view" onclick="viewInvoice(' + s.id + '); event.stopPropagation();"><svg class="ico" aria-hidden="true"><use href="#i-eye"></use></svg> Xem</button>' +
        '<button class="action-return" onclick="returnSale(' + s.id + '); event.stopPropagation();"><svg class="ico" aria-hidden="true"><use href="#i-box"></use></svg> Trả</button>' +
        '<button class="action-edit" onclick="openEditSale(' + s.id + '); event.stopPropagation();"' + (isReturned ? ' disabled' : '') + '><svg class="ico" aria-hidden="true"><use href="#i-edit"></use></svg> Sửa</button>' +
        '<button class="action-delete" onclick="deleteSale(' + s.id + '); event.stopPropagation();"><svg class="ico" aria-hidden="true"><use href="#i-trash"></use></svg> Xóa</button>' +
      '</div>' +
    '</div>';
  }).join('');
  renderSaleHistoryPagination(page, totalPages);
}

// Phân trang cho sale history
function renderSaleHistoryPagination(page, totalPages) {
  var container = document.getElementById('saleHistoryPagination');
  if (!container) return;
  if (totalPages <= 1) {
    container.innerHTML = '';
    return;
  }
  var prevDisabled = page <= 1 ? 'disabled' : '';
  var nextDisabled = page >= totalPages ? 'disabled' : '';
  container.innerHTML =
    '<div class="sale-history-pagination">' +
      '<button class="pag-btn" onclick="goSaleHistoryPage(' + (page - 1) + ')" ' + prevDisabled + '>‹</button>' +
      '<span class="pag-info">' + page + ' / ' + totalPages + '</span>' +
      '<button class="pag-btn" onclick="goSaleHistoryPage(' + (page + 1) + ')" ' + nextDisabled + '>›</button>' +
    '</div>';
}

// ============================================================
// INVOICE — single source of truth: window._invoiceContext (set on open, cleared on close)
// ============================================================
window._invoiceContext = null;

/** API có thể trả { sale: {...} } (route /sale/:id) hoặc object phẳng (một số proxy). */
function extractSaleFromResponse(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.error && !data.id) return null;
  if (data.sale && typeof data.sale === 'object') return data.sale;
  if (data.id != null && (data.items !== undefined || data.total !== undefined)) return data;
  return null;
}

/**
 * Chuẩn hóa hóa đơn — luôn dùng items[], totalAmount, bottleGiven / bottleReceived.
 * Hỗ trợ alias: products → items; deliver_kegs / return_kegs.
 */
function normalizeInvoice(sale) {
  if (!sale || typeof sale !== 'object') return null;
  var rawItems = sale.items || sale.products || [];
  if (!Array.isArray(rawItems)) rawItems = [];

  var items = rawItems.map(function(it) {
    var qty = Number(it.quantity != null ? it.quantity : it.qty) || 0;
    var price = Number(it.price != null ? it.price : it.unitPrice) || 0;
    // ── SSOT Reward Deduction (2026-12-01) ────────────────────────────
    // quantity          = số lượng khách ĐẶT
    // paid_quantity     = số lượng TÍNH TIỀN
    // reward_quantity   = lượng thưởng GIAO
    // delivered_quantity= số lượng GIAO thực tế
    var paidQty = Number(it.paid_quantity != null ? it.paid_quantity : it.paidQuantity);
    var rewardQty = Number(it.reward_quantity != null ? it.reward_quantity : it.rewardQuantity) || 0;
    var deliveredQty = Number(it.delivered_quantity != null ? it.delivered_quantity : it.deliveredQuantity);
    if (!isFinite(paidQty)) paidQty = qty;
    if (!isFinite(deliveredQty) || deliveredQty <= 0) deliveredQty = qty;
    return {
      name: it.name || it.product_name || it.productName || 'SP',
      quantity: qty,
      price: price,
      paid_quantity: paidQty,
      reward_quantity: rewardQty,
      delivered_quantity: deliveredQty,
      product_id: it.product_id != null ? it.product_id : it.productId
    };
  });

  var totalAmount = sale.totalAmount != null ? Number(sale.totalAmount) : (sale.total != null ? Number(sale.total) : NaN);
  if (!Number.isFinite(totalAmount)) {
    totalAmount = items.reduce(function(sum, it) { return sum + it.quantity * it.price; }, 0);
  }

  var bottleGiven = sale.bottleGiven != null ? Number(sale.bottleGiven) : (sale.deliver_kegs != null ? Number(sale.deliver_kegs) : 0);
  var bottleReceived = sale.bottleReceived != null ? Number(sale.bottleReceived) : (sale.return_kegs != null ? Number(sale.return_kegs) : 0);
  if (!Number.isFinite(bottleGiven)) bottleGiven = 0;
  if (!Number.isFinite(bottleReceived)) bottleReceived = 0;

  // Tính bottleBefore từ keg_balance_after của invoice
  var bottleAfter = sale.keg_balance_after != null ? Number(sale.keg_balance_after) : null;
  var bottleBefore = null;
  if (bottleAfter !== null && bottleGiven !== null && bottleReceived !== null) {
    bottleBefore = bottleAfter - bottleGiven + bottleReceived;
  }

  var cid = sale.customer_id != null ? sale.customer_id : sale.customerId;
  var createdAt = sale.created_at || sale.date;
  return {
    id: sale.id,
    customer: {
      id: cid != null ? Number(cid) : null,
      name: sale.customer_name || sale.customerName || 'Khách lẻ',
      keg_balance: sale.customer_keg_balance != null ? Number(sale.customer_keg_balance) : null,
      debt_code: sale.customer_debt_code || sale.debt_code || null
    },
    items: items,
    totalAmount: totalAmount,
    bottleGiven: bottleGiven,
    bottleReceived: bottleReceived,
    bottleBefore: bottleBefore,
    bottleAfter: bottleAfter,
    date: createdAt,
    sale_time: sale.sale_time || null,
    status: sale.status,
    type: sale.type,
    promo_type: sale.promo_type || null,
    reward_liters_used: sale.reward_liters_used || 0,
    promo_free_liters: sale.promo_free_liters || 0,
    raw: sale
  };
}

/**
 * Generate VietQR payment URL
 *
 *  SEPAY — nhúng mã khách (KHxxxx) vào nội dung chuyển khoản.
 *   VietQR đóng gói nội dung vào mã QR (EMV/napas 24 từ trường chứa
 *   "Thanh toan" + nội dung). Ngân hàng chuyển nội dung đó sang nội dung
 *   giao dịch thật → SePay đọc được mã khách → hệ thống tự gạch nợ.
 *
 *   Nội dung gốc của bạn được GIỮ NGUYÊN, mã khách được THÊM VÀO CUỐI.
 *   Ví dụ: "Chuyen khoan" → "Chuyen khoan KH0007"
 *
 * @param {object} invoice - invoice object with id and totalAmount
 * @returns {string} VietQR image URL
 */
function generateVietQR(invoice) {
  var amount = invoice && invoice.totalAmount ? Math.round(invoice.totalAmount) : 0;
  var invoiceId = invoice && invoice.id ? invoice.id : '';

  var bankCode, accountNo, accountName, template, defaultContent;

  if (saleState.currentInvoiceQR) {
    // Dùng QR đang chọn cho hoá đơn này
    var qr = saleState.currentInvoiceQR;
    bankCode = qr.bank_code;
    accountNo = qr.account_no;
    accountName = qr.account_name;
    template = qr.template || 'compact2';
    defaultContent = qr.default_content || 'Thanh toan HD {invoice_id}';
  } else {
    // Fallback về cài đặt QR cũ
    var config = saleState.qrConfig || {};
    bankCode = config.qrBankCode || 'ICB';
    accountNo = config.qrAccountNo || '107875230331';
    accountName = config.qrAccountName || 'NGUYEN MINH QUAN';
    template = config.qrTemplate || 'compact2';
    defaultContent = config.qrDefaultContent || 'Thanh toan HD {invoice_id}';
  }

  // Xử lý nội dung: thay {invoice_id} bằng số hóa đơn
  var content = defaultContent.replace(/\{invoice_id\}/gi, invoiceId);

  // ── SEPAY: thêm mã khách (KHxxxx) ───────────────────────────────────
  // VietQR đóng gói nội dung vào mã QR → ngân hàng chuyển nội dung đó sang
  // nội dung giao dịch thật → SePay đọc được mã khách → hệ thống tự gạch nợ.
  // Mã khách đã được gán sẵn cho mọi khách (migration 061 + POST /api/customers).
  var debtCode = invoice && invoice.customer ? invoice.customer.debt_code : null;
  if (debtCode) {
    // Bỏ mã cũ nếu nội dung mặc định đã chứa mã → tránh lặp "KH0001 KH0001"
    var safeCode = String(debtCode).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    content = content.replace(new RegExp('\\b' + safeCode + '\\b', 'gi'), '');
    content = (content.replace(/\s+/g, ' ').trim() + ' ' + debtCode).trim();
  }

  // ── SEPAY: nội dung PHẢI bắt đầu bằng "SEVQR" ────────────────────────
  // SePay chỉ nhận thông báo biến động số dư khi nội dung thanh toán bắt
  // đầu bằng từ khoá SEVQR (VD: "SEVQR Chuyen tien") — áp dụng cho mọi
  // ngân hàng để không phụ thuộc tài khoản nhận nào được chọn.
  // Thêm TRƯỚC khi cắt độ dài để phần cắt vẫn giữ tiền tố ở đầu.
  if (!/^SEVQR\b/i.test(content)) {
    content = ('SEVQR ' + content).trim();
  }

  // VietQR giới hạn nội dung (~50 ký tự) — cắt bớt nhưng LUÔN giữ mã khách.
  if (content.length > 50) {
    var suffix = debtCode ? ' ' + debtCode : '';
    var head = content.slice(0, Math.max(0, 50 - suffix.length)).trim();
    content = (head + suffix).trim();
  }

  var encodedContent = encodeURIComponent(content);
  var encodedName = encodeURIComponent(accountName.toUpperCase());

  return 'https://img.vietqr.io/image/' + bankCode.toUpperCase() + '-' + accountNo + '-' + template + '.png?amount=' +
    amount + '&addInfo=' + encodedContent + '&accountName=' + encodedName;
}

/**
 * Load danh sách QR account active từ server (cache)
 */
async function loadQRAccountsForInvoice() {
  try {
    var res = await fetch('/api/settings/qr-accounts/active', { cache: 'no-store' });
    if (!res.ok) {
      saleState.qrAccountsCache = [];
      return [];
    }
    var data = await res.json();
    saleState.qrAccountsCache = Array.isArray(data) ? data : [];
    return saleState.qrAccountsCache;
  } catch (err) {
    saleState.qrAccountsCache = [];
    return [];
  }
}

/**
 * Fill dropdown chọn QR trong modal hoá đơn
 */
function populateInvoiceQRSelect() {
  var select = document.getElementById('invQRSelect');
  if (!select) return;

  var list = saleState.qrAccountsCache || [];
  if (list.length === 0) {
    select.style.display = 'none';
    select.innerHTML = '';
    return;
  }

  var html = '';
  list.forEach(function(qr) {
    var label = qr.label + ' — ' + qr.bank_code + ' ' + qr.account_no;
    html += '<option value="' + qr.id + '">' + escHtml(label) + '</option>';
  });
  select.innerHTML = html;
  select.style.display = '';
  // Reset selection to first
  select.value = String(list[0].id);
  saleState.currentInvoiceQR = list[0];
}

/**
 * Handler khi user đổi QR trong dropdown
 */
function onInvoiceQRChange(qrId) {
  var id = parseInt(qrId);
  var list = saleState.qrAccountsCache || [];
  var qr = list.find(function(q) { return q.id === id; });
  if (!qr) {
    saleState.currentInvoiceQR = null;
    return;
  }
  saleState.currentInvoiceQR = qr;
  // Re-render QR image
  var invImg = document.getElementById('vietqrImage');
  if (invImg) {
    var modal = document.getElementById('invPosModal');
    var invoice = modal && modal._currentInvoice ? modal._currentInvoice : null;
    if (invoice) {
      invImg.src = generateVietQR(invoice);
      invImg.style.display = '';
    }
  }
}

/**
 * Đơn giá dùng để ĐỊNH GIÁ quà tặng trên hoá đơn.
 * Dòng thưởng có price = 0 → phải tra giá ở nơi khác, theo thứ tự:
 *   1. Giá ghi trên chính dòng đơn (dòng thường).
 *   2. Bảng giá của khách (getCustomerPrice) theo product_id.
 *   3. Giá của dòng KHÁC cùng sản phẩm trong cùng hoá đơn.
 * Không tìm được → 0 (không hiện giá trị quà).
 */
function resolveInvoiceUnitPrice(item, invoice) {
  var p = Number(item && item.price);
  if (Number.isFinite(p) && p > 0) return p;

  var pid = item && item.product_id;
  var customerId = invoice && invoice.customer ? invoice.customer.id : null;
  if (pid != null && Array.isArray(products)) {
    var prod = products.find(function(x) { return Number(x.id) === Number(pid); });
    if (prod) {
      var cp = Number(getCustomerPrice(customerId, prod)) || 0;
      if (cp > 0) return cp;
      var sp = Number(prod.sell_price) || 0;
      if (sp > 0) return sp;
    }
  }

  var items = (invoice && invoice.items) || [];
  for (var i = 0; i < items.length; i++) {
    var other = items[i];
    if (other === item) continue;
    var sameProduct = pid != null
      ? Number(other.product_id) === Number(pid)
      : (other.name && item.name && other.name === item.name);
    var op = Number(other.price);
    if (sameProduct && Number.isFinite(op) && op > 0) return op;
  }
  return 0;
}

/**
 * Cột thành tiền của món TẶNG: hiện GIÁ TRỊ quà nhưng GẠCH NGANG.
 * Khách thấy được giá trị quà nhận, mà không hiểu nhầm là bị tính tiền
 * (khoản này KHÔNG cộng vào tổng thanh toán).
 */
function giftValueHtml(qty, unitPrice) {
  var n = (Number(qty) || 0) * (Number(unitPrice) || 0);
  if (!(n > 0)) return '';
  return '<span class="invoice-item-gift-value" title="Quà tặng miễn phí — không tính tiền">' + formatVND(n) + '</span>';
}

function renderInvoiceModalContent(invoice, saleIdForActions) {
  var orderEl = document.getElementById('invOrderId');
  var metaEl = document.getElementById('invCustomerMeta');
  var itemsList = document.getElementById('invItemsList');
  var invActions = document.getElementById('invActions');
  var vietqrBlock = document.getElementById('vietqrBlock');
  if (!itemsList) { return; }
  if (!orderEl) orderEl = document.getElementById('invOrderId');
  if (!invActions) invActions = document.getElementById('invActions');


  var invDateEl = document.getElementById('invDate');
  var invKegDeliver = document.getElementById('invKegDeliver');
  var invKegReturn = document.getElementById('invKegReturn');
  var invKegBalance = document.getElementById('invKegBalance');
  var invTotalValue = document.getElementById('invTotalValue');
  var vietqrImage = document.getElementById('vietqrImage');

  // Reset all fields to safe defaults
  if (orderEl) orderEl.textContent = '#—';
  if (metaEl) metaEl.textContent = '—';
  if (invDateEl) invDateEl.textContent = '';
  if (invKegDeliver) invKegDeliver.textContent = '0';
  if (invKegReturn) invKegReturn.textContent = '0';
  if (invKegBalance) invKegBalance.textContent = '0';
  if (invTotalValue) invTotalValue.textContent = '0đ';
  if (vietqrBlock) vietqrBlock.style.display = 'none';
  if (vietqrImage) vietqrImage.src = '';

  var modal = document.getElementById('invPosModal');
  if (modal) modal.classList.remove('compact', 'ultra-compact');

  if (!invoice) {
    itemsList.innerHTML =
      '<div class="inv-empty-state" style="text-align:center;padding:28px 16px;color:var(--text-muted);font-size:13px;line-height:1.5;">' +
      'Không có dữ liệu hóa đơn.<br><span style="font-size:12px;opacity:0.85;">Thử tải lại hoặc chọn đơn khác.</span></div>';
    if (invActions) invActions.innerHTML = '';
    return;
  }

  var sid = saleIdForActions != null ? saleIdForActions : invoice.id;
  if (!Number.isFinite(sid) || sid == null) sid = invoice.id;
  var dateStr = '';
  if (invoice.date) {
    var parts = invoice.date.split('-');
    if (invoice.sale_time) {
      // Use sale_time for accurate time
      var timeParts = invoice.sale_time.split(':');
      var d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]),
                       parseInt(timeParts[0]), parseInt(timeParts[1]), 0);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(invoice.date)) {
      // Legacy: date-only string → assume noon to avoid UTC offset issue
      var d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]), 12, 0, 0);
    } else {
      var d = new Date(invoice.date);
    }
    dateStr = d.toLocaleString('vi-VN', {
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  }

  if (orderEl) orderEl.textContent = '#' + sid;
  if (metaEl) metaEl.textContent = (invoice.customer && invoice.customer.name) || 'Khách lẻ';
  if (invDateEl) invDateEl.textContent = dateStr;

  // Compact mode
  // ⚠️ Số dòng HIỂN THỊ thực tế có thể NHIỀU HƠN `invoice.items.length`
  //    (mỗi dòng có thưởng được tách thêm 1 dòng "Tặng X") → phải tính
  //    theo số dòng render thật, nếu không modal bị tràn khi có thưởng.
  var itemCount = (invoice.items || []).reduce(function (n, it) {
    var orderedQty = Number(it.quantity) || 0;
    var paidQty = Number(it.paid_quantity != null ? it.paid_quantity : it.quantity) || 0;
    var rewardQty = Number(it.reward_quantity || 0);
    var isFree = it.price === 0 || it.price === null || it.price === undefined;
    var hasReward = rewardQty > 0 || paidQty !== orderedQty;
    // Dòng thưởng riêng (price=0) → 1 dòng; dòng đặt có thưởng → 2 dòng.
    return n + (isFree ? 1 : (hasReward && rewardQty > 0 ? 2 : 1));
  }, 0);
  if (modal) {
    modal.classList.remove('compact', 'ultra-compact');
    if (itemCount > 6) modal.classList.add('ultra-compact');
    else if (itemCount > 3) modal.classList.add('compact');
  }

  var rows = (invoice.items || []).map(function(item) {
    // ⚠️ SSOT Reward Deduction: dòng có THƯỞNG → `quantity` là số lượng ĐẶT,
    //    `paid_quantity` là phần TÍNH TIỀN, `delivered_quantity` là phần GIAO.
    var orderedQty = Number(item.quantity) || 0;
    var paidQty = Number(item.paid_quantity != null ? item.paid_quantity : item.quantity) || 0;
    var rewardQty = Number(item.reward_quantity || 0);
    // ⚠️ KHÔNG thêm dòng "giao XL · tính tiền YL" (2026-12-01): dòng đó lặp
    //    lại số lượng đã hiện ở "xN" → hoá đơn rối mà không thêm thông tin.
    //    Mỗi con số chỉ xuất hiện MỘT lần: số lượng ở "xN", đơn giá ở
    //    "21.000đ", thành tiền ở cột phải.
    var hasReward = rewardQty > 0 || paidQty !== orderedQty;

    // Đơn giá: dòng thường lấy price; dòng tặng (price=0) tra giá để ĐỊNH GIÁ quà.
    var unitPrice = resolveInvoiceUnitPrice(item, invoice);
    // Tổng tiền = phần TÍNH TIỀN × giá (bia thưởng không tính tiền).
    var lineTotal = paidQty * (item.price || 0);
    var shortName = (item.name || 'SP').slice(0, 20);
    var isUltra = modal && modal.classList.contains('ultra-compact');
    var isFree = item.price === 0 || item.price === null || item.price === undefined;

    // ── DÒNG CHÍNH (phần TÍNH TIỀN) ──────────────────────────────────
    // Nếu dòng này có thưởng, chỉ hiện phần TÍNH TIỀN ở đây; phần tặng
    // được tách thành DÒNG RIÊNG bên dưới (không gộp chung) → khách
    // nhìn thấy rõ "tặng bao nhiêu lít".
    //
    // 2 dạng dòng thưởng:
    //  (a) Dòng lẫn đặt + thưởng (price>0, reward_quantity>0) → tách 2 dòng.
    //  (b) Dòng thưởng riêng (price=0, reward_quantity>0) → dòng "Tặng X".
    var isRewardRow = isFree && rewardQty > 0;
    var nameHtml = isRewardRow
      ? '<div class="invoice-item-name"><svg class="ico" aria-hidden="true"><use href="#i-gift"></use></svg> ' + escHtml(shortName) + '</div>'
      : (isFree
        ? '<div class="invoice-item-name"><svg class="ico" aria-hidden="true"><use href="#i-gift"></use></svg> ' + escHtml(shortName) + '</div>'
        : '<div class="invoice-item-name">' + escHtml(shortName) + '</div>');

    // Số lượng hiện ở cột phải:
    //  - Dòng thưởng (price=0) → hiện LƯỢNG TẶNG.
    //  - Dòng thường có thưởng → hiện LƯỢNG TÍNH TIỀN (đã trừ phần tặng).
    var qtyLabel = isRewardRow
      ? 'TẶNG ' + rewardQty + 'L'
      : (hasReward ? paidQty + 'L' : orderedQty + 'L');

    var mainRow = '<div class="invoice-item' + (isRewardRow ? ' invoice-item-reward' : '') + '">' +
      '<div class="invoice-item-left">' +
        nameHtml +
        (isUltra ? '' : '<small>' +
          (isRewardRow
            ? '<span class="invoice-tag">TẶNG</span> x' + rewardQty + ' · <span class="invoice-tag">Miễn phí</span>'
            : 'x' + (hasReward ? paidQty : orderedQty) + ' · ' + (isFree ? '<span class="invoice-tag">Miễn phí</span>' : formatVND(item.price))) +
        '</small>') +
      '</div>' +
      '<div class="invoice-item-total">' +
        (isUltra
          ? qtyLabel + ' × ' + (isFree ? '<span class="invoice-tag">Miễn phí</span>' : formatVND(lineTotal))
          : (isFree ? giftValueHtml(isRewardRow ? rewardQty : orderedQty, unitPrice) : formatVND(lineTotal))) +
      '</div>' +
    '</div>';

    // ── DÒNG THƯỞNG RIÊNG (tách khỏi dòng đặt) ───────────────────────
    // Dòng trong DB chứa CẢ đặt và tặng → hóa đơn phải TÁCH RA 2 dòng:
    //   "Bia Bom Vàng  x10 · 21.000đ"                   210.000đ
    //   "Tặng Bia Bom Vàng  TẶNG x40 · Miễn phí"   840.000đ (gạch ngang)
    //
    // Cột phải dòng thưởng = GIÁ TRỊ QUÀ (gạch ngang + màu nhạt) để khách
    // thấy giá trị mình được tặng, mà không hiểu nhầm là bị tính tiền:
    // khoản này KHÔNG cộng vào tổng thanh toán. "Miễn phí" đã nằm ở dòng con.
    var rewardSplitRow = '';
    if (!isRewardRow && hasReward && rewardQty > 0) {
      rewardSplitRow = '<div class="invoice-item invoice-item-reward">' +
        '<div class="invoice-item-left">' +
          '<div class="invoice-item-name"><svg class="ico" aria-hidden="true"><use href="#i-gift"></use></svg> Tặng ' + escHtml(shortName) + '</div>' +
          (isUltra ? '' : '<small><span class="invoice-tag">TẶNG</span> x' + rewardQty + ' · <span class="invoice-tag">Miễn phí</span></small>') +
        '</div>' +
        '<div class="invoice-item-total">' + (isUltra ? rewardQty + 'L × <span class="invoice-tag">Miễn phí</span>' : giftValueHtml(rewardQty, unitPrice)) + '</div>' +
      '</div>';
    }

    return mainRow + rewardSplitRow;
  }).join('');

  if (!rows) {
    itemsList.innerHTML =
      '<div class="inv-empty-state" style="text-align:center;padding:20px 16px;color:var(--text-muted);font-size:13px;">Đơn không có dòng sản phẩm.</div>';
  } else {
    itemsList.innerHTML = rows;
  }

  var customer = invoice.customer && invoice.customer.id != null ? getCustomer(invoice.customer.id) : null;
  var balance = (invoice.customer && invoice.customer.keg_balance != null)
    ? invoice.customer.keg_balance
    : (customer ? (customer.keg_balance || 0) : 0);

  if (invKegDeliver) invKegDeliver.textContent = String(invoice.bottleGiven || 0);
  if (invKegReturn) invKegReturn.textContent = String(invoice.bottleReceived || 0);
  if (invKegBalance) invKegBalance.textContent = String(balance);

  // Volume promotion note (async - fetch from API then update)
  var promoNoteEl = document.getElementById('invPromoNote');
  if (promoNoteEl) {
    promoNoteEl.innerHTML = ''; // Clear first
    // Async update after modal is shown
    buildVolumePromoNote(invoice).then(function(html) {
      if (html && promoNoteEl) {
        promoNoteEl.innerHTML = html;
        // Card vừa thêm → chiều cao modal đổi → scale lại (tránh modal nhảy)
        if (typeof autoScaleInvoiceModal === 'function') autoScaleInvoiceModal();
      }
    });
  }

  // Card " Thưởng quán mới" cho khách mới mở quán trong tháng.
  renderInvoiceNewShopNote(invoice);

  var totalDisplay = invoice.totalAmount;
  if (!Number.isFinite(totalDisplay) || totalDisplay == null) {
    // ⚠️ SSOT: tổng = SUM(paid_quantity × price) — bia thưởng KHÔNG tính tiền.
    totalDisplay = (invoice.items || []).reduce(function(sum, it) {
      var paid = Number(it.paid_quantity != null ? it.paid_quantity : it.quantity) || 0;
      return sum + paid * (it.price || 0);
    }, 0);
  }
  if (invTotalValue) invTotalValue.textContent = formatVND(totalDisplay);

  // QR — reset selection về QR đầu tiên (nếu có pool)
  saleState.currentInvoiceQR = null;
  if (saleState.qrAccountsCache && saleState.qrAccountsCache.length > 0) {
    saleState.currentInvoiceQR = saleState.qrAccountsCache[0];
  }
  populateInvoiceQRSelect();
  // Lưu invoice hiện tại lên modal để onInvoiceQRChange dùng
  var modal = document.getElementById('invPosModal');
  if (modal) modal._currentInvoice = invoice;

  var vietqrUrl = generateVietQR(invoice);
  if (vietqrBlock) vietqrBlock.style.display = '';
  if (vietqrImage) { vietqrImage.src = vietqrUrl; vietqrImage.style.display = ''; }

  // Actions — removed close button (use overlay click to close)
  if (invActions) {
    invActions.innerHTML = '';
  }
}

function showInvoiceModalElement() {
  var overlay = document.getElementById('invoiceModal');
  if (!overlay) return;
  overlay.classList.remove('hidden');
  overlay.style.pointerEvents = 'auto';
  document.body.classList.add('modal-open');
  if (!overlay._invOverlayBound) {
    overlay._invOverlayBound = true;
    overlay.addEventListener('click', function(e) {
      if (e.target === overlay) closeInvoice();
    });
  }
  // Auto-scale modal to fit viewport without scroll
  autoScaleInvoiceModal();
}

/* Auto-scale invoice modal to fit within 90vh without scroll — desktop only.
 *
 * ỔN ĐỊNH khi co giãn màn hình / cuộn:
 *   • Chỉ dùng `transform: scale()` — KHÔNG set `width`/`maxWidth` inline
 *     (set width inline khiến modal bị "kẹt" width cũ khi resize → nhảy layout).
 *   • Luôn reset sạch transform trước khi đo (đo trên transform cũ sẽ sai).
 *   • `transform-origin: top center` + `translateY` để modal luôn canh giữa.
 */
function autoScaleInvoiceModal() {
  var modal = document.querySelector('.inv-pos');
  if (!modal) return;
  // Skip scaling on mobile — let CSS handle 100dvh
  if (window.innerWidth <= 480) {
    modal.style.transform = '';
    modal.style.width = '';
    modal.style.maxWidth = '';
    modal.style.marginBottom = '';
    return;
  }
  // Wait for render
  requestAnimationFrame(function() {
    // Reset transform TRƯỚC khi đo — nếu không, chiều cao đo được đã bị scale cũ
    var prevTransform = modal.style.transform;
    var prevWidth = modal.style.width;
    var prevMaxWidth = modal.style.maxWidth;
    modal.style.transform = 'none';
    modal.style.width = '';
    modal.style.maxWidth = '';

    var modalRect = modal.getBoundingClientRect();
    var viewportHeight = window.innerHeight;
    var maxHeight = viewportHeight * 0.9;
    var needsScale = modalRect.height > maxHeight;

    if (needsScale) {
      var scale = maxHeight / modalRect.height;
      // Limit minimum scale to keep text readable
      scale = Math.max(scale, 0.7);
      modal.style.transformOrigin = 'top center';
      modal.style.transform = 'scale(' + scale + ')';
      // Canh giữa theo cả chiều ngang sau khi scale
      modal.style.marginBottom = '0';
    } else {
      modal.style.transform = '';
      modal.style.marginBottom = '';
    }
  });
}

/* Gọi lại auto-scale khi kích thước cửa sổ / hướng màn hình đổi
   (mobile: vuốt xoay, resize split-screen; desktop: co giãn cửa sổ). */
if (typeof window !== 'undefined' && !window._invResizeBound) {
  window._invResizeBound = true;
  var _invResizeTimer = null;
  var _invRelayout = function() {
    if (_invResizeTimer) clearTimeout(_invResizeTimer);
    _invResizeTimer = setTimeout(function() {
      var overlay = document.getElementById('invoiceModal');
      if (overlay && !overlay.classList.contains('hidden')) {
        autoScaleInvoiceModal();
      }
    }, 120);
  };
  window.addEventListener('resize', _invRelayout);
  window.addEventListener('orientationchange', _invRelayout);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', _invRelayout);
  }
}

/**
 * Mở modal hóa đơn — chỉ đọc dữ liệu (GET), không tạo / không cập nhật giao dịch.
 * @param {number|string|object|null} source — saleId, object sale đã có, hoặc null (empty state)
 */
async function openInvoiceModal(source) {
  // Load QR accounts (nếu cache rỗng, ví dụ tab mới mở)
  if (!saleState.qrAccountsCache || saleState.qrAccountsCache.length === 0) {
    try { await loadQRAccountsForInvoice(); } catch (e) {}
  }

  if (source == null || source === '') {
    window._invoiceContext = null;
    renderInvoiceModalContent(null, null);
    showInvoiceModalElement();
    return;
  }

  if (typeof source === 'object') {
    var invObj = normalizeInvoice(source);
    window._invoiceContext = invObj ? { saleId: invObj.id, rawSale: invObj.raw || source } : null;
    renderInvoiceModalContent(invObj, invObj && invObj.id);
    showInvoiceModalElement();
    return;
  }

  var saleId = parseInt(source, 10);
  if (!Number.isFinite(saleId) || saleId <= 0) {
    window._invoiceContext = null;
    renderInvoiceModalContent(null, null);
    showInvoiceModalElement();
    return;
  }

  try {
    var res = await fetch('/sale/' + saleId, { cache: 'no-store' });
    var data = await safeJson(res);
    if (!data) {
      showToast('Không tìm thấy đơn', 'error');
      window._invoiceContext = null;
      renderInvoiceModalContent(null, null);
      showInvoiceModalElement();
      return;
    }
    var sale = extractSaleFromResponse(data);
    if (!sale) {
      showToast('Không tìm thấy đơn', 'error');
      window._invoiceContext = null;
      renderInvoiceModalContent(null, null);
      showInvoiceModalElement();
      return;
    }
    var invoice = normalizeInvoice(sale);
    window._invoiceContext = invoice ? { saleId: saleId, rawSale: sale } : null;
    renderInvoiceModalContent(invoice, saleId);
    showInvoiceModalElement();
  } catch (err) {
    window._invoiceContext = null;
    renderInvoiceModalContent(null, null);
    showInvoiceModalElement();
    showToast('Lỗi tải đơn', 'error');
  }
}

function viewSale(saleId) {
  openInvoiceModal(saleId);
}

function viewInvoice(saleId) {
  openInvoiceModal(saleId);
}

// Mở modal vỏ từ trong invoice modal (chỉ đọc context / GET — không tạo giao dịch)
//  LUÔN GET LẠI ĐƠN từ server: nếu user vừa sửa đơn (đổi số vỏ giao) thì
//    window._invoiceContext.rawSale vẫn là bản CŨ → modal thu vỏ hiển thị sai.
function openKegFromInvoice(saleId) {
  fetch('/sale/' + saleId, { cache: 'no-store' })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      var s = data ? extractSaleFromResponse(data) : null;
      if (s) {
        // Đồng bộ cache invoice để các thao tác sau cũng dùng data mới
        var ctx = window._invoiceContext;
        if (ctx && Number(ctx.saleId) === Number(saleId)) {
          window._invoiceContext = { saleId: Number(saleId), rawSale: s };
        }
        openKegFromSaleData(s, saleId);
      } else {
        showToast('Không tìm thấy đơn', 'error');
      }
    })
    .catch(function() { showToast('Lỗi tải đơn', 'error'); });
}

function openKegFromSaleData(sale, saleId) {
  closeInvoice();
  openKegModalForSale(saleId, sale.customer_id, sale);
}

// Open keg modal for a specific sale — load sale data first
function returnSale(saleId) {
  fetch('/sale/' + saleId, { cache: 'no-store' })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data) { showToast('Không tìm thấy đơn', 'error'); return; }
      var sale = data.sale || data;
      if (!sale) { showToast('Không tìm thấy đơn', 'error'); return; }
      openKegModalForSale(saleId, sale.customer_id, sale);
    })
    .catch(function() { showToast('Lỗi tải đơn', 'error'); });
}

// Open keg modal pre-filled with sale info — uses CUSTOMER current state, not stale invoice state
// invoiceData should contain: deliver_kegs, return_kegs (current values of THIS sale)
// Logic: hiển thị "Tồn trước" = tồn HIỆN TẠI của khách (customer.keg_balance)
//        "Tồn sau" = tồn hiện tại - deliver cũ + return cũ + deliver mới - return mới
function openKegModalForSale(saleId, customerId, invoiceData) {
  var modal = document.getElementById('collectKegModal');
  if (!modal) return;

  kegEditSaleId = saleId;
  saleState.customerId = customerId ? Number(customerId) : null;
  saleState.newShopEligible = false;
  saleState.newShopCreatedDay = null;
  hideNewShopBadge();
  hidePromoPreview();
  kegSubmitting = false;

  // Extract current values from invoice (deliver/return của đơn này)
  var oldDeliverKegs = invoiceData?.deliver_kegs ?? 0;
  var oldReturnKegs = invoiceData?.return_kegs ?? 0;

  // Lấy tồn hiện tại của khách (real-time).
  // Ưu tiên `customer_keg_balance` trả về cùng đơn (đọc trực tiếp từ DB),
  // sau đó mới fallback về customer object trong cache.
  var customer = customerId ? getCustomer(customerId) : null;
  var currentCustomerBalance = invoiceData?.customer_keg_balance != null
    ? Number(invoiceData.customer_keg_balance)
    : (customer ? (customer.keg_balance || 0) : 0);

  // Store original invoice values for reference
  window._kegEditSale = {
    saleId: saleId,
    customerId: customerId,
    oldDelivered: oldDeliverKegs,
    oldReturned: oldReturnKegs,
    customerCurrentBalance: currentCustomerBalance
  };

  var customerName = invoiceData?.customer_name
    ? invoiceData.customer_name
    : (customer ? customer.name : 'Chưa chọn');

  // Hiển thị thông tin: Tồn hiện tại của khách
  var info = document.getElementById('collectKegInfo');
  if (info) {
    info.innerHTML = '<div style="font-size:13px;"><svg class="ico" aria-hidden="true"><use href="#i-user"></use></svg> ' + escHtml(customerName) + ' | Tồn hiện tại: <b>' + currentCustomerBalance + '</b></div>';
    info.dataset.balance = currentCustomerBalance;
  }

  // Current balance = tồn hiện tại của khách (KHÔNG phải tồn trước đơn)
  var currentBalanceEl = document.getElementById('collectKegCurrentBalance');
  if (currentBalanceEl) currentBalanceEl.textContent = currentCustomerBalance;

  // Reset inputs với giá trị HIỆN TẠI của invoice
  var deliverEl = document.getElementById('collectKegDeliver');
  var returnEl = document.getElementById('collectKegReturn');
  if (deliverEl) deliverEl.value = String(oldDeliverKegs);
  if (returnEl) returnEl.value = String(oldReturnKegs);

  updateCollectKegPreview();
  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
}

// Submit keg update for a sale
function submitCollectKegForSale(saleId) {
  if (kegSubmitting) return;
  kegSubmitting = true;

  var customerId = saleState.customerId;
  var deliver = parseInt(document.getElementById('collectKegDeliver')?.value) || 0;
  var returned = parseInt(document.getElementById('collectKegReturn')?.value) || 0;

  if (!customerId) {
    showToast('Vui lòng chọn khách hàng trước', 'error');
    return;
  }
  if (deliver === 0 && returned === 0) {
    showToast('Vui lòng nhập số vỏ', 'error');
    return;
  }

  // Call update-kegs API with saleId
  var body = { saleId: saleId, customerId: customerId, deliver: deliver, returned: returned };
  fetch('/api/sales/update-kegs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  .then(function(res) { return safeJson(res); })
  .then(function(data) {
    if (!data) { showToast('Lỗi kết nối', 'error'); return; }
    if (data.success) {
      showToast('Đã cập nhật vỏ', 'success');
      closeCollectKegModal();
      loadSaleHistory();
      // Reload invoice to show updated keg values
      var ctx = window._invoiceContext;
      if (ctx) {
        fetch('/sale/' + ctx.saleId, { cache: 'no-store' })
          .then(function(res) { return safeJson(res); })
          .then(function(respData) {
            var sale = respData ? extractSaleFromResponse(respData) : null;
            if (sale) {
              var inv = normalizeInvoice(sale);
              if (inv) {
                window._invoiceContext = { saleId: ctx.saleId, rawSale: sale };
                renderInvoiceModalContent(inv, ctx.saleId);
              }
            }
          })
          .catch(function(err) {
            // Silent fail
          });
      }
      window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'kegs' } }));
    } else {
      showToast(data.error || 'Lỗi cập nhật vỏ', 'error');
    }
  })
  .catch(function(err) {
    showToast('Lỗi kết nối', 'error');
  })
  .finally(function() {
    kegSubmitting = false;
  });
}

// Delete sale
function deleteSale(saleId) {
  if (!confirm('Xóa đơn #' + saleId + '? Hành động này không thể hoàn tác.')) return;
  fetch('/api/sales/' + saleId, { method: 'DELETE' })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data) { showToast('Lỗi kết nối', 'error'); return; }
      if (data.success) {
        showToast('Đã xóa đơn', 'success');
        window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'sale' } }));
        window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'product' } }));
      } else {
        showToast(data.error || 'Lỗi xóa đơn', 'error');
      }
    })
    .catch(function(err) { showToast('Lỗi kết nối', 'error'); });
}

// ============================================================
// MODAL SỬA ĐƠN — state riêng, KHÔNG đụng saleState của trang bán hàng
// ============================================================
// Lý do tách state: trang bán hàng có thể đang bán 1 đơn dở. Nếu modal sửa
// dùng chung `saleState`, người dùng gõ nhầm vào ô phía sau → mất đơn dở,
// hoặc bấm "BÁN HÀNG" → tạo đơn mới thay vì sửa đơn cũ.
let _editModalState = null;

/**
 * Đơn đã gắn thưởng sản lượng / quán mới → server chặn sửa
 * (code MONTHLY_BONUS_PROTECTED). Khoá NGAY khi mở modal, không đợi
 * bấm "Lưu" rồi mới báo lỗi.
 */
function isSaleRewardLocked(sale) {
  if (!sale) return false;
  if (sale.promo_type === 'MONTHLY_BONUS' || sale.promo_type === 'NEW_SHOP_BONUS') return true;
  if (Number(sale.reward_liters_used || 0) > 0) return true;
  if (sale.note && /Trả\s+(thưởng sản lượng|Thưởng quán mới)\s+tháng\s+\d+\/\d+/i.test(sale.note)) return true;
  return false;
}

/**
 * Mở modal sửa đơn.
 * @returns {Promise<Object|null>} state của modal, hoặc null nếu không mở được.
 */
async function openEditSaleModal(saleId) {
  var modal = document.getElementById('saleEditModal');
  if (!modal) return null; // Driver Portal không có modal → no-op an toàn

  var res = await fetch('/sale/' + saleId, { cache: 'no-store' });
  var data = await safeJson(res);
  if (!data) { showToast('Lỗi tải đơn', 'error'); return null; }

  var sale = data.sale || data;
  if (!sale) { showToast('Không tìm thấy đơn', 'error'); return null; }
  if (sale.status === 'returned') {
    showToast('Đơn đã trả hàng, không thể sửa', 'error');
    return null;
  }

  var items = (sale.items || []).map(function (it) {
    return {
      productId: Number(it.product_id),
      qty: Number(it.quantity || 0),
      price: Number(it.price || 0)
    };
  }).filter(function (it) { return it.productId; });

  var locked = isSaleRewardLocked(sale);

  _editModalState = {
    saleId: Number(saleId),
    customerId: sale.customer_id ? Number(sale.customer_id) : null,
    customerName: sale.customer_name || '',
    items: items,
    locked: locked,
    lockReason: locked
      ? 'Đơn này đã gắn thưởng sản lượng nên không thể sửa. Muốn đổi, hãy xoá đơn rồi tạo lại.'
      : ''
  };

  var title = document.getElementById('saleEditModalTitle');
  if (title) {
    title.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-edit"></use></svg> Sửa đơn #' + _editModalState.saleId;
  }

  renderEditModal();
  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
  return _editModalState;
}

/** Render nội dung modal từ _editModalState. */
function renderEditModal() {
  var st = _editModalState;
  if (!st) return;

  var alertEl = document.getElementById('saleEditAlert');
  if (alertEl) {
    if (st.locked) {
      alertEl.className = 'sale-edit-alert sale-edit-alert--warn';
      alertEl.textContent = st.lockReason;
      alertEl.classList.remove('hidden');
    } else {
      alertEl.className = 'sale-edit-alert hidden';
      alertEl.textContent = '';
    }
  }

  var nameEl = document.getElementById('saleEditCustomerName');
  if (nameEl) {
    nameEl.textContent = st.customerName
      ? st.customerName + (st.customerId ? ' #' + st.customerId : '')
      : 'Khách lẻ';
  }

  var hidden = document.getElementById('saleEditCustomerId');
  if (hidden) hidden.value = st.customerId || '';
  var search = document.getElementById('saleEditCustomerSearch');
  if (search && document.activeElement !== search) search.value = st.customerName || '';

  var list = document.getElementById('saleEditItems');
  if (list) {
    if (st.items.length === 0) {
      list.innerHTML = '<div class="sale-edit-empty">Chưa có sản phẩm nào</div>';
    } else {
      list.innerHTML = st.items.map(function (it) {
        var p = getProduct(it.productId);
        var name = p ? p.name : 'SP #' + it.productId;
        var dis = st.locked ? ' disabled' : '';
        return '<div class="sale-edit-item-row' + (it.qty === 0 ? ' sale-edit-item-row--zero' : '') +
          '" data-pid="' + it.productId + '">' +
          '<div class="sale-edit-item-row__name" title="' + escAttr(name) + '">' + escHtml(name) +
            '<span class="sale-edit-item-row__zero-hint" style="display:none">sắp xoá</span></div>' +
          '<input type="number" class="sale-edit-item-row__price" min="0" step="1" value="' + it.price + '"' +
            ' oninput="onEditItemPriceChange(' + it.productId + ', this.value)"' + dis + '>' +
          '<input type="number" class="sale-edit-item-row__qty" min="0" step="1" value="' + it.qty + '"' +
            ' oninput="onEditItemQtyChange(' + it.productId + ', this.value)"' + dis + '>' +
          '<button type="button" class="sale-edit-item-row__remove" aria-label="Xoá ' + escAttr(name) + '"' +
            ' onclick="removeEditItem(' + it.productId + ')"' + dis + '>' +
            '<svg class="ico" aria-hidden="true"><use href="#i-trash"></use></svg>' +
          '</button>' +
        '</div>';
      }).join('');
    }
  }

  updateEditModalTotal();

  updateEditModalSaveState();

  // Nút "Thêm sản phẩm" cũng khoá khi đơn gắn thưởng → user thấy rõ
  // không thể sửa, tránh bấm rồi không có phản hồi.
  var addBtn = document.getElementById('saleEditAddProduct');
  if (addBtn) {
    addBtn.disabled = !!st.locked;
  }

  // Ô tìm khách hàng cũng khoá theo trạng thái.
  var custSearch = document.getElementById('saleEditCustomerSearch');
  if (custSearch) {
    custSearch.disabled = !!st.locked;
  }
}

/** Cập nhật ô tổng tiền trong modal. */
function updateEditModalTotal() {
  var st = _editModalState;
  if (!st) return;
  var total = 0;
  st.items.forEach(function (it) { total += it.qty * it.price; });
  var totalEl = document.getElementById('saleEditTotal');
  if (totalEl) totalEl.textContent = formatVND(total);
}

/**
 * Đánh dấu dòng sản phẩm có SL = 0 là "sắp xoá" (mờ đi, gạch chân).
 * Dòng vẫn còn trong danh sách → người dùng không mất sản phẩm khi gõ nhầm 0.
 */
function markEditItemRow(productId) {  var st = _editModalState;
  if (!st) return;
  var row = null;
  st.items.forEach(function (it) {
    if (it.productId === Number(productId)) row = it;
  });
  var el = document.querySelector('.sale-edit-item-row[data-pid="' + Number(productId) + '"]');
  if (!el) return;
  var isZero = !row || row.qty === 0;
  el.classList.toggle('sale-edit-item-row--zero', isZero);
  var hint = el.querySelector('.sale-edit-item-row__zero-hint');
  if (hint) hint.style.display = isZero ? '' : 'none';
}

function closeEditSaleModal() {
  var modal = document.getElementById('saleEditModal');
  if (modal) modal.classList.add('hidden');
  document.body.classList.remove('modal-open');
  var picker = document.getElementById('saleEditProductPicker');
  if (picker) picker.classList.add('hidden');
  _editModalState = null;
}

/**
 * Bật/tắt nút "Lưu" theo số dòng hợp lệ (SL > 0).
 * Dòng SL=0 chỉ là "sắp xoá" → không tính vào điều kiện có thể lưu.
 */
function updateEditModalSaveState() {
  var st = _editModalState;
  if (!st) return;
  var saveBtn = document.getElementById('saleEditSaveBtn');
  if (!saveBtn) return;
  var validCount = st.items.filter(function (it) { return it.qty > 0; }).length;
  saveBtn.disabled = !!st.locked || validCount === 0;
}

function removeEditItem(productId) {
  if (!_editModalState || _editModalState.locked) return;
  _editModalState.items = _editModalState.items.filter(function (it) {
    return it.productId !== Number(productId);
  });
  renderEditModal();
}

function onEditItemQtyChange(productId, value) {
  if (!_editModalState || _editModalState.locked) return;
  var qty = parseInt(value, 10);
  if (!Number.isFinite(qty) || qty < 0) qty = 0;
  var found = null;
  _editModalState.items.forEach(function (it) {
    if (it.productId === Number(productId)) found = it;
  });
  if (!found) return;
  // ⚠️ SL = 0 KHÔNG xoá dòng sản phẩm — dòng được đánh dấu "sắp xoá" để
  //    người dùng không mất sản phẩm khi gõ nhầm (khi Lưu mới thực sự bỏ).
  found.qty = qty;
  updateEditModalTotal();
  updateEditModalSaveState();
  markEditItemRow(Number(productId));
}

function onEditItemPriceChange(productId, value) {
  if (!_editModalState || _editModalState.locked) return;
  var price = parseInt(value, 10) || 0;
  _editModalState.items.forEach(function (it) {
    if (it.productId === Number(productId)) it.price = price;
  });
  updateEditModalTotal();
}

function onEditCustomerPicked(customerId) {
  if (!_editModalState || _editModalState.locked) return;
  var c = getCustomer(customerId);
  _editModalState.customerId = c ? Number(c.id) : null;
  _editModalState.customerName = c ? (c.name || '') : '';
  var hidden = document.getElementById('saleEditCustomerId');
  if (hidden) hidden.value = _editModalState.customerId || '';
  // ⚠️ Đổi khách → giá các dòng đã có phải theo giá của KHÁCH MỚI.
  //    Chỉ dòng chưa bị sửa tay (price === giá mặc định cũ) mới được cập nhật.
  applyEditCustomerPrices();
  renderEditModal();
  showEditCustomerDropdown(false);
}

/**
 * Cập nhật giá các dòng trong modal theo giá khách hiện tại.
 * Dòng nào người dùng đã gõ tay giá riêng thì GIỮ NGUYÊN.
 */
function applyEditCustomerPrices() {
  var st = _editModalState;
  if (!st) return;
  st.items.forEach(function (it) {
    var p = getProduct(it.productId);
    if (!p) return;
    var custPrice = Number(getCustomerPrice(st.customerId, p) || 0);
    var basePrice = Number(p.sell_price || 0);
    // Chỉ ghi đè khi giá hiện tại còn là giá mặc định (chưa ai sửa tay).
    if (it.price === basePrice || it.price === 0) {
      it.price = custPrice;
    }
  });
}

/** Lọc khách hàng trong ô tìm của modal. */
function filterEditCustomerOptions(query) {
  var st = _editModalState;
  if (!st) return;
  var dropdown = document.getElementById('saleEditCustomerDropdown');
  if (!dropdown) return;

  var list = customers || [];
  var q = String(query || '').toLowerCase().trim();
  if (q) {
    list = list.filter(function (c) {
      return (c.name && c.name.toLowerCase().indexOf(q) !== -1) ||
             (c.phone && String(c.phone).indexOf(q) !== -1);
    });
  }
  list = list.slice(0, 20);

  if (list.length === 0) {
    dropdown.innerHTML = '<div class="customer-dd-item" style="color:var(--text-muted);cursor:default;">Không tìm thấy khách</div>';
  } else {
    dropdown.innerHTML = list.map(function (c) {
      return '<div class="customer-dd-item" onclick="onEditCustomerPicked(' + c.id + ')">' +
        '<span>' + escHtml(c.name || 'Khách') + '</span>' +
        (c.phone ? '<span style="font-size:12px;color:var(--text-muted);margin-left:8px;">' + escHtml(c.phone) + '</span>' : '') +
      '</div>';
    }).join('');
  }
  dropdown.classList.remove('hidden');
}

function showEditCustomerDropdown(show) {
  var dropdown = document.getElementById('saleEditCustomerDropdown');
  if (!dropdown) return;
  if (show) {
    var search = document.getElementById('saleEditCustomerSearch');
    filterEditCustomerOptions(search ? search.value : '');
  } else {
    dropdown.classList.add('hidden');
  }
}

/** Mở/đóng danh sách chọn sản phẩm (thuộc modal, không đụng trang bán hàng). */
function openEditProductPicker() {
  if (!_editModalState || _editModalState.locked) return;
  var picker = document.getElementById('saleEditProductPicker');
  if (!picker) return;
  var open = picker.classList.contains('hidden');
  picker.classList.toggle('hidden', !open);
  if (open) {
    var search = document.getElementById('saleEditProductSearch');
    if (search) search.value = '';
    filterEditProductOptions('');
  }
}

/** Lọc sản phẩm trong bộ chọn của modal. */
function filterEditProductOptions(query) {
  var st = _editModalState;
  if (!st) return;
  var listEl = document.getElementById('saleEditProductList');
  if (!listEl) return;

  var q = String(query || '').toLowerCase().trim();
  var list = (products || []).filter(function (p) {
    if (!q) return true;
    return (p.name && p.name.toLowerCase().indexOf(q) !== -1) ||
           (p.slug && String(p.slug).toLowerCase().indexOf(q) !== -1);
  }).slice(0, 30);

  if (list.length === 0) {
    listEl.innerHTML = '<div class="sale-edit-empty">Không tìm thấy sản phẩm</div>';
    return;
  }

  listEl.innerHTML = list.map(function (p) {
    var inSale = st.items.some(function (it) { return it.productId === Number(p.id); });
    // Hiển thị giá ÁP DỤNG cho khách hiện tại của đơn (không phải giá bán lẻ).
    var custPrice = getCustomerPrice(st.customerId, p);
    return '<div class="customer-dd-item" onclick="addEditProduct(' + p.id + ')">' +
      '<span>' + escHtml(p.name || 'SP') + '</span>' +
      '<span style="font-size:12px;color:var(--text-muted);margin-left:8px;">' + formatVND(custPrice) + '</span>' +
      (inSale ? '<span style="font-size:11px;color:var(--success);margin-left:6px;">Đã có</span>' : '') +
    '</div>';
  }).join('');
}

/** Thêm sản phẩm vào đơn đang sửa (trong modal). */
function addEditProduct(productId) {
  var st = _editModalState;
  if (!st || st.locked) return;
  var pid = Number(productId);
  if (!pid) return;

  var existing = null;
  st.items.forEach(function (it) { if (it.productId === pid) existing = it; });

  if (existing) {
    existing.qty += 1;
    // Dòng đã tồn tại nhưng đang "sắp xoá" (SL=0) → thêm lại sẽ hồi sinh.
    if (existing.qty === 0) existing.qty = 1;
  } else {
    var p = getProduct(pid);
    st.items.push({
      productId: pid,
      qty: 1,
      // ⚠️ Giá áp dụng cho KHÁCH của đơn (priceMap), không phải sell_price.
      price: Number(getCustomerPrice(st.customerId, p) || 0)
    });
  }
  renderEditModal();
}

/** Submit: PUT /api/sales/:id */
async function saveEditSaleModal() {
  var st = _editModalState;
  if (!st || st.locked) return;

  var validItems = st.items.filter(function (it) { return it.qty > 0; });
  if (validItems.length === 0) {
    showToast('Đơn phải có ít nhất 1 sản phẩm', 'error');
    return;
  }

  var saveBtn = document.getElementById('saleEditSaveBtn');
  if (saveBtn) { saveBtn.disabled = true; }

  var payload = {
    customerId: st.customerId || null,
    items: validItems.map(function (it) {
      return { productId: it.productId, quantity: it.qty, price: it.price };
    })
  };

  try {
    var res = await fetch('/api/sales/' + st.saleId, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    var data = await safeJsonKeepError(res);

    if (!data || data._offline) {
      showToast('Mất mạng — chưa lưu được đơn', 'error');
      return;
    }
    if (!data.success) {
      // 403 date-lock / 400 MONTHLY_BONUS_PROTECTED → hiện đúng message server.
      var msg = data.error || 'Lỗi khi cập nhật đơn';
      var alertEl = document.getElementById('saleEditAlert');
      if (alertEl) {
        alertEl.className = 'sale-edit-alert sale-edit-alert--danger';
        alertEl.textContent = msg;
        alertEl.classList.remove('hidden');
      }
      showToast(msg, 'error');
      return;
    }

    var editedCustomerId = st.customerId;
    closeEditSaleModal();
    showToast('Cập nhật đơn thành công', 'success');
    // ⚠️ Số liệu khuyến mãi (sản lượng tích luỹ, thưởng dự kiến) của đơn vừa
    //    sửa đã đổi ở server → PHẢI xoá cache, nếu không mở lại hoá đơn sẽ
    //    hiển thị số CŨ (snapshot cache theo saleId không có TTL).
    invalidateVolumePromoCache();
    if (typeof refreshCustomerKegBalance === 'function') {
      refreshCustomerKegBalance(editedCustomerId);
    }
    window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'sale' } }));
    window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'inventory' } }));
  } catch (err) {
    showToast('Lỗi kết nối: ' + (err && err.message ? err.message : 'không xác định'), 'error');
  } finally {
    // Bật lại nút Lưu theo trạng thái thực (có dòng SL>0 hay không).
    updateEditModalSaveState();
  }
}

/**
 * Nút "Sửa" ở đơn gần đây → mở modal sửa đơn.
 * KHÔNG ghi đè trang bán hàng (state riêng `_editModalState`).
 */
function openEditSale(saleId) {
  return openEditSaleModal(saleId);
}

// ============================================================
// RENDER PRODUCTS
// ============================================================
function renderProducts() {
  var container = document.getElementById('productList');
  if (!container) return;

  if (products.length === 0) {
    container.innerHTML = '<div class="sale-product-card" style="text-align:center;color:var(--text-muted);padding:24px;">Chưa có sản phẩm nào</div>';
    return;
  }

  container.innerHTML = products.map(function(p) {
    // Check if this product has a saved price in saleState (e.g. from editing a sale)
    var savedItem = saleState.items.find(function(i) { return i.productId === p.id; });
    var defaultPrice = p.sell_price || 0;
    var effectivePrice = getEffectivePrice(p);

    // Priority: saved price from saleState > customer-specific price > default sell_price
    var price = savedItem ? savedItem.price : effectivePrice;
    var isCustomPrice = price !== defaultPrice;
    var priceClass = isCustomPrice ? 'sale-product-price sale-price-edited' : 'sale-product-price';
    var isLowStock = p.stock < _LOW_STOCK_THRESHOLD;
    var stockClass = isLowStock ? 'sale-product-meta low-stock' : 'sale-product-meta';
    var qty = savedItem ? savedItem.qty : '';

    return '<div class="sale-product-card">' +
      '<div class="sale-product-top">' +
        '<div class="sale-product-name">' + escHtml(p.name) + '</div>' +
        '<input type="number" min="0" value="' + price + '"' +
          ' id="price-' + p.id + '"' +
          ' class="' + priceClass + '"' +
          ' data-default="' + defaultPrice + '"' +
          ' placeholder="' + formatVND(defaultPrice) + '"' +
          ' oninput="onPriceChange(' + p.id + ', this.value)"' +
          ' onfocus="onPriceFocus(' + p.id + ')"' +
        '>' +
      '</div>' +
      '<div class="' + stockClass + '">Ton: ' + p.stock + '</div>' +
      '<input type="number" min="0" value="' + qty + '"' +
        ' id="qty-' + p.id + '"' +
        ' class="sale-qty-input"' +
        ' placeholder="Nhập SL"' +
        ' data-id="' + p.id + '"' +
        ' oninput="onQtyChange(' + p.id + ', this.value)"' +
        ' onfocus="onQtyFocus(' + p.id + ')"' +
        ' onkeydown="onQtyKeydown(event, ' + p.id + ')"' +
      '>' +
    '</div>';
  }).join('');
}

// ============================================================
// PRICE CHANGE
// ============================================================
function onPriceChange(productId, value) {
  var price = parseInt(value) || 0;
  var product = getProduct(productId);
  if (!product) return;

  var priceInput = document.getElementById('price-' + productId);
  var defaultPrice = product.sell_price || 0;

  // Update visual feedback
  if (priceInput) {
    if (price !== defaultPrice) {
      priceInput.classList.add('sale-price-edited');
    } else {
      priceInput.classList.remove('sale-price-edited');
    }
  }

  // Update saleState
  var existing = saleState.items.find(function(i) { return i.productId === productId; });
  if (existing) {
    existing.price = price;
  }

  updateTotal();
}

function onPriceFocus(productId) {
  var input = document.getElementById('price-' + productId);
  if (input) setTimeout(function() { input.select(); }, 0);
}

// ============================================================
// QTY CHANGE
// ============================================================
function onQtyChange(productId, value) {
  var qty = parseInt(value) || 0;
  var product = getProduct(productId);
  if (!product) return;

  // Get current price from input (may have been edited)
  var priceInput = document.getElementById('price-' + productId);
  var price = 0;
  if (priceInput) {
    price = parseInt(priceInput.value) || 0;
  }
  // Fallback to effective price if no custom price set
  if (price === 0) {
    price = getEffectivePrice(product);
  }

  if (qty <= 0) {
    saleState.items = saleState.items.filter(function(i) { return i.productId !== productId; });
      } else {
    var existing = saleState.items.find(function(i) { return i.productId === productId; });
    if (existing) {
      existing.qty = qty;
      existing.price = price;
    } else {
      saleState.items.push({ productId: productId, qty: qty, price: price });
    }
  }

  updateTotal();

  // Cập nhật preview khuyến mãi quán mới
  if (typeof updatePromoPreview === 'function') updatePromoPreview();
}

function onQtyFocus(productId) {
  var input = document.getElementById('qty-' + productId);
  if (input) setTimeout(function() { input.select(); }, 0);
}

function onQtyKeydown(event, productId) {
  if (event.key === 'Enter') {
    event.preventDefault();
    var inputs = document.querySelectorAll('.sale-qty-input');
    var currentIdx = -1;
    inputs.forEach(function(inp, idx) {
      if (inp.dataset.id == productId) currentIdx = idx;
    });
    if (currentIdx >= 0 && currentIdx < inputs.length - 1) {
      var next = inputs[currentIdx + 1];
      if (next) next.focus();
    }
  }
}

// ============================================================
// CUSTOMER SELECTION
// ============================================================
function filterCustomerOptions(query) {
  var dropdown = document.getElementById('customerDropdown');
  if (!dropdown) return;

  if (!query || query.length < 1) {
    // Show all customers when empty
    renderCustomerDropdown(customers.slice(0, 20));
    return;
  }

  var q = query.toLowerCase().trim();
  var filtered = customers.filter(function(c) {
    return (c.name && c.name.toLowerCase().indexOf(q) !== -1) ||
           (c.phone && c.phone.indexOf(q) !== -1);
  });

  renderCustomerDropdown(filtered.slice(0, 20));
}

function isNewShopCustomer(customer) {
  return getNewShopCreatedDay(customer) !== null;
}

/**
 * Khách có đang ở THÁNG MỞ QUÁN không?
 *
 * QUY TẮC 2026-11-22: "Quán mới" = tháng có created_at (không phụ thuộc ngày nào).
 * Trả về ngày tạo để hiển thị badge, hoặc null nếu không phải tháng mở quán.
 */
function getNewShopCreatedDay(customer) {
  if (!customer || !customer.created_at) return null;
  var created = new Date(customer.created_at);
  var now = new Date();
  var isSameMonth = created.getMonth() === now.getMonth() && created.getFullYear() === now.getFullYear();
  return isSameMonth ? created.getDate() : null;
}

function renderCustomerDropdown(list) {
  var dropdown = document.getElementById('customerDropdown');
  if (!dropdown) return;

  if (list.length === 0) {
    dropdown.innerHTML = '<div class="customer-dd-item" style="color:var(--text-muted);cursor:default;">Không tìm thấy</div>';
  } else {
    dropdown.innerHTML = list.map(function(c) {
      var createdDay = getNewShopCreatedDay(c);
      var badge = createdDay
        ? '<span style="background:var(--color-warning-bg);color:var(--color-warning-text);font-size:11px;font-weight:700;padding:1px 6px;border-radius:10px;margin-left:6px;white-space:nowrap;"><svg class="ico" aria-hidden="true"><use href="#i-fire"></use></svg> Quán mới tháng này</span>'
        : '';
      return '<div class="customer-dd-item" onclick="selectCustomer(\'' + c.id + '\', \'' + escAttr(c.name || '') + '\')">' +
        '<span style="font-weight:600;">' + escHtml(c.name || 'Khách') + '</span>' +
        badge +
        '<span style="font-size:12px;color:var(--text-muted);margin-left:8px;">' + escHtml(c.phone || '') + '</span>' +
      '</div>';
    }).join('');
  }
  dropdown.classList.remove('hidden');
}

function showCustomerDropdown(show) {
  var dropdown = document.getElementById('customerDropdown');
  if (!dropdown) return;
  if (show) {
    filterCustomerOptions('');
  } else {
    setTimeout(function() { dropdown.classList.add('hidden'); }, 200);
  }
}

function selectCustomer(customerId, customerName) {
  var customerSelect = document.getElementById('customerSelect');
  var customerSearch = document.getElementById('customerSearch');
  var dropdown = document.getElementById('customerDropdown');
  var badge = document.getElementById('selectedCustomerBadge');

  if (customerSelect) customerSelect.value = customerId;
  if (customerSearch) customerSearch.value = customerName;
  if (dropdown) dropdown.classList.add('hidden');

  saleState.customerId = customerId ? Number(customerId) : null;

  // Đổi khách → bỏ ghi đè tài xế (đơn sẽ tự động về tài xế của khu vực khách mới).
  saleState.driverUsername = null;

  // Reset promo state immediately (trước async API response)
  saleState.newShopEligible = false;
  saleState.newShopCreatedDay = null;
  saleState.newShopSummary = null;
  saleState.promotionEnabled = true;
  hideNewShopBadge();
  hidePromoPreview();
  hidePromoDisabledBadge();

  if (badge) {
    badge.classList.remove('hidden');
    badge.className = 'sale-customer-badge';
    badge.innerHTML = '<span><svg class="ico" aria-hidden="true"><use href="#i-user"></use></svg></span> ' + escHtml(customerName || 'Khách hàng');
  }

  // Update prices in state
  saleState.items.forEach(function(item) {
    var product = getProduct(item.productId);
    if (product) item.price = getEffectivePrice(product);
  });

  renderProducts();
  updateTotal();

  // ── Check new shop eligibility ────────────────────────────
  if (saleState.customerId) {
    checkNewShopPromo(saleState.customerId);
    checkMonthlyReward(saleState.customerId);
  }

  // Fire onCustomerSelected hook
  if (typeof onCustomerSelected === 'function') onCustomerSelected();
}

// ── NEW SHOP PROMOTION ──────────────────────────────────────
function checkNewShopPromo(customerId) {
  fetch('/api/promotions/new-shop/check/' + customerId, { cache: 'no-store' })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data || !data.success) return;
      // Guard: bỏ qua nếu customer đã đổi sang quán khác
      if (String(saleState.customerId) !== String(customerId)) return;

      var info = data.data;
      saleState.newShopEligible = info.eligible;
      saleState.newShopCreatedDay = info.createdDay || null;

      if (info.eligible) {
        showNewShopBadge(info.createdDay);
        updatePromoPreview();
      } else {
        hideNewShopBadge();
        hidePromoPreview();

        // Kiểm tra trạng thái CTKM của khách
        var promoEnabled = info.promotionEnabled == 1;
        saleState.promotionEnabled = promoEnabled;
        if (promoEnabled) {
          hidePromoDisabledBadge();
        } else {
          showPromoDisabledBadge();
        }
      }
    })
    .catch(function() {});
}

// Kiểm tra thưởng tháng - chỉ hiển thị nếu KHÔNG đang trong thời gian quán mới
function checkMonthlyReward(customerId) {
  fetch('/api/promotions/customer/' + customerId + '/overview', { cache: 'no-store' })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data || !data.success) return;
      if (String(saleState.customerId) !== String(customerId)) return;

      var overview = data.data;
      // Lưu trạng thái vào saleState
      saleState.isInNewShopPeriod = overview.isInNewShopPeriod;
      saleState.canReceiveReward = overview.canReceiveReward;

      // Hiển thị badge thưởng tháng nếu có thể nhận
      if (overview.monthlyReward && overview.monthlyReward.hasRemaining && overview.canReceiveReward) {
        showMonthlyRewardBadge(overview.monthlyReward);
      } else {
        hideMonthlyRewardBadge();
      }

      // Nếu đang trong thời gian quán mới, hiển thị thông báo
      if (overview.isInNewShopPeriod) {
        // Ưu tiên tỉ lệ từ server (overview.newShopSettings) — luôn đúng với
        // cài đặt hiện tại, không phụ thuộc lúc loadPromoSettings hoàn tất.
        var ns = overview.newShopSettings || {};
        if (ns.goldBuy && ns.goldFree) {
          saleState.promoSettings = saleState.promoSettings || {};
          saleState.promoSettings.newShopGoldBuy = ns.goldBuy;
          saleState.promoSettings.newShopGoldFree = ns.goldFree;
        }
        showNewShopActiveNotice(overview.newShop);
      } else {
        hideNewShopActiveNotice();
      }
    })
    .catch(function() {});
}

function showMonthlyRewardBadge(reward) {
  var el = document.getElementById('monthlyRewardBadge');
  if (el) {
    el.classList.remove('hidden');
    // Bia Inox V2: hiển thị chi tiết theo từng loại bia nếu có (yellowReward/blackReward)
    var remainingText;
    if (reward.yellowReward != null || reward.blackReward != null) {
      var parts = [];
      if (reward.yellowReward && reward.yellowReward > 0) parts.push('<b>' + reward.yellowReward + 'L vàng</b>');
      if (reward.blackReward && reward.blackReward > 0) parts.push('<b>' + reward.blackReward + 'L đen</b>');
      remainingText = parts.length > 0 ? parts.join(' + ') : ('<b>' + (reward.remainingReward || 0) + 'L</b>');
    } else {
      remainingText = '<b>' + (reward.remainingReward || 0) + 'L</b>';
    }
    el.innerHTML = '<span style="font-size:14px;">&#127942;</span> Thưởng tháng: ' + remainingText + ' còn có thể nhận<br><span style="font-size:11px;color:var(--text-secondary);">(thưởng sẽ được gắn vào đơn đầu tiên)</span>';
  }
}

function hideMonthlyRewardBadge() {
  var el = document.getElementById('monthlyRewardBadge');
  if (el) {
    el.classList.add('hidden');
    el.innerHTML = '';
  }
}

function showNewShopActiveNotice(newShop) {
  var el = document.getElementById('newShopActiveNotice');
  if (el && newShop) {
    el.classList.remove('hidden');
    var buy = saleState.promoSettings?.newShopGoldBuy || 10;
    var free = saleState.promoSettings?.newShopGoldFree || 1;
    el.innerHTML = '<span style="font-size:12px;">&#128293;</span> Khách đang ở <b>tháng mở quán</b> — áp dụng KM "' + buy + 'L tặng ' + free + 'L bia vàng" theo tổng sản lượng tháng này<br>' +
      '<span style="font-size:11px;color:var(--text-secondary);">(thưởng sẽ được gắn vào đơn đầu tiên của tháng sau)</span>';
  }
}

function hideNewShopActiveNotice() {
  var el = document.getElementById('newShopActiveNotice');
  if (el) {
    el.classList.add('hidden');
    el.innerHTML = '';
  }
}

function showPromoDisabledBadge() {
  var el = document.getElementById('promoDisabledBadge');
  if (el) {
    el.classList.remove('hidden');
  }
  // Xóa toàn bộ promotion khỏi giao diện
  hideNewShopBadge();
  hidePromoPreview();
  // Recalculate
  updateTotal();
}

function hidePromoDisabledBadge() {
  var el = document.getElementById('promoDisabledBadge');
  if (el) {
    el.classList.add('hidden');
  }
}

function showNewShopBadge(createdDay) {
  var badge = document.getElementById('newShopBadge');
  if (badge) {
    badge.classList.remove('hidden');
    // QUY TẮC 2026-11-23: đọc tỉ lệ THỰC TẾ từ server (promoSettings).
    // Text hardcode "Mua 10L vàng tặng 1L | Mua 20L đen tặng 1L" là quy tắc CŨ
    // (đã bỏ từ 2026-11-22): quán mới CHỈ tặng BIA VÀNG, tỉ lệ áp dụng cho
    // TỔNG sản lượng (vàng + đen cộng lại).
    var buy = saleState.promoSettings?.newShopGoldBuy || 10;
    var free = saleState.promoSettings?.newShopGoldFree || 1;
    badge.innerHTML =
      '<span style="font-size:14px;"><svg class="ico" aria-hidden="true"><use href="#i-fire"></use></svg></span> <b>Quán mới — tháng mở quán</b><br>' +
      '<span style="font-size:11px;color:var(--color-warning-text);">Mua ' + buy + 'L (vàng + đen) tặng ' + free + 'L bia vàng</span><br>' +
      '<span style="font-size:11px;color:var(--color-warning-text);"><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Thưởng trả vào đơn đầu tiên của tháng sau</span>';
  }
}

function hideNewShopBadge() {
  var badge = document.getElementById('newShopBadge');
  if (badge) {
    badge.classList.add('hidden');
    badge.innerHTML = '';
  }
  hidePromoPreview();
}

function hidePromoPreview() {
  var el = document.getElementById('promoPreview');
  if (el) { el.classList.add('hidden'); el.innerHTML = ''; }
}

function updatePromoPreview() {
  if (!saleState.newShopEligible) { hidePromoPreview(); return; }

  // Calculate current quantities (CHỈ tính bia bình keg, KHÔNG tính pet/box)
  var qtyGold = 0;
  var qtyBlack = 0;
  for (var i = 0; i < saleState.items.length; i++) {
    var item = saleState.items[i];
    if (!item.qty || item.qty <= 0) continue;
    var product = getProduct(item.productId);
    if (!product) continue;
    if (product.type !== 'keg') continue; // bỏ qua pet/box
    var beerType = classifyBeerType(product.name);
    if (beerType === 'black') qtyBlack += item.qty;
    else qtyGold += item.qty;
  }

  if (qtyGold <= 0 && qtyBlack <= 0) { hidePromoPreview(); return; }

  // Lấy settings từ server, fallback về mặc định 10/1
  // QUY TẮC 2026-11-22: quán mới CHỈ tặng bia vàng, tỉ lệ áp dụng cho TỔNG vàng+đen.
  var goldBuy = saleState.promoSettings?.newShopGoldBuy || 10;
  var goldFree = saleState.promoSettings?.newShopGoldFree || 1;

  // QUY TẮC 2026-11-22: preview phải theo TỔNG sản lượng THÁNG MỞ QUÁN.
  // → Gọi API để lấy tổng tháng (chính xác), fallback tính local nếu lỗi.
  var custId = saleState.customerId;
  if (custId) {
    fetch('/api/promotions/new-shop/monthly-summary/' + custId, { cache: 'no-store' })
      .then(function(res) { return safeJson(res); })
      .then(function(data) {
        if (!data || !data.success) return;
        // Guard: khách đã đổi → bỏ qua
        if (String(saleState.customerId) !== String(custId)) return;
        var d = data.data;
        saleState.newShopSummary = d || null;
        if (!d || !d.eligible) { hidePromoPreview(); return; }
        renderPromoPreview(d.yellowReward || 0, 0,
          (d.yellowVolume || 0) + (d.blackVolume || 0));
      })
      .catch(function() {
        // Fallback: tính local theo đơn hiện tại
        renderPromoPreview(
          Math.floor((qtyGold + qtyBlack) / goldBuy) * goldFree,
          0,
          qtyGold + qtyBlack
        );
      });
    return;
  }

  // Fallback khi chưa chọn khách
  renderPromoPreview(
    Math.floor((qtyGold + qtyBlack) / goldBuy) * goldFree,
    0,
    qtyGold + qtyBlack
  );
}

/** Vẽ preview KM quán mới (dùng chung cho cả nhánh API và fallback local) */
function renderPromoPreview(freeGold, freeBlack, totalVolume) {
  var totalFree = freeGold + freeBlack;
  if (totalFree <= 0) { hidePromoPreview(); return; }

  var lines = [];
  if (freeGold > 0) lines.push('Tặng <b>' + freeGold + 'L</b> bia vàng');
  if (freeBlack > 0) lines.push('Tặng <b>' + freeBlack + 'L</b> bia đen');

  var el = document.getElementById('promoPreview');
  if (el) {
    el.classList.remove('hidden');
    el.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-gift"></use></svg> KM quán mới (tổng tháng ' + totalVolume + 'L): ' + lines.join(' | ') +
      '<br><span style="font-size:11px;color:var(--text-secondary);"><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Trả vào đơn đầu tiên của tháng sau</span>';
  }
}

function classifyBeerType(productName) {
  if (!productName) return 'gold';
  var name = productName.toLowerCase();
  var blackKeywords = ['guinness', 'kilkenny', 'murphy', 'black', 'đen', 'smithwick'];
  for (var i = 0; i < blackKeywords.length; i++) {
    if (name.indexOf(blackKeywords[i]) !== -1) return 'black';
  }
  return 'gold';
}

function onCustomerSelected() {
  // Hook for future use
}

function buildPromoDetailHtml() {
  if (!saleState.newShopEligible) return '';

  var qtyGold = 0;
  var qtyBlack = 0;
  for (var i = 0; i < saleState.items.length; i++) {
    var item = saleState.items[i];
    if (!item.qty || item.qty <= 0) continue;
    var product = getProduct(item.productId);
    if (!product) continue;
    if (product.type !== 'keg') continue; // bỏ qua pet/box
    var beerType = classifyBeerType(product.name);
    if (beerType === 'black') qtyBlack += item.qty;
    else qtyGold += item.qty;
  }

  var freeGold = 0;
  var freeBlack = 0;

  // Lấy settings từ server, fallback về mặc định 10/1
  // QUY TẮC 2026-11-22: quán mới CHỈ tặng bia vàng, tỉ lệ áp dụng cho TỔNG vàng+đen.
  var goldBuy = saleState.promoSettings?.newShopGoldBuy || 10;
  var goldFree = saleState.promoSettings?.newShopGoldFree || 1;

  // QUY TẮC 2026-11-22: ưu tiên số liệu TỔNG THÁNG từ API (đã cache ở saleState.newShopSummary)
  var sum = saleState.newShopSummary;
  if (sum && sum.eligible) {
    freeGold = sum.yellowReward || 0;
    freeBlack = 0;
  } else {
    freeGold = Math.floor((qtyGold + qtyBlack) / goldBuy) * goldFree;
    freeBlack = 0;
  }
  if (freeGold <= 0 && freeBlack <= 0) return '';

  var lines = [];
  if (freeGold > 0) lines.push('<div style="color:var(--color-warning-text);font-size:13px;"><svg class="ico" aria-hidden="true"><use href="#i-gift"></use></svg> Bia vàng — Tặng khuyến mãi: <b>+' + freeGold + 'L</b></div>');
  if (freeBlack > 0) lines.push('<div style="color:var(--color-warning-text);font-size:13px;"><svg class="ico" aria-hidden="true"><use href="#i-gift"></use></svg> Bia đen — Tặng khuyến mãi: <b>+' + freeBlack + 'L</b></div>');

  var totalVolume = (sum && sum.eligible)
    ? ((sum.yellowVolume || 0) + (sum.blackVolume || 0))
    : (qtyGold + qtyBlack);

  return '<div style="margin:8px 0;padding:8px;background:var(--color-warning-bg);border:1px solid var(--color-warning-border);border-radius:8px;">' +
    '<div style="font-size:11px;color:var(--color-warning-text);font-weight:700;margin-bottom:4px;"><svg class="ico" aria-hidden="true"><use href="#i-gift"></use></svg> KHUYẾN MÃI QUÁN MỚI (tổng tháng ' + totalVolume + 'L)</div>' +
    lines.join('') +
    '<div style="font-size:11px;color:var(--color-warning-text);margin-top:4px;">Mua ' + goldBuy + 'L (vàng + đen) tặng ' + goldFree + 'L bia vàng</div>' +
    '<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;"><svg class="ico" aria-hidden="true"><use href="#i-hourglass"></use></svg> Thưởng được gắn vào đơn đầu tiên của tháng sau (lít tặng KHÔNG tính doanh thu)</div>' +
  '</div>';
}

// ============================================================
// TOTAL
// ============================================================
function updateTotal() {
  var total = 0;
  saleState.items.forEach(function(item) {
    if (item.qty > 0 && item.price > 0) {
      total += item.qty * item.price;
    }
  });

  var totalEl = document.getElementById('totalAmount');
  if (totalEl) totalEl.textContent = formatVND(total);

  var sellBtn = document.getElementById('sellBtn');
  if (sellBtn) {
    var hasItems = saleState.items.some(function(i) { return i.qty > 0; });
    sellBtn.disabled = !hasItems;
  }
  refreshImmediateGiftNote();
}

function giftUnitLabel(type) {
  if (type === 'box') return 'thùng';
  if (type === 'pet') return 'chai';
  return 'vỏ';
}

var _giftQuoteToken = 0;
function refreshImmediateGiftNote() {
  var token = ++_giftQuoteToken;
  var note = document.getElementById('immediateGiftNote');
  var totalEl = document.getElementById('totalAmount');
  if (!note && totalEl && totalEl.parentNode) {
    note = document.createElement('div');
    note.id = 'immediateGiftNote';
    note.style.marginTop = '6px';
    totalEl.parentNode.appendChild(note);
  }
  if (!note) return;
  var items = saleState.items.filter(function(item) { return item.qty > 0; }).map(function(item) {
    var product = getProduct(item.productId);
    return {
      productId: item.productId,
      quantity: item.qty,
      price: item.price,
      type: product ? product.type : 'keg',
      productName: product ? product.name : ''
    };
  });
  if (!items.length) {
    note.textContent = '';
    return;
  }
  fetch('/api/promotions/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customerId: saleState.customerId || null, items: items })
  }).then(function(res) { return res.json(); }).then(function(data) {
    if (token !== _giftQuoteToken || !data) return;
    var gifts = (data.immediateGifts || []).concat(data.deferredProductGifts || []);
    note.textContent = gifts.map(function(gift) {
      var product = getProduct(gift.productId);
      var name = product ? product.name : '';
      return 'Tặng ' + gift.quantity + ' ' + giftUnitLabel(product ? product.type : 'box') + (name ? ' ' + name : '');
    }).join(' · ');
  }).catch(function() {});
}

// ============================================================
// CHECKOUT MODAL
// ============================================================

/**
 * Tải danh sách tài xế (cache 1 lần).
 * API: GET /api/admin/drivers?role=DRIVER
 * @returns {Promise<Array<{username:string, full_name:string}>>}
 */
async function loadDriversForAssign() {
  if (saleState.driversCache) return saleState.driversCache;
  try {
    var res = await fetch('/api/admin/drivers?role=DRIVER', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var data = await res.json();
    var list = (data && data.drivers) || [];
    // Chỉ nhận tài xế đang hoạt động
    saleState.driversCache = list.filter(function (d) {
      return d.active !== 0 && d.active !== false;
    });
  } catch (e) {
    console.error('[SALES] loadDriversForAssign error:', e);
    saleState.driversCache = [];
  }
  return saleState.driversCache;
}

/**
 * HTML phần gán tài xế cho đơn.
 *
 * MÀC ĐỊNH: đơn được TỰ ĐỘNG điều phố về tài xế đang phụ trách khu vực
 * của khách hàng (server xử lý — xem RegionService.autoDispatchForCustomer).
 * Admin chỉ cần thao tác khi muốn GHI ĐÈ (chuyển sang tài xế khác).
 *
 *  Driver Portal dùng CHUNG file sales.js này → tài xế KHÔNG được thấy
 * ô chọn (tài xế tự gán đơn của mình qua Driver Portal).
 */
function buildDriverAssignHtml() {
  // Chỉ ADMIN mới được gán tài xế
  if (window.APP_MODE === 'driver') return '';

  var customer = saleState.customerId ? getCustomer(saleState.customerId) : null;
  var regionName = customer && customer.region_name ? customer.region_name : null;
  var autoDriver = customer ? customer.region_driver_username : null;
  var autoDriverName = null;
  if (autoDriver) {
    var d = (saleState.driversCache || []).filter(function (x) { return x.username === autoDriver; })[0];
    autoDriverName = d ? (d.full_name || d.username) : autoDriver;
  }

  // Tài xế đang chọn (ghi đè thủ công) — nếu có
  var chosen = saleState.driverUsername;
  var overrideDriver = null;
  if (chosen && chosen !== autoDriver) {
    var cd = (saleState.driversCache || []).filter(function (x) { return x.username === chosen; })[0];
    overrideDriver = { username: chosen, name: cd ? (cd.full_name || cd.username) : chosen };
  }

  var drivers = saleState.driversCache || [];
  var options = '<option value="">-- Tự động theo khu vực --</option>';
  drivers.forEach(function (d) {
    var label = d.full_name ? (d.full_name + ' (' + d.username + ')') : d.username;
    var selected = chosen === d.username ? ' selected' : '';
    options += '<option value="' + escHtml(d.username) + '"' + selected + '>' +
      escHtml(label) + '</option>';
  });

  // Banner tình trạng điều phố
  var banner;
  if (overrideDriver) {
    banner = '<div class="pos-modal-driver__banner pos-modal-driver__banner--override">' +
      '<svg class="ico" aria-hidden="true"><use href="#i-hand"></use></svg> Đang ghi đè: giao cho <strong>' + escHtml(overrideDriver.name) + '</strong>' +
      '</div>';
  } else if (autoDriver) {
    banner = '<div class="pos-modal-driver__banner pos-modal-driver__banner--auto">' +
      '<svg class="ico" aria-hidden="true"><use href="#i-map"></use></svg> Tự động điều phố về <strong>' + escHtml(autoDriverName) + '</strong>' +
      (regionName ? ' <span class="pos-modal-driver__region">(' + escHtml(regionName) + ')</span>' : '') +
      '</div>';
  } else if (regionName) {
    banner = '<div class="pos-modal-driver__banner pos-modal-driver__banner--warn">' +
      '<svg class="ico" aria-hidden="true"><use href="#i-alert"></use></svg> Khu vực <strong>' + escHtml(regionName) + '</strong> chưa có tài xế — đơn sẽ chờ điều phố' +
      '</div>';
  } else {
    banner = '<div class="pos-modal-driver__banner pos-modal-driver__banner--warn">' +
      ' Khách hàng chưa có khu vực — đơn sẽ chờ điều phố' +
      '</div>';
  }

  return '<div class="pos-modal-driver">' +
    '<label class="pos-modal-driver__label" for="sale-driver-assign"><svg class="ico" aria-hidden="true"><use href="#i-truck"></use></svg> Tài xế giao đơn</label>' +
    banner +
    '<select id="sale-driver-assign" class="pos-modal-driver__select" ' +
      'onchange="window.setSaleDriver(this.value)">' + options + '</select>' +
    '<div class="pos-modal-driver__hint">' +
      'Đơn tự động về tài xế phụ trác khu vực của khách. Chọn tên khác để ghi đè — ' +
      'tài xế nhận thông báo đơn giao mới ngay trên điện thoại.' +
    '</div>' +
  '</div>';
}

/**
 * Ghi lại tài xế được chọn (ghi đè tự động điều phố).
 * Chọn rỗng → quay về chế độ tự động theo khu vực của khách.
 */
window.setSaleDriver = function (username) {
  saleState.driverUsername = username || null;
  refreshDriverAssignBanner();
};

/**
 * ════════════════════════════════════════════════════════════════════════
 * ĐẶT HÀNG TRƯỚC (PRE-ORDER)
 * ════════════════════════════════════════════════════════════════════════
 * Admin có thể chọn "Ngày giao" thay vì giao ngay. Đơn đặt trước:
 *  - CHƯA ghi nhận doanh thu, CHƯA hiện cho tài xế.
 *  - Được hệ thống đẩy vào giao hàng lúc 07:00 sáng của ngày giao.
 *
 *  Driver Portal dùng CHUNG file sales.js này → tài xế KHÔNG được đặt trước.
 */

/** Ngày hôm nay theo giờ Việt Nam (YYYY-MM-DD). */
function todayVnStr() {
  var now = new Date();
  var vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return vn.getUTCFullYear() + '-' +
    String(vn.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(vn.getUTCDate()).padStart(2, '0');
}

/** Ngày mai (YYYY-MM-DD) theo giờ Việt Nam. */
function tomorrowVnStr() {
  var now = new Date();
  var vn = new Date(now.getTime() + 7 * 60 * 60 * 1000 + 24 * 60 * 60 * 1000);
  return vn.getUTCFullYear() + '-' +
    String(vn.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(vn.getUTCDate()).padStart(2, '0');
}

/** Định dạng ngày kiểu Việt Nam: 25/11/2026 */
function formatVnDate(iso) {
  if (!iso) return '';
  var p = String(iso).split('-');
  if (p.length !== 3) return iso;
  return p[2] + '/' + p[1] + '/' + p[0];
}

/**
 * HTML phần chọn ngày giao (đặt hàng trước).
 * Chỉ Admin mới thấy.
 */
function buildPreorderHtml() {
  if (window.APP_MODE === 'driver') return '';

  var today = todayVnStr();
  var tomorrow = tomorrowVnStr();
  var selected = saleState.preorderDate || '';

  var options = '<option value="">— Giao ngay hôm nay —</option>';
  // Cho phép đặt trước tối đa 30 ngày tới.
  for (var i = 0; i <= 30; i++) {
    var d = new Date();
    var vn = new Date(d.getTime() + 7 * 60 * 60 * 1000 + i * 24 * 60 * 60 * 1000);
    var iso = vn.getUTCFullYear() + '-' +
      String(vn.getUTCMonth() + 1).padStart(2, '0') + '-' +
      String(vn.getUTCDate()).padStart(2, '0');
    var label = formatVnDate(iso);
    if (i === 0) label += ' (hôm nay)';
    else if (i === 1) label += ' (ngày mai)';
    options += '<option value="' + iso + '"' + (selected === iso ? ' selected' : '') + '>' + label + '</option>';
  }

  return '<div class="pos-modal-preorder">' +
    '<label class="pos-modal-preorder__label" for="sale-preorder-date"><svg class="ico" aria-hidden="true"><use href="#i-calendar"></use></svg> Ngày giao hàng</label>' +
    '<select id="sale-preorder-date" class="pos-modal-preorder__select" onchange="window.setSalePreorderDate(this.value)">' +
      options +
    '</select>' +
    '<div class="pos-modal-preorder__hint" id="sale-preorder-hint">' +
      (selected
        ? '<svg class="ico" aria-hidden="true"><use href="#i-clock-alert"></use></svg> Đơn đặt trước — sẽ được đẩy vào giao hàng lúc <strong>07:00 sáng ' + escHtml(formatVnDate(selected)) + '</strong> và ghi nhận doanh thu từ thời điểm đó.'
        : 'Giao ngay trong ngày. Chọn ngày khác để <strong>đặt hàng trước</strong> (tự động đẩy vào giao hàng lúc 07:00 sáng ngày giao).') +
    '</div>' +
  '</div>';
}

/**
 * Ghi lại ngày giao đã chọn.
 * @param {string} value - YYYY-MM-DD hoặc '' (giao ngay)
 */
window.setSalePreorderDate = function (value) {
  saleState.preorderDate = value || null;

  var hint = document.getElementById('sale-preorder-hint');
  if (hint) {
    hint.innerHTML = saleState.preorderDate
      ? '<svg class="ico" aria-hidden="true"><use href="#i-clock-alert"></use></svg> Đơn đặt trước — sẽ được đẩy vào giao hàng lúc <strong>07:00 sáng ' +
        escHtml(formatVnDate(saleState.preorderDate)) + '</strong> và ghi nhận doanh thu từ thời điểm đó.'
      : 'Giao ngay trong ngày. Chọn ngày khác để <strong>đặt hàng trước</strong> (tự động đẩy vào giao hàng lúc 07:00 sáng ngày giao).';
  }

  // Đơn đặt trước chưa giao → chưa gán tài xế (hệ thống sẽ gán khi đến giờ).
  var driverWrap = document.querySelector('.pos-modal-driver');
  if (driverWrap) {
    driverWrap.style.display = saleState.preorderDate ? 'none' : '';
  }
};

/**
 * Refresh riêng phần banner + select trong modal thanh toán (không render
 * lại toàn modal → không mất trạng thái items/giá).
 */
function refreshDriverAssignBanner() {
  var wrap = document.querySelector('.pos-modal-driver');
  if (!wrap) return;

  var customer = saleState.customerId ? getCustomer(saleState.customerId) : null;
  var regionName = customer && customer.region_name ? customer.region_name : null;
  var autoDriver = customer ? customer.region_driver_username : null;
  var autoDriverName = null;
  if (autoDriver) {
    var d = (saleState.driversCache || []).filter(function (x) { return x.username === autoDriver; })[0];
    autoDriverName = d ? (d.full_name || d.username) : autoDriver;
  }

  var chosen = saleState.driverUsername;
  var overrideDriver = null;
  if (chosen && chosen !== autoDriver) {
    var cd = (saleState.driversCache || []).filter(function (x) { return x.username === chosen; })[0];
    overrideDriver = { username: chosen, name: cd ? (cd.full_name || cd.username) : chosen };
  }

  var bannerEl = wrap.querySelector('.pos-modal-driver__banner');
  if (bannerEl) {
    if (overrideDriver) {
      bannerEl.className = 'pos-modal-driver__banner pos-modal-driver__banner--override';
      bannerEl.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-hand"></use></svg> Đang ghi đè: giao cho <strong>' + escHtml(overrideDriver.name) + '</strong>';
    } else if (autoDriver) {
      bannerEl.className = 'pos-modal-driver__banner pos-modal-driver__banner--auto';
      bannerEl.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-map"></use></svg> Tự động điều phố về <strong>' + escHtml(autoDriverName) + '</strong>' +
        (regionName ? ' <span class="pos-modal-driver__region">(' + escHtml(regionName) + ')</span>' : '');
    } else if (regionName) {
      bannerEl.className = 'pos-modal-driver__banner pos-modal-driver__banner--warn';
      bannerEl.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-alert"></use></svg> Khu vực <strong>' + escHtml(regionName) + '</strong> chưa có tài xế — đơn sẽ chờ điều phố';
    } else {
      bannerEl.className = 'pos-modal-driver__banner pos-modal-driver__banner--warn';
      bannerEl.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-alert"></use></svg> Khách hàng chưa có khu vực — đơn sẽ chờ điều phố';
    }
  }

  var sel = document.getElementById('sale-driver-assign');
  if (sel) sel.value = chosen || '';
}

function openCheckoutModal() {
  var validItems = saleState.items.filter(function(i) { return i.qty > 0; });
  if (validItems.length === 0) return;

  var modal = document.getElementById('checkoutModal');
  var body = document.getElementById('checkoutModalBody');
  if (!modal || !body) return;

  var customerName = 'Khách lẻ';
  if (saleState.customerId) {
    var customer = getCustomer(saleState.customerId);
    if (customer) customerName = customer.name || 'Khách hàng';
  }

  var total = 0;
  validItems.forEach(function(item) { total += item.qty * item.price; });

  var itemsHtml = validItems.map(function(item) {
    var product = getProduct(item.productId);
    var name = product ? product.name : 'SP';
    var lineTotal = item.qty * item.price;
    return '<div class="pos-modal-item">' +
      '<div class="pos-modal-item-name">' + escHtml(name) + '</div>' +
      '<div class="pos-modal-item-qty">x' + item.qty + '</div>' +
      '<div class="pos-modal-item-total">' + formatVND(lineTotal) + '</div>' +
    '</div>';
  }).join('');

  body.innerHTML =
    '<div class="pos-modal-customer"><svg class="ico" aria-hidden="true"><use href="#i-user"></use></svg> ' + escHtml(customerName) + '</div>' +
    itemsHtml +
    buildPromoDetailHtml() +
    buildPreorderHtml() +
    buildDriverAssignHtml() +
    '<div class="pos-modal-summary">' +
      '<div class="pos-modal-summary-label">Tổng cộng</div>' +
      '<div class="pos-modal-summary-value">' + formatVND(total) + '</div>' +
    '</div>' +
    '<div class="pos-modal-actions">' +
      '<button type="button" onclick="closeCheckoutModal()" class="pos-modal-btn-cancel">Huỷ</button>' +
      '<button type="button" onclick="confirmSale()" class="pos-modal-btn-confirm"><svg class="ico" aria-hidden="true"><use href="#i-check-circle"></use></svg> Xác nhận bán</button>' +
    '</div>';

  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');

  // Đơn đặt trước → ẩn ô chọn tài xế (hệ thống sẽ gán khi đẩy vào giao hàng).
  if (saleState.preorderDate) {
    var driverWrap = document.querySelector('.pos-modal-driver');
    if (driverWrap) driverWrap.style.display = 'none';
  }

  // Nạp danh sách tài xế (bất đồng bộ) → cập nhật select + banner sau khi có data
  // (chỉ Admin — Driver Portal không có ô này)
  if (window.APP_MODE === 'driver') return;
  loadDriversForAssign().then(function () {
    if (modal.classList.contains('hidden')) return; // đã đóng modal
    var sel = document.getElementById('sale-driver-assign');
    if (!sel) return;
    var options = '<option value="">-- Tự động theo khu vực --</option>';
    saleState.driversCache.forEach(function (d) {
      var label = d.full_name ? (d.full_name + ' (' + d.username + ')') : d.username;
      var selected = saleState.driverUsername === d.username ? ' selected' : '';
      options += '<option value="' + escHtml(d.username) + '"' + selected + '>' +
        escHtml(label) + '</option>';
    });
    sel.innerHTML = options;
    // Cập nhật banner (tên tài xế đầy đủ chỉ có sau khi load cache).
    refreshDriverAssignBanner();
  });
}

function closeCheckoutModal() {
  var modal = document.getElementById('checkoutModal');
  if (modal) modal.classList.add('hidden');
  document.body.classList.remove('modal-open');
}

function confirmSale() {
  closeCheckoutModal();
  submitSale();
}

// ============================================================
// SUBMIT SALE (create or update)
// ============================================================
function submitSale() {
  var validItems = saleState.items.filter(function(i) { return i.qty > 0 && i.price > 0; });
  if (validItems.length === 0) return;

  var btn = document.getElementById('sellBtn');
  var isEditing = editingSaleId != null;
  var btnText = isEditing ? 'Đang cập nhật...' : 'Đang xử lý...';
  if (btn) { btn.disabled = true; btn.innerHTML = btnText; }

  var payload = {
    customerId: saleState.customerId || null,
    items: validItems.map(function(item) {
      return { productId: item.productId, quantity: item.qty, price: item.price };
    })
  };

  // Gán tài xế (chỉ khi TẠO MỚI — sửa đơn không đổi tài xế đã giao).
  // → Server sẽ tạo phiếu giao + đẩy thông báo cho tài xế đó.
  if (!isEditing && saleState.driverUsername) {
    payload.driverUsername = saleState.driverUsername;
  }

  // ĐẶT HÀNG TRƯỚC: chỉ khi TẠO MỚI (đơn đã tạo không thể đổi ngày giao).
  // Server sẽ lưu `preorder_status = 'SCHEDULED'` + `preorder_date` và đẩy
  // đơn vào giao hàng lúc 07:00 sáng ngày giao.
  if (!isEditing && saleState.preorderDate) {
    payload.preorderDate = saleState.preorderDate;
  }

  var url = isEditing ? '/api/sales/' + editingSaleId : '/api/sales';
  var method = isEditing ? 'PUT' : 'POST';

  fetch(url, {
    method: method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  .then(function(res) {
    return safeJsonKeepError(res);
  })
  .then(function(data) {
    // ── Handle offline / non-JSON gracefully ──────────────────────
    if (!data || data._offline) {
      showToast('Mất mạng — đơn đã lưu tạm, sẽ đồng bộ khi có mạng', 'warning');
      resetSaleState();
      if (btn) { btn.disabled = false; btn.innerHTML = isEditing ? ' Cập nhật đơn' : ' BÁN HÀNG'; }
      return;
    }
    if (data.success) {
      var promoMsg = '';
      if (data.promo && data.promo.totalFree > 0) {
        var parts = [];
        if (data.promo.freeGold > 0) parts.push('+' + data.promo.freeGold + 'L vàng');
        if (data.promo.freeBlack > 0) parts.push('+' + data.promo.freeBlack + 'L đen');
        promoMsg = ' |  Tặng ' + parts.join(' ');
      }
      showToast((isEditing ? 'Cập nhật thành công!' : 'Bán hàng thành công!') + promoMsg, 'success');

      // Đơn đặt trước → thông báo rõ thời điểm sẽ giao.
      if (data.preorder && data.preorder.date) {
        var relHour = String(data.preorder.releaseHour != null ? data.preorder.releaseHour : 7);
        var relTime = relHour.length < 2 ? '0' + relHour : relHour;
        showToast(
          ' Đơn đặt trước — sẽ giao vào ' + formatVnDate(data.preorder.date) +
            ' lúc ' + relTime + ':00 sáng',
          'warning'
        );
      }

      //  Cảnh báo vượt hạn mức công nợ (KHÔNG chặn bán hàng)
      if (data.debtLimitWarning && data.debtLimitWarning.limitExceeded) {
        var w = data.debtLimitWarning;
        showToast(
          ' Vượt hạn mức công nợ (' +
            formatVND(w.currentDebt) + ' + ' + formatVND(w.orderTotal) +
            ' > ' + formatVND(w.maxDebt) + ')',
          'warning'
        );
      }
      var invoiceSaleId = isEditing ? editingSaleId : (data.id != null ? Number(data.id) : null);
      var editedCustomerId = saleState.customerId;
      editingSaleId = null;
      resetSaleState();
      // Refresh tồn vỏ khách trong cache (sửa đơn có thể đổi số vỏ giao)
      if (typeof refreshCustomerKegBalance === 'function') {
        refreshCustomerKegBalance(editedCustomerId);
      }
      // Notify both sale and inventory listeners
      window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'sale' } }));
      window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'inventory' } }));
      if (invoiceSaleId && typeof openInvoiceModal === 'function') {
        openInvoiceModal(invoiceSaleId);
      }
    } else {
      // ĐƠN TRÙNG trong ngày (409): khách đã có đơn → hướng dẫn mở đơn cũ.
      if (data.code === 'DUPLICATE_SAME_DAY_SALE') {
        showToast(
          (data.error || 'Khách này đã có đơn trong ngày.') +
            (data.duplicateSaleId ? ' Mở đơn #' + data.duplicateSaleId + ' để điều chỉnh.' : ''),
          'error'
        );
      } else {
        showToast(data.error || 'Lỗi khi bán hàng', 'error');
      }
      if (btn) { btn.disabled = false; btn.innerHTML = isEditing ? ' Cập nhật đơn' : ' BÁN HÀNG'; }
    }
  })
  .catch(function(err) {
    showToast('Lỗi kết nối: ' + err.message, 'error');
    if (btn) { btn.disabled = false; btn.innerHTML = isEditing ? ' Cập nhật đơn' : ' BÁN HÀNG'; }
  });
}

function resetSaleState() {
  saleState.items = [];
  saleState.customerId = null;
  saleState.newShopEligible = false;
  saleState.newShopCreatedDay = null;
  saleState.promotionEnabled = true;
  saleState.isInNewShopPeriod = false;
  saleState.canReceiveReward = false;
  saleState.driverUsername = null;
  saleState.preorderDate = null;
  editingSaleId = null;
  hideNewShopBadge();
  hidePromoPreview();
  hidePromoDisabledBadge();
  hideMonthlyRewardBadge();
  hideNewShopActiveNotice();
  renderProducts();
  updateTotal();

  var customerSelect = document.getElementById('customerSelect');
  var customerSearch = document.getElementById('customerSearch');
  var badge = document.getElementById('selectedCustomerBadge');

  if (customerSelect) customerSelect.value = '';
  if (customerSearch) customerSearch.value = '';
  if (badge) { badge.classList.add('hidden'); badge.innerHTML = ''; }

  var sheet = document.getElementById('saleEditAuxSheet');
  if (sheet) sheet.classList.add('hidden');

  var btn = document.getElementById('sellBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-check-circle"></use></svg> BÁN HÀNG'; }
}

// ============================================================
// REPLACEMENT MODAL
// ============================================================
function openReplacementModal() {
  var modal = document.getElementById('replacementModal');
  if (!modal) return;

  // Populate customer dropdown
  var customerSelect = document.getElementById('replacementCustomer');
  if (customerSelect) {
    customerSelect.innerHTML = '<option value="">-- Chọn khách hàng --</option>' +
      customers.map(function(c) {
        return '<option value="' + c.id + '">' + escHtml(c.name || 'Khách') + '</option>';
      }).join('');
  }

  // Reset fields
  var productSelect = document.getElementById('replacementProduct');
  if (productSelect) productSelect.innerHTML = '<option value="">-- Chọn sản phẩm --</option>';
  var qtyInput = document.getElementById('replacementQty');
  if (qtyInput) qtyInput.value = '1';
  var giftCheck = document.getElementById('giftKegs');
  if (giftCheck) giftCheck.checked = false;
  var giftRow = document.getElementById('giftGuestRow');
  if (giftRow) giftRow.classList.add('hidden');

  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
}

function loadReplacementProducts() {
  var customerId = document.getElementById('replacementCustomer')?.value;
  var productSelect = document.getElementById('replacementProduct');
  if (!productSelect) return;

  var isGift = document.getElementById('giftKegs')?.checked || false;

  // Always load products when in gift mode, or when customer is selected
  if (!customerId && !isGift) {
    productSelect.innerHTML = '<option value="">-- Chọn sản phẩm --</option>';
    return;
  }

  productSelect.innerHTML = '<option value="">Đang tải...</option>';

  fetch('/api/products?active=1')
    .then(function(res) { return safeJson(res); })
    .then(function(allProducts) {
      if (!allProducts) { productSelect.innerHTML = '<option value="">Lỗi tải</option>'; return; }
      var list = allProducts || [];
      productSelect.innerHTML = '<option value="">-- Chọn sản phẩm --</option>' +
        list.map(function(p) {
          return '<option value="' + p.id + '">' + escHtml(p.name) + '</option>';
        }).join('');
    })
    .catch(function() {
      productSelect.innerHTML = '<option value="">Lỗi tải</option>';
    });
}

function toggleGiftMode() {
  var giftCheck = document.getElementById('giftKegs');
  var giftRow = document.getElementById('giftGuestRow');
  if (!giftCheck || !giftRow) return;
  giftRow.classList.toggle('hidden', !giftCheck.checked);
  loadReplacementProducts();
}

function submitReplacement() {
  var customerId = document.getElementById('replacementCustomer')?.value;
  var productId = document.getElementById('replacementProduct')?.value;
  var qty = parseInt(document.getElementById('replacementQty')?.value) || 1;
  var reason = document.getElementById('replacementReason')?.value || 'Bia hư';
  var isGift = document.getElementById('giftKegs')?.checked || false;
  var giftGuestName = isGift ? document.getElementById('giftGuestName')?.value : '';

  if (!productId) {
    showToast('Vui lòng chọn sản phẩm', 'error');
    return;
  }

  var btn = document.querySelector('[onclick="submitReplacement()"]');
  if (btn) { btn.disabled = true; btn.innerText = 'Đang xử lý...'; }

  fetch('/api/sales/replacement', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customer_id: customerId ? Number(customerId) : null,
      product_id: parseInt(productId),
      quantity: qty,
      reason: reason,
      gift: isGift,
      giftGuestName: giftGuestName
    })
  })
  .then(function(res) { return safeJson(res); })
  .then(function(data) {
    if (!data) { showToast('Lỗi kết nối', 'error'); return; }
    if (data.success) {
      showToast(data.message || 'Đã đổi bia lỗi', 'success');
      closeReplacementModal();
      window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'sale' } }));
    } else {
      showToast(data.error || 'Lỗi khi đổi bia', 'error');
    }
  })
  .catch(function(err) {
    showToast('Lỗi kết nối', 'error');
  })
  .finally(function() {
    if (btn) { btn.disabled = false; btn.innerText = ' Cập nhật'; }
  });
}

function closeReplacementModal() {
  var modal = document.getElementById('replacementModal');
  if (modal) modal.classList.add('hidden');
  document.body.classList.remove('modal-open');
}

// ============================================================
// KEG MODAL
// ============================================================
function openKegModal() {
  var modal = document.getElementById('kegModal');
  if (!modal) return;

  // Reset inputs
  var deliverEl = document.getElementById('kegDeliver');
  var returnEl = document.getElementById('kegReturn');
  if (deliverEl) deliverEl.value = '0';
  if (returnEl) returnEl.value = '0';

  var badge = document.getElementById('kegModalBadge');
  if (badge) badge.classList.add('hidden');

  var beerQty = document.getElementById('kegBeerQuantity');
  if (beerQty) beerQty.textContent = '0';

  updateKegModalPreview();
  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
}

function updateKegModalPreview() {
  var deliver = parseInt(document.getElementById('kegDeliver')?.value) || 0;
  var returned = parseInt(document.getElementById('kegReturn')?.value) || 0;
  var currentBalance = parseInt(document.getElementById('kegCurrentBalance')?.dataset.balance) || 0;
  var newBalance = currentBalance + deliver - returned;

  var deliverPreview = document.getElementById('kegDeliverPreview');
  var returnPreview = document.getElementById('kegReturnPreview');
  var newBalanceEl = document.getElementById('kegNewBalance');
  var warningEl = document.getElementById('kegModalWarning');
  var saveBtn = document.getElementById('kegSaveBtn');

  if (deliverPreview) deliverPreview.textContent = '+' + deliver;
  if (returnPreview) returnPreview.textContent = '-' + returned;
  if (newBalanceEl) {
    newBalanceEl.textContent = newBalance;
    newBalanceEl.style.color = newBalance < 0 ? 'var(--red)' : 'var(--green)';
  }
  if (warningEl) {
    if (newBalance < 0) {
      warningEl.classList.remove('hidden');
      warningEl.textContent = ' Số vỏ thu vượt quá khách đang giữ';
  } else {
      warningEl.classList.add('hidden');
    }
  }
  if (saveBtn) saveBtn.disabled = newBalance < 0;
}

function saveKegUpdate() {
  var customerId = saleState.customerId;
  var deliver = parseInt(document.getElementById('kegDeliver')?.value) || 0;
  var returned = parseInt(document.getElementById('kegReturn')?.value) || 0;

  if (!customerId) {
    showToast('Vui lòng chọn khách hàng trước', 'error');
    return;
  }

  var btn = document.getElementById('kegSaveBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = 'Đang lưu...'; }

  fetch('/api/sales/update-kegs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customer_id: customerId,
      deliver_kegs: deliver,
      return_kegs: returned
    })
  })
  .then(function(res) { return safeJson(res); })
  .then(function(data) {
    if (!data) { showToast('Lỗi kết nối', 'error'); return; }
    if (data.success) {
      showToast('Đã cập nhật vỏ', 'success');
      closeKegModal();
      window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'kegs' } }));
    } else {
      showToast(data.error || 'Lỗi cập nhật vỏ', 'error');
    }
  })
  .catch(function(err) {
    showToast('Lỗi kết nối', 'error');
  })
  .finally(function() {
    if (btn) { btn.disabled = false; btn.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-save"></use></svg> Lưu'; }
  });
}

function closeKegModal() {
  var modal = document.getElementById('kegModal');
  if (modal) modal.classList.add('hidden');
  document.body.classList.remove('modal-open');
}

// ============================================================
// COLLECT KEG MODAL
// ============================================================
function openCollectKegModal() {
  var modal = document.getElementById('collectKegModal');
  if (!modal) return;
  kegEditSaleId = null;
  window._kegEditSale = null; // Clear invoice edit context
  kegSubmitting = false;

  var info = document.getElementById('collectKegInfo');
  var deliverEl = document.getElementById('collectKegDeliver');
  var returnEl = document.getElementById('collectKegReturn');

  if (deliverEl) deliverEl.value = '0';
  if (returnEl) returnEl.value = '0';

  var customerId = saleState.customerId;
  var customerName = customerId ? (getCustomer(customerId)?.name || 'Khách') : 'Chưa chọn';
  var balance = customerId ? (getCustomer(customerId)?.keg_balance || 0) : 0;

  if (info) {
    info.innerHTML = '<div style="font-size:13px;"><svg class="ico" aria-hidden="true"><use href="#i-user"></use></svg> ' + escHtml(customerName) + ' | Tồn hiện tại: <b>' + balance + '</b></div>';
    info.dataset.balance = balance;
  }

  var currentBalanceEl = document.getElementById('collectKegCurrentBalance');
  if (currentBalanceEl) currentBalanceEl.textContent = balance;

  updateCollectKegPreview();
  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');

  //  Lấy lại tồn vỏ khách real-time từ server (cache có thể cũ sau khi sửa đơn)
  if (customerId) {
    fetch('/api/customers/' + customerId, { cache: 'no-store' })
      .then(function(res) { return res.json(); })
      .then(function(data) {
        if (!data || data.keg_balance == null) return;
        var freshBalance = Number(data.keg_balance) || 0;
        if (info) {
          info.innerHTML = '<div style="font-size:13px;"><svg class="ico" aria-hidden="true"><use href="#i-user"></use></svg> ' + escHtml(data.name || customerName) +
            ' | Tồn hiện tại: <b>' + freshBalance + '</b></div>';
          info.dataset.balance = freshBalance;
        }
        if (currentBalanceEl) currentBalanceEl.textContent = freshBalance;
        updateCollectKegPreview();
      })
      .catch(function() { /* giữ giá trị cache */ });
  }
}

function updateCollectKegPreview() {
  var deliver = parseInt(document.getElementById('collectKegDeliver')?.value) || 0;
  var returned = parseInt(document.getElementById('collectKegReturn')?.value) || 0;
  var info = document.getElementById('collectKegInfo');

  // Lấy tồn hiện tại của khách (luôn dùng tồn real-time)
  var currentBalance = parseInt(info?.dataset?.balance) || 0;

  // Nếu đang edit từ invoice, tính lại "Tồn sau" = tồn hiện tại - oldDeliver + oldReturn + newDeliver - newReturn
  // Vì khi edit, deliver/return cũ đã được tính vào tồn hiện tại rồi
  var remaining;
  if (window._kegEditSale && window._kegEditSale.saleId) {
    var oldDel = window._kegEditSale.oldDelivered || 0;
    var oldRet = window._kegEditSale.oldReturned || 0;
    remaining = currentBalance - oldDel + oldRet + deliver - returned;
  } else {
    // Modal thường (không qua invoice edit): tồn sau = tồn hiện tại + deliver - return
    remaining = currentBalance + deliver - returned;
  }

  var deliverPreview = document.getElementById('collectKegDeliverPreview');
  var returnPreview = document.getElementById('collectKegReturnPreview');
  var remainingEl = document.getElementById('collectKegRemaining');
  var warningEl = document.getElementById('collectKegWarning');

  if (deliverPreview) deliverPreview.textContent = '+' + deliver;
  if (returnPreview) returnPreview.textContent = '-' + returned;
  if (remainingEl) {
    remainingEl.textContent = remaining;
    remainingEl.style.color = remaining < 0 ? 'var(--red)' : 'var(--green)';
  }
  if (warningEl) {
    warningEl.classList.toggle('hidden', remaining >= 0);
    if (remaining < 0) warningEl.textContent = ' Số vỏ thu vượt quá khách đang giữ';
  }
}

function submitCollectKeg() {
  if (kegSubmitting) return;
  kegSubmitting = true;

  var customerId = saleState.customerId;
  var deliver = parseInt(document.getElementById('collectKegDeliver')?.value) || 0;
  var returned = parseInt(document.getElementById('collectKegReturn')?.value) || 0;

  if (!customerId) {
    showToast('Vui lòng chọn khách hàng trước', 'error');
    return;
  }
  if (deliver === 0 && returned === 0) {
    showToast('Vui lòng nhập số vỏ', 'error');
    return;
  }

  if (kegEditSaleId != null) {
    fetch('/api/sales/update-kegs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        saleId: kegEditSaleId,
        customerId: customerId,
        deliver: deliver,
        returned: returned
      })
    })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data) { showToast('Lỗi kết nối', 'error'); return; }
      if (data.success) {
        showToast('Đã cập nhật vỏ', 'success');
        closeCollectKegModal();
        loadSaleHistory();
        var ctx = window._invoiceContext;
        if (ctx) {
          fetch('/sale/' + ctx.saleId, { cache: 'no-store' })
            .then(function(res) { return safeJson(res); })
            .then(function(respData) {
              var sale = respData ? extractSaleFromResponse(respData) : null;
              if (sale) {
                var inv = normalizeInvoice(sale);
                if (inv) {
                  window._invoiceContext = { saleId: ctx.saleId, rawSale: sale };
                  renderInvoiceModalContent(inv, ctx.saleId);
                }
              }
            });
        }
        window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'kegs' } }));
      } else {
        showToast(data.error || 'Lỗi cập nhật vỏ', 'error');
      }
    })
    .catch(function(err) {
      showToast('Lỗi kết nối', 'error');
    })
    .finally(function() { kegSubmitting = false; });
    return;
  }

  // Standalone mode — use /api/kegs/collect and /api/kegs/deliver
  var standaloneDone = false;
  function finishStandalone() {
    if (standaloneDone) return;
    standaloneDone = true;
    closeCollectKegModal();
    loadSaleHistory();
    window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'kegs' } }));
  }

  if (deliver > 0) {
    fetch('/api/kegs/deliver', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerId: customerId, quantity: deliver })
    })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data || !data.success) showToast((data && data.error) || 'Lỗi giao vỏ', 'error');
    })
    .catch(function() { showToast('Lỗi kết nối', 'error'); });
  }

  if (returned > 0) {
    fetch('/api/kegs/collect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerId: customerId, quantity: returned })
    })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data) { showToast('Lỗi kết nối', 'error'); return; }
      if (data.success) {
        showToast('Đã thu vỏ', 'success');
        finishStandalone();
      } else {
        showToast(data.error || 'Lỗi thu vỏ', 'error');
      }
    })
    .catch(function(err) {
      showToast('Lỗi kết nối', 'error');
    });
  } else if (deliver > 0) {
    // If only deliver (no return), close after short delay
    setTimeout(function() { finishStandalone(); }, 500);
  }

  kegSubmitting = false;
}

function closeCollectKegModal() {
  var modal = document.getElementById('collectKegModal');
  if (modal) modal.classList.add('hidden');
  kegEditSaleId = null;
  window._kegEditSale = null; // Clear invoice edit context
}

// ============================================================
// EDIT SALE
// ============================================================
function cancelEdit() {
  editingSaleId = null;
  var sheet = document.getElementById('saleEditAuxSheet');
  if (sheet) sheet.classList.add('hidden');
  resetSaleState();
}

function updateSale() {
  // Clear volume promo cache so it refetches fresh data after edit
  invalidateVolumePromoCache();
  submitSale();
}

// ============================================================
// INVOICE — close (open/render live above with openInvoiceModal)
// ============================================================
function closeInvoice() {
  var overlay = document.getElementById('invoiceModal');
  if (!overlay) return;
  overlay.classList.add('hidden');
  overlay.style.pointerEvents = 'none';
  document.body.classList.remove('modal-open');
  window._invoiceContext = null;
  // Ẩn thông báo tích luỹ (khách mới mở quán) — tránh hiện nhầm khi mở lại
  var nsNote = document.getElementById('invNewShopNote');
  if (nsNote) {
    nsNote.classList.add('hidden');
    nsNote.innerHTML = '';
  }
}

window.closeInvoice = closeInvoice;
window.openInvoiceModal = openInvoiceModal;
window.viewSale = viewSale;
window.viewInvoice = viewInvoice;

// ── Modal sửa đơn (public để HTML gọi qua onclick) ──
window.openEditSale = openEditSale;
window.openEditSaleModal = openEditSaleModal;
window.closeEditSaleModal = closeEditSaleModal;
window.saveEditSaleModal = saveEditSaleModal;
window.filterEditCustomerOptions = filterEditCustomerOptions;
window.showEditCustomerDropdown = showEditCustomerDropdown;
window.openEditProductPicker = openEditProductPicker;
window.filterEditProductOptions = filterEditProductOptions;
window.addEditProduct = addEditProduct;
window.removeEditItem = removeEditItem;
window.onEditItemQtyChange = onEditItemQtyChange;
window.onEditItemPriceChange = onEditItemPriceChange;
window.onEditCustomerPicked = onEditCustomerPicked;
window.markEditItemRow = markEditItemRow;
window.updateEditModalSaveState = updateEditModalSaveState;
window.applyEditCustomerPrices = applyEditCustomerPrices;
window.getCustomerPrice = getCustomerPrice;

// Auto-scale invoice modal on window resize
window.addEventListener('resize', function() {
  var overlay = document.getElementById('invoiceModal');
  if (overlay && !overlay.classList.contains('hidden')) {
    autoScaleInvoiceModal();
  }
});

// ============================================================
// VOLUME PROMOTION NOTE (Invoice)
// ============================================================

/**
 * Check if promotion is within active period (client-side check)
 */
function isPromoPeriodActive() {
  var settings = saleState.promoSettings;
  if (!settings) return true; // No settings = always active
  
  var now = new Date();
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  
  // Check start date
  if (settings.startDate) {
    var start = new Date(settings.startDate);
    if (today < start) return false;
  }
  
  // Check end date
  if (settings.endDate) {
    var end = new Date(settings.endDate);
    if (today > end) return false;
  }
  
  return true;
}

/**
 * Cache cho volume promo note - tránh gọi API nhiều lần
 */
var _volumePromoCache = {};
var _volumePromoCacheTime = 0;
var _volumePromoCacheTTL = 60000; // 1 phút

// ── Cache POINT-IN-TIME: so lieu KM tai thoi diem cua tung don ──
// Key = saleId. Giu lai ngay (khong TTL ngan) vi snapshot la BAT BIEN
// theo don (mo lai don cu → cung so lieu).
var _volumeSnapshotCache = {};

/**
 * Xoá toàn bộ cache số liệu khuyến mãi (sản lượng, thưởng, snapshot).
 * Gọi SAU khi đơn thay đổi (sửa/xoá/tạo) để lần mở hoá đơn kế tiếp lấy số mới.
 * ⚠️ `_volumeSnapshotCache` KHÔNG có TTL → nếu không xoá, hoá đơn vừa sửa
 *    vẫn hiển thị sản lượng/tích luỹ khuyến mãi CŨ.
 */
function invalidateVolumePromoCache() {
  _volumePromoCache = {};
  _volumePromoCacheTime = 0;
  _newShopSummaryCache = {};
  _newShopSummaryCacheTime = 0;
  _volumeSnapshotCache = {};
}
window.invalidateVolumePromoCache = invalidateVolumePromoCache;

/**
 * Fetch so lieu KM sản lượng POINT-IN-TIME cho 1 don.
 * @param {number} saleId
 * @returns {Promise<object|null>}
 */
async function fetchVolumePromoSnapshot(saleId) {
  if (!saleId) return null;
  var key = String(saleId);
  if (_volumeSnapshotCache[key]) return _volumeSnapshotCache[key];
  try {
    var res = await fetch('/api/promotions/sale/' + saleId + '/volume-snapshot', { cache: 'no-store' });
    var data = await safeJson(res);
    if (data && data.success && data.data) {
      _volumeSnapshotCache[key] = data.data;
      return data.data;
    }
  } catch (e) {
    console.error('[fetchVolumePromoSnapshot] fetch error:', e);
  }
  return null;
}

// ── Thông báo tích luỹ + dự kiến thưởng (KHÁCH MỚI MỞ QUÁN) ─────────────
// Cache riêng cho endpoint monthly-summary (dữ liệu tháng mở quán)
var _newShopSummaryCache = {};
var _newShopSummaryCacheTime = 0;
var _newShopSummaryCacheTTL = 60000; // 1 phút

/**
 * Render Card " Thưởng quán mới" cho khách MỚI MỞ QUÁN trong tháng.
 * Hiển thị CẠNH Card "Khuyến mãi Sản lượng Tháng" (`#invNewShopNote`).
 *
 * Nội dung:
 *   •  Tích lũy: tổng sản lượng + chi tiết bia vàng / bia đen
 *   •  Thưởng: số lít + loại bia được thưởng (chưa đủ mốc → số lít còn thiếu)
 *   •  Trả thưởng: đơn đầu tiên của tháng kế tiếp sau tháng mở quán
 *
 * Dùng API `/api/promotions/new-shop/monthly-summary/:customerId` —
 * số liệu đã gồm cả đơn đang xem trong hóa đơn.
 */
function renderInvoiceNewShopNote(invoice) {
  var el = document.getElementById('invNewShopNote');
  if (!el) return;
  el.classList.add('hidden');
  el.innerHTML = '';

  var customerId = invoice && invoice.customer && invoice.customer.id;
  if (!customerId) return;

  var customer = getCustomer(customerId);
  if (!customer) return;
  if (customer.promotion_enabled === 0) return;
  // Khách có thể được admin tắt RIÊNG "khuyến mãi quán mới" (new_shop_enabled)
  // → không hiển thị Card " Thưởng quán mới".
  // (null = chưa set → coi như đang bật, khớp với backend)
  if (customer.new_shop_enabled === 0) return;

  var settings = saleState.promoSettings;
  if (settings && settings.newShopEnabled === false) return;
  if (!isPromoPeriodActive()) return;

  // ── POINT-IN-TIME ────────────────────────────────────────────────────
  // Đơn đã lưu → dùng snapshot (số liệu tích luỹ TẠI THỜI ĐIỂM đơn đó).
  var snapSaleId = invoice && invoice.id != null ? parseInt(invoice.id, 10) : NaN;
  if (Number.isFinite(snapSaleId) && snapSaleId > 0) {
    fetchVolumePromoSnapshot(snapSaleId).then(function(snap) {
      if (!snap || !snap.newShopReward) return;
      var modal = document.getElementById('invoiceModal');
      if (modal && modal.classList.contains('hidden')) return;
      paintInvoiceNewShopNote(el, snap.newShopReward);
    }).catch(function() {});
    return;
  }

  // Cache theo khách + tháng mở quán
  var now = Date.now();
  var cacheKey = 'ns_' + customerId;
  var cached = _newShopSummaryCache[cacheKey];
  var useCache = cached && (now - _newShopSummaryCacheTime) <= _newShopSummaryCacheTTL;

  if (useCache) {
    paintInvoiceNewShopNote(el, cached);
    return;
  }

  fetch('/api/promotions/new-shop/monthly-summary/' + customerId, { cache: 'no-store' })
    .then(function(res) { return safeJson(res); })
    .then(function(data) {
      if (!data || !data.success || !data.data) return;
      var d = data.data;
      if (!d.eligible) return;
      _newShopSummaryCache[cacheKey] = d;
      _newShopSummaryCacheTime = now;
      // Guard: modal đã đóng / đang xem đơn khác → không vẽ nhầm
      var modal = document.getElementById('invoiceModal');
      if (modal && modal.classList.contains('hidden')) return;
      paintInvoiceNewShopNote(el, d);
    })
    .catch(function() { /* im lặng — không chặn việc xem hóa đơn */ });
}
/** Vẽ Card " Thưởng quán mới" lên element #invNewShopNote */
function paintInvoiceNewShopNote(el, d) {
  if (!el || !d) return;
  var buy = saleState.promoSettings?.newShopGoldBuy || 10;
  var free = saleState.promoSettings?.newShopGoldFree || 1;

  var yellow = Number(d.yellowVolume) || 0;
  var black = Number(d.blackVolume) || 0;
  var total = yellow + black;
  var yellowReward = Number(d.yellowReward) || 0;
  var blackReward = Number(d.blackReward) || 0;
  var totalReward = Number(d.totalReward) || 0;

  // ── Dòng " Tích lũy": tổng + chi tiết từng loại bia ──
  var accumTitle = 'Vàng ' + yellow + 'L, Đen ' + black + 'L (Tổng ' + total + 'L)';
  var accumLine = '<div class="promo-note__row" title="' + escAttr(accumTitle) + '"><span>&#128200; Tích lũy</span><span>Vàng <strong>' + yellow + 'L</strong>, Đen <strong>' + black + 'L</strong> (Tổng ' + total + 'L)</span></div>';

  // ── Dòng " Thưởng": số lượng + loại bia được thưởng ──
  var rewardLine;
  if (totalReward > 0) {
    var rewardParts = [];
    if (yellowReward > 0) rewardParts.push('<strong>' + yellowReward + 'L Bia Vàng</strong>');
    if (blackReward > 0) rewardParts.push('<strong>' + blackReward + 'L Bia Đen</strong>');
    if (!rewardParts.length) rewardParts.push('<strong>' + totalReward + 'L</strong>');
    var rewardTitle = rewardParts.join(' + ').replace(/<[^>]+>/g, '');
    rewardLine = '<div class="promo-note__row" title="' + escAttr(rewardTitle) + '"><span>&#127873; Thưởng</span><span>' + rewardParts.join(' + ') + '</span></div>';
  } else {
    // Chưa đủ mốc — chỉ ra số lít còn thiếu (không đổi công thức, chỉ hiển thị)
    var earned = Math.floor(total / buy) * free;
    var litersToNext = Math.max(0, (earned + 1) * buy - total);
    var nextReward = earned + free;
    var pendingTitle = 'Cần thêm ' + litersToNext + 'L để đạt mốc ' + nextReward + 'L';
    rewardLine = '<div class="promo-note__row" title="' + escAttr(pendingTitle) + '"><span>&#127873; Thưởng</span><span><strong>0L</strong> (cần thêm <strong>' + litersToNext + 'L</strong> → <strong>' + nextReward + 'L</strong>)</span></div>';
  }
  // ── Dòng " Thời gian trả thưởng": đúng thời điểm theo chính sách ──
  // Thưởng quán mới được gắn vào ĐƠN ĐẦU TIÊN của THÁNG KẾ TIẾP sau tháng mở quán.
  var payMonth = Number(d.openMonth) + 1;
  var payYear = Number(d.openYear);
  if (payMonth > 12) { payMonth = 1; payYear = payYear + 1; }
  var payLabel = 'Đơn đầu tiên tháng ' + payMonth + '/' + payYear;
  var timeLine = '<div class="promo-note__row" title="' + escAttr(payLabel) + '"><span>&#9200; Trả thưởng</span><span><strong>' + payLabel + '</strong></span></div>';

  el.innerHTML =
    '<div class="promo-note promo-note--volume promo-note--newshop is-newshop">' +
      '<div class="promo-note__title">&#127942; Thưởng quán mới</div>' +
      accumLine +
      rewardLine +
      timeLine +
    '</div>';
  el.classList.remove('hidden');
  // Card vừa thêm → chiều cao modal đổi → cần scale lại (tránh modal nhảy/nhô)
  if (typeof autoScaleInvoiceModal === 'function') autoScaleInvoiceModal();
}

/**
 * Build promotion note for invoice display.
 * Only for customers enrolled in volume reward program, during active promotion period.
 * Only counts Chai Inox (kegs) volume.
 * Shows current tier achieved and next tier target.
 * NOTE: Completed customers only show on the day they achieve final tier.
 * NOTE: Customers in "new shop" period don't participate in volume reward.
 */
/**
 * Render HTML Card "Khuyn mai San luong Thang" tu du lieu monthlyReward.
 * Dung chung cho 2 nguon:
 *   - snapshot POINT-IN-TIME (modal hoa don cu) -> snap != null
 *   - du lieu live (duong dan moi trong thang)  -> snap == null
 * @param {object} monthlyReward
 * @param {object} invoice
 * @param {object|null} snap
 * @returns {string} HTML
 */
function renderVolumePromoNoteHtml(monthlyReward, invoice, snap) {
  if (!monthlyReward) return '';
  // Check if this invoice has MONTHLY_BONUS (đơn trả thưởng) - hiển thị thông tin thưởng, không hiển thị tích lũy
  if (invoice.promo_type === 'MONTHLY_BONUS' || invoice.reward_liters_used > 0) {
    // Bia Inox V2: hiển thị chi tiết Vàng/Đen nếu có
    var yellowRewardVal = monthlyReward.yellowReward || 0;
    var blackRewardVal = monthlyReward.blackReward || 0;
    var rewardBreakdown = '';
    if (yellowRewardVal && blackRewardVal) {
      rewardBreakdown = '<strong>+' + yellowRewardVal + 'L Bia Vàng + ' + blackRewardVal + 'L Bia Đen</strong>';
    } else if (yellowRewardVal) {
      rewardBreakdown = '<strong>+' + yellowRewardVal + 'L Bia Vàng</strong>';
    } else if (blackRewardVal) {
      rewardBreakdown = '<strong>+' + blackRewardVal + 'L Bia Đen</strong>';
    } else {
      var rewardLiters = invoice.reward_liters_used || (invoice.promo_free_liters || 0);
      rewardBreakdown = '<strong>+' + rewardLiters + 'L</strong>';
    }
    var bonusMonthText = '';
    // Thang duoc thuong:
    //   - co snapshot (point-in-time) -> thang tinh tu backend (chinh xac)
    //   - khong co snapshot -> thang truoc cua thang cua hoa don
    if (snap && snap.month) {
      bonusMonthText = String(snap.month);
    } else if (invoice.date) {
      var parts = invoice.date.split('-');
      if (parts.length >= 2) {
        var m = parseInt(parts[1], 10) - 1; // previous month
        if (m <= 0) m = 12;
        bonusMonthText = String(m);
      }
    }
    var bonusMonthLabel = bonusMonthText ? ' tháng ' + bonusMonthText : '';
    var accumLabel = snap ? 'Đã tích lũy (tháng ' + snap.month + ')' : 'Đã tích lũy tháng này';
    var yVol = monthlyReward.yellowVolume || 0;
    var bVol = monthlyReward.blackVolume || 0;
    var totalVol = (yVol || 0) + (bVol || 0);
    return '<div class="promo-note promo-note--volume is-reward">' +
      '<div class="promo-note__title">&#127942; Khuyến mãi Sản lượng Tháng</div>' +
      '<div class="promo-note__row"><span>&#127881; Đơn trả thưởng' + bonusMonthLabel + '</span><span>' + rewardBreakdown + '</span></div>' +
      '<div class="promo-note__row"><span>&#128200; ' + accumLabel + '</span><span><strong>' + totalVol + 'L</strong> (Vàng: ' + yVol + 'L, Đen: ' + bVol + 'L)</span></div>' +
    '</div>';
  }

  // Bia Inox V2: lấy yellowVolume, blackVolume, mode, yellowReward, blackReward trực tiếp từ server (single source of truth)
  var yellowVolume = monthlyReward.yellowVolume || 0;
  var blackVolume = monthlyReward.blackVolume || 0;
  var mode = monthlyReward.mode || 'NONE';
  var yellowReward = monthlyReward.yellowReward || 0;
  var blackReward = monthlyReward.blackReward || 0;
  var monthlyLiters = (yellowVolume || 0) + (blackVolume || 0);
  var litersToNext = monthlyReward.litersToNext || 0;
  var nextThreshold = monthlyReward.nextTierLiters || 0;

  // Build note HTML
  var noteHtml = '';

  // Bia Inox V2: hiển thị thông tin chi tiết (yellow/black) thay vì tier cũ
  var progressModeLabel = '';
  if (mode === 'YELLOW_ONLY') progressModeLabel = 'Bia Vàng';
  else if (mode === 'BLACK_ONLY') progressModeLabel = 'Bia Đen';
  else if (mode === 'SEPARATE') progressModeLabel = 'Tách riêng (Vàng + Đen)';
  else if (mode === 'MIXED') progressModeLabel = 'Hỗn hợp';

  // Ưu tiên hiển thị chi tiết Vàng/Đen
  var hasReward = yellowReward > 0 || blackReward > 0;
  var isCompleted = !hasReward && monthlyReward.nextTier == null;

  if (hasReward) {
    // Đã có thưởng: hiển thị chi tiết Vàng/Đen
    var rewardLines = [];
    if (yellowReward > 0) rewardLines.push('<strong>' + yellowReward + 'L Bia Vàng</strong>');
    if (blackReward > 0) rewardLines.push('<strong>' + blackReward + 'L Bia Đen</strong>');
    var accumText = 'Vàng ' + yellowVolume + 'L, Đen ' + blackVolume + 'L (Tổng ' + monthlyLiters + 'L, ' + progressModeLabel + ')';
    // Hiển thị gọn (bỏ nhãn chế độ) → tránh bị cắt trên màn hình hẹp; nhãn chế độ nằm ở tooltip
    noteHtml =
      '<div class="promo-note promo-note--volume is-reward">' +
        '<div class="promo-note__title">&#127942; Khuyến mãi Sản lượng Tháng</div>' +
        '<div class="promo-note__row" title="' + escAttr(rewardLines.join(' + ').replace(/<[^>]+>/g, '')) + '"><span>&#127881; Thưởng</span><span>' + rewardLines.join(' + ') + '</span></div>' +
        '<div class="promo-note__row" title="' + escAttr(accumText) + '"><span>&#128200; Tích lũy</span><span>Vàng <strong>' + yellowVolume + 'L</strong>, Đen <strong>' + blackVolume + 'L</strong> (Tổng ' + monthlyLiters + 'L)</span></div>' +
      '</div>';
  } else if (nextThreshold && litersToNext > 0) {
    // Có mốc tiếp theo
    var nextLabel = monthlyReward.nextTier || ('Mốc ' + nextThreshold + 'L');
    var accumText2 = 'Vàng ' + yellowVolume + 'L, Đen ' + blackVolume + 'L (Tổng ' + monthlyLiters + 'L)';
    var needText = litersToNext + 'L để đạt ' + nextLabel;
    noteHtml =
      '<div class="promo-note promo-note--volume is-pending">' +
        '<div class="promo-note__title">&#127919; Khuyến mãi Sản lượng Tháng</div>' +
        '<div class="promo-note__row" title="' + escAttr(accumText2) + '"><span>&#128200; Tích lũy</span><span>Vàng <strong>' + yellowVolume + 'L</strong>, Đen <strong>' + blackVolume + 'L</strong> (Tổng ' + monthlyLiters + 'L)</span></div>' +
        '<div class="promo-note__row" title="' + escAttr(needText) + '"><span>&#127919; Cần thêm</span><span><strong>' + litersToNext + 'L</strong> để đạt <strong>' + nextLabel + '</strong></span></div>' +
      '</div>';
  } else if (monthlyLiters > 0) {
    // Có mua nhưng chưa đạt mốc nào
    var accumText3 = 'Vàng ' + yellowVolume + 'L, Đen ' + blackVolume + 'L (Tổng ' + monthlyLiters + 'L)';
    noteHtml =
      '<div class="promo-note promo-note--volume is-pending">' +
        '<div class="promo-note__title">&#127919; Khuyến mãi Sản lượng Tháng</div>' +
        '<div class="promo-note__row" title="' + escAttr(accumText3) + '"><span>&#128200; Tích lũy</span><span>Vàng <strong>' + yellowVolume + 'L</strong>, Đen <strong>' + blackVolume + 'L</strong> (Tổng ' + monthlyLiters + 'L)</span></div>' +
        '<div class="promo-note__row"><span>&#9888;</span><span>Chưa đạt mốc thưởng nào. Cần tối thiểu 300L.</span></div>' +
      '</div>';
  }


  return noteHtml;
}

async function buildVolumePromoNote(invoice) {
  // Get customer ID from invoice
  var customerId = invoice && invoice.customer && invoice.customer.id;
  if (!customerId) return '';

  // ── POINT-IN-TIME ────────────────────────────────────────────────────
  // Đơn đã lưu (có id) → lấy snapshot theo đúng thời điểm đơn được tạo.
  // Nếu không có snapshot (đơn walk-in / lỗi API) → fallback về luồng live bên dưới.
  var saleId = invoice.id != null ? parseInt(invoice.id, 10) : NaN;
  if (Number.isFinite(saleId) && saleId > 0) {
    var snap = await fetchVolumePromoSnapshot(saleId);
    if (snap) {
      // Khách đang trong tháng mở quán → Card "Thưởng quán mới" hiển thị riêng.
      if (snap.isNewShop) return '';
      if (snap.monthlyReward) {
        return renderVolumePromoNoteHtml(snap.monthlyReward, invoice, snap);
      }
      return '';
    }
  }

  // Get customer from cache
  var customer = getCustomer(customerId);
  if (!customer) return '';

  // Check if customer has promotions disabled
  if (customer.promotion_enabled === 0) return '';

  // Get promotion settings from saleState
  var settings = saleState.promoSettings;
  if (!settings || !settings.rewardEnabled) return '';

  // Check if promotion period is active
  if (!isPromoPeriodActive()) return '';

  // Check if customer is eligible for monthly reward
  var customerRewardEnabled = customer.reward_enabled !== 0;
  if (!customerRewardEnabled) return '';

  // Fetch reward data from API if cache is empty or expired
  var now = Date.now();
  // Cache key includes customer + month + year so edits in same month use same cache
  var invoiceDate = invoice && invoice.date ? invoice.date : new Date().toISOString().split('T')[0];
  var invParts = invoiceDate.split('-');
  var cacheMonth = invParts.length >= 2 ? invParts[1] : String(new Date().getMonth() + 1).padStart(2, '0');
  var cacheYear = invParts.length >= 1 ? invParts[0] : String(new Date().getFullYear());
  var cacheKey = 'customer_' + customerId + '_' + cacheYear + '_' + cacheMonth;
  
  if (!_volumePromoCache[cacheKey] || (now - _volumePromoCacheTime) > _volumePromoCacheTTL) {
    try {
      var res = await fetch('/api/promotions/customer/' + customerId + '/overview', { cache: 'no-store' });
      var data = await safeJson(res);
      if (data && data.success && data.data) {
        _volumePromoCache[cacheKey] = data.data;
        _volumePromoCacheTime = now;
      }
    } catch (e) {
      console.error('[buildVolumePromoNote] fetch error:', e);
    }
  }

  var rewardData = _volumePromoCache[cacheKey];
  if (!rewardData) return '';

  // Check if customer is in new shop period - don't show volume reward if in new shop
  if (rewardData.isNewShopPromotion) return '';

  // Check if can receive reward
  if (!rewardData.isRewardEligible) return '';

  // Get reward data
  var monthlyReward = rewardData.monthlyReward;
  if (!monthlyReward) return '';

  return renderVolumePromoNoteHtml(monthlyReward, invoice, null);
}

// ============================================================
// UTILITIES
// ============================================================
function escHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escAttr(str) {
  if (str == null) return '';
  return String(str).replace(/'/g, "\\'").replace(/"/g, '&quot;');
}
