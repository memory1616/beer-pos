/* Bán hàng. Nạp đúng thứ tự: sales-state.js, sales-core.js, sales-invoice.js, sales-edit.js, sales-pos.js, sales-checkout.js, sales-kegs.js, sales.js. Biến dùng chung là var vì các thẻ script cổ điển không chia sẻ let/const. */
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

// ── Cache POINT-IN-TIME: so lieu KM tai thoi diem cua tung don ──
// Key = saleId. Giu lai ngay (khong TTL ngan) vi snapshot la BAT BIEN
// theo don (mo lai don cu → cung so lieu).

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
    // Có mốc tiếp theo: nêu rõ loại bia cần nhập thêm để tăng thưởng
    var nextLabel = monthlyReward.nextTier || ('Mốc ' + nextThreshold + 'L');
    var accumText2 = 'Vàng ' + yellowVolume + 'L, Đen ' + blackVolume + 'L (Tổng ' + monthlyLiters + 'L)';
    var needText = litersToNext + 'L để đạt ' + nextLabel;
    noteHtml =
      '<div class="promo-note promo-note--volume is-pending">' +
        '<div class="promo-note__title">&#127919; Khuyến mãi Sản lượng Tháng</div>' +
        '<div class="promo-note__row" title="' + escAttr(accumText2) + '"><span>&#128200; Tích lũy</span><span>Vàng <strong>' + yellowVolume + 'L</strong>, Đen <strong>' + blackVolume + 'L</strong> (Tổng ' + monthlyLiters + 'L)</span></div>' +
        '<div class="promo-note__row" title="' + escAttr(needText) + '"><span>&#127919; Cần thêm</span><span><strong>' + escAttr(litersToNext + 'L') + '</strong> để đạt <strong>' + escAttr(nextLabel) + '</strong></span></div>' +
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
