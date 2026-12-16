/* Bán hàng. Nạp đúng thứ tự: sales-state.js, sales-core.js, sales-invoice.js, sales-edit.js, sales-pos.js, sales-checkout.js, sales-kegs.js, sales.js. Biến dùng chung là var vì các thẻ script cổ điển không chia sẻ let/const. */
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
