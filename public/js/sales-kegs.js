/* Bán hàng. Nạp đúng thứ tự: sales-state.js, sales-core.js, sales-invoice.js, sales-edit.js, sales-pos.js, sales-checkout.js, sales-kegs.js, sales.js. Biến dùng chung là var vì các thẻ script cổ điển không chia sẻ let/const. */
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
