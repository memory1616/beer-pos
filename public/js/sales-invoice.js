/* Bán hàng. Nạp đúng thứ tự: sales-state.js, sales-core.js, sales-invoice.js, sales-edit.js, sales-pos.js, sales-checkout.js, sales-kegs.js, sales.js. Biến dùng chung là var vì các thẻ script cổ điển không chia sẻ let/const. */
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
