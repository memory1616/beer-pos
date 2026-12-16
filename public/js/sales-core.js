/* Bán hàng. Nạp đúng thứ tự: sales-state.js, sales-core.js, sales-invoice.js, sales-edit.js, sales-pos.js, sales-checkout.js, sales-kegs.js, sales.js. Biến dùng chung là var vì các thẻ script cổ điển không chia sẻ let/const. */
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

// Lọc "HÔM NAY" (2026-11-29): chỉ hiện đơn lập trong ngày hôm nay.
// MẶC ĐỊNH = BẬT. Chỉ tắt khi người dùng CHỌN THÁNG trong dropdown.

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
