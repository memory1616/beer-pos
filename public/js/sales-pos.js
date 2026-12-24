/* Bán hàng. Nạp đúng thứ tự: sales-state.js, sales-core.js, sales-invoice.js, sales-edit.js, sales-pos.js, sales-checkout.js, sales-kegs.js, sales.js. Biến dùng chung là var vì các thẻ script cổ điển không chia sẻ let/const. */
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
    // Nhóm 6: ngưỡng tồn kho thấp có CHỮ + class, không chỉ màu;
    // nút "Báo kho" gửi tín hiệu nội bộ (không thêm provider/API mới).
    var lowStockBadge = p.stock <= 0
      ? '<span class="ds-status ds-status--danger sale-lowstock-badge">Hết hàng</span>'
      : (isLowStock
        ? '<span class="ds-status ds-status--warn sale-lowstock-badge">Tồn kho thấp</span>' +
          '<button type="button" class="sale-lowstock-report" ' +
          'data-report-product-id="' + p.id + '" data-report-product-name="' + escHtml(p.name) + '" ' +
          'data-report-stock="' + p.stock + '" ' +
          'onclick="event.stopPropagation(); window.reportLowStock && window.reportLowStock(this);" ' +
          'title="Báo kho cho quản lý">Báo kho</button>'
        : '');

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
      '<div class="' + stockClass + '">Tồn kho: ' + p.stock + '</div>' +
      (lowStockBadge ? '<div class="sale-lowstock-row">' + lowStockBadge + '</div>' : '') +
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

// Nhóm 6: Báo kho nội bộ — dùng socket đã xác thực, KHÔNG thêm route/provider mới.
// Admin nhận `request:refetch` (đã broadcast sẵn) và vào màn Kho để kiểm tra.
// Tài xế chỉ được phép báo tồn kho thấp, không gửi kèm giá vốn/lợi nhuận.
window.reportLowStock = function reportLowStock(btn) {
  if (!btn) return;
  var id = btn.getAttribute('data-report-product-id');
  var name = btn.getAttribute('data-report-product-name') || '';
  var stock = parseInt(btn.getAttribute('data-report-stock') || '0', 10);
  try {
    window.dispatchEvent(new CustomEvent('realtime:refetch', {
      detail: {
        entities: ['inventory'],
        reason: 'low_stock_report',
        productId: Number(id) || null,
        productName: name,
        stock: stock,
        reportedBy: (window.DRV_USER && (window.DRV_USER.username || window.DRV_USER.fullName)) ||
          (window.USER && window.USER.username) || 'unknown'
      }
    }));
    if (window.Realtime && typeof window.Realtime.emit === 'function') {
      window.Realtime.emit('request:refetch', { entities: ['inventory'] });
    }
    if (typeof showToast === 'function') showToast('Đã báo kho: ' + name + ' (tồn ' + stock + ')', 'success');
    else if (window.Drv && typeof window.Drv.toast === 'function') {
      window.Drv.toast('Đã báo kho: ' + name + ' (tồn ' + stock + ')', 'success');
    }
    btn.disabled = true;
    btn.textContent = 'Đã báo';
  } catch (_) {}
};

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
