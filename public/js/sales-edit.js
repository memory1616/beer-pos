/* Bán hàng. Nạp đúng thứ tự: sales-state.js, sales-core.js, sales-invoice.js, sales-edit.js, sales-pos.js, sales-checkout.js, sales-kegs.js, sales.js. Biến dùng chung là var vì các thẻ script cổ điển không chia sẻ let/const. */
// MODAL SỬA ĐƠN — state riêng, KHÔNG đụng saleState của trang bán hàng
// ============================================================
// Lý do tách state: trang bán hàng có thể đang bán 1 đơn dở. Nếu modal sửa
// dùng chung `saleState`, người dùng gõ nhầm vào ô phía sau → mất đơn dở,
// hoặc bấm "BÁN HÀNG" → tạo đơn mới thay vì sửa đơn cũ.

var _editPromoSeq = 0;
var _editPromoTimer = null;

/**
 * Xem trước thay đổi khuyến mãi khi sửa đơn (CHỈ ĐỌC).
 * Gọi server dùng CHUNG RewardEngine + mergeImmediateGifts với PUT /api/sales/:id
 * để hiển thị đúng dòng thưởng khác loại bia / tổng tiền mới TRƯỚC khi bấm Lưu.
 * Debounce 180ms + sequence number để bỏ phản hồi cũ.
 */
async function refreshEditPromoPreview() {
  var st = _editModalState;
  var el = document.getElementById('saleEditPromoPreview');
  if (!st || !el) return;
  if (_editPromoTimer) clearTimeout(_editPromoTimer);
  var seq = ++_editPromoSeq;

  if (st.locked) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }

  _editPromoTimer = setTimeout(async function () {
    var cur = _editModalState;
    if (!cur || cur.saleId !== st.saleId || seq !== _editPromoSeq) return;
    try {
      var res = await fetch('/api/health-reports/sale-edit-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          saleId: cur.saleId,
          customerId: cur.customerId || null,
          items: cur.items.filter(function (it) { return it.qty > 0; }).map(function (it) {
            return { productId: it.productId, quantity: it.qty, price: it.price };
          })
        })
      });
      var data = await res.json().catch(function () { return null; });
      if (!res.ok || !data || !data.success || seq !== _editPromoSeq || !_editModalState) {
        el.classList.add('hidden');
        el.innerHTML = '';
        return;
      }
      var b = data.before || {};
      var a = data.after || {};
      var oldLines = b.rewardLines || [];
      var newLines = a.rewardLines || [];
      var changed = data.giftTypeChanged ||
        oldLines.length !== newLines.length ||
        Number(b.total || 0) !== Number(a.total || 0);
      if (data.locked) {
        el.classList.remove('hidden');
        el.innerHTML = '<div class="sale-edit-promo__title">Đơn đã gắn thưởng — không thể sửa</div>' +
          '<div class="sale-edit-promo__row">' + escHtml(data.lockReason || '') + '</div>';
        return;
      }
      if (!changed && !newLines.length) {
        el.classList.add('hidden');
        el.innerHTML = '';
        return;
      }
      function lineText(lines) {
        if (!lines.length) return 'Không có';
        return lines.map(function (l) {
          return escHtml(l.productName || ('SP #' + l.productId)) + ': <strong class="ds-num">' +
            (Number(l.rewardQuantity) || 0) + 'L</strong>';
        }).join(' + ');
      }
      el.classList.remove('hidden');
      el.innerHTML =
        '<div class="sale-edit-promo__title">Xem trước khuyến mãi sau khi lưu' +
          (data.giftTypeChanged ? ' <span class="sale-edit-promo__flag">Đổi loại bia thưởng</span>' : '') +
        '</div>' +
        '<div class="sale-edit-promo__row"><span>Trước</span><span>' + lineText(oldLines) +
          ' · Tổng <strong class="ds-num">' + formatVND(b.total || 0) + '</strong></span></div>' +
        '<div class="sale-edit-promo__row"><span>Sau</span><span>' + lineText(newLines) +
          ' · Tổng <strong class="ds-num">' + formatVND(a.total || 0) + '</strong></span></div>' +
        '<div class="sale-edit-promo__note">Chỉ xem trước — chưa ghi dữ liệu.</div>';
    } catch (e) { /* không chặn use flow nếu preview lỗi */ }
  }, 180);
}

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

  refreshEditPromoPreview();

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
  refreshEditPromoPreview();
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
  var promoEl = document.getElementById('saleEditPromoPreview');
  if (promoEl) { promoEl.classList.add('hidden'); promoEl.innerHTML = ''; }
  _editPromoSeq++;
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
  refreshEditPromoPreview();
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
