// Customers Page JavaScript — Performance Optimized
// filterCustomers already has 200ms debounce (line ~210).
// PERFORMANCE: add patchUpdateCustomer() for in-place DOM updates (no full re-render).
// PERFORMANCE: use CSS contain + will-change on customer list container.

function openModal(id) {
  var m = document.getElementById(id);
  if (m) { m.classList.remove('hidden'); }
}

function patchCustomerRow(customer) {
  const card = document.querySelector(`[data-customer-id="${customer.id}"]`);
  if (!card) return;
  const nameEl  = card.querySelector('.cust-row-title');
  const kegEl   = card.querySelector('.cust-keg b');
  const phoneEl = card.querySelector('.cust-row-meta span:first-child');
  if (nameEl)  nameEl.textContent  = customer.name;
  if (kegEl)   kegEl.textContent   = customer.keg_balance || 0;
  if (phoneEl) {
    phoneEl.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-phone"></use></svg> ' +
      escapeHtml(customer.phone || 'Chưa có SĐT');
  }

  // Các số liệu còn lại (công nợ, doanh thu, KPI, tủ, địa chỉ…) có thể đã đổi
  // sau khi sửa → vẽ lại toàn bộ dòng để không bị lệch.
  // ⚠️ `customer` có thể là object MỘT PHẦN (kết quả PATCH) → phải gộp với
  // bản ghi đầy đủ trong `customers`, nếu không các field khác sẽ bị xoá trắng.
  const full = (typeof customers !== 'undefined' && Array.isArray(customers))
    ? customers.find(function (c) { return String(c.id) === String(customer.id); })
    : null;
  const merged = full ? Object.assign({}, full, customer) : customer;

  const fresh = renderCustomerCard(merged);
  const tmp = document.createElement('div');
  tmp.innerHTML = fresh;
  const next = tmp.firstElementChild;
  if (!next) return;
  card.replaceWith(next);
}

const _custCardMap = new Map(); // id → DOM element

// ========== KHU VỰC KHÁCH HÀNG ==========
// Danh mục khu vực được load từ API (single source of truth: bảng business_regions).
let businessRegions = [];
let _regionsLoaded = false;

/** Load danh mục khu vực (cache 1 lần / phiên). */
async function loadBusinessRegions(force) {
  if (_regionsLoaded && !force) return businessRegions;
  try {
    var res = await fetch('/api/regions', { cache: 'no-store' });
    var data = await res.json();
    if (data && data.success && Array.isArray(data.regions)) {
      businessRegions = data.regions;
      _regionsLoaded = true;
    }
  } catch (e) {
    console.error('loadBusinessRegions error:', e);
  }
  return businessRegions;
}

/** Render options cho một <select> khu vực. */
function renderRegionOptions(selectEl, selectedId) {
  if (!selectEl) return;
  var opts = '<option value="">-- Chọn khu vực --</option>';
  businessRegions.forEach(function (r) {
    opts += '<option value="' + r.id + '"' +
      (String(selectedId) === String(r.id) ? ' selected' : '') + '>' +
      escapeHtml(r.name) + '</option>';
  });
  selectEl.innerHTML = opts;
}

/** escapeHtml — tránh XSS khi chèn tên khu vực. */
function escapeHtml(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

/**
 * Gắn ô tìm kiếm nhanh cho <select> khu vực.
 * Lọc danh sách option theo tên (không phân biệt hoa thường / dấu).
 */
function attachRegionQuickSearch(searchEl, selectEl) {
  if (!searchEl || !selectEl) return;
  if (searchEl.dataset.bound === '1') return;
  searchEl.dataset.bound = '1';
  var selectedValue = selectEl.value;

  searchEl.addEventListener('input', function () {
    var q = (searchEl.value || '').trim().toLowerCase();
    var plain = q.normalize ? q.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : q;

    // Lưu lại option gốc (chỉ 1 lần)
    if (!selectEl.dataset.allOptions) {
      selectEl.dataset.allOptions = selectEl.innerHTML;
    }
    if (!q) {
      selectEl.innerHTML = selectEl.dataset.allOptions;
      if (selectedValue) selectEl.value = selectedValue;
      return;
    }
    var matched = businessRegions.filter(function (r) {
      var name = String(r.name).toLowerCase();
      var plainName = name.normalize ? name.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : name;
      return name.indexOf(q) !== -1 || plainName.indexOf(plain) !== -1;
    });
    var opts = '<option value="">-- Chọn khu vực --</option>';
    matched.forEach(function (r) {
      opts += '<option value="' + r.id + '"' +
        (String(selectedValue) === String(r.id) ? ' selected' : '') + '>' +
        escapeHtml(r.name) + '</option>';
    });
    selectEl.innerHTML = opts;
  });
}

// ========== PHONE UTILITY ==========
// Normalize all phone formats to 0xxxxxxxxx
const Phone = {
  normalize(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let digits = raw.replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('84')) {
      digits = '0' + digits.slice(2);
    } else if (digits.length === 12 && digits.startsWith('84')) {
      digits = '0' + digits.slice(2);
    }
    return digits;
  },
  format(normalized) {
    if (!normalized || normalized.length < 9) return normalized || '';
    const p = normalized.replace(/\D/g, '');
    if (p.length === 10) {
      return p.slice(0, 4) + ' ' + p.slice(4, 7) + ' ' + p.slice(7);
    }
    return normalized;
  },
  isValid(normalized) {
    const p = normalized || '';
    return /^0\d{9}$/.test(p);
  },
  findDuplicate(normalized) {
    if (!normalized || !Phone.isValid(normalized)) return null;
    const allCustomers = [...customers, ...archivedCustomers];
    const found = allCustomers.find(c => c.phone && Phone.normalize(c.phone) === normalized);
    return found ? found.name : null;
  },
  getDisplayValue(inputEl) {
    return Phone.format(Phone.normalize(inputEl.value));
  }
};

// ========== STEPPER ==========
function setupSteppers() {
  document.querySelectorAll('[data-action="increment"], [data-action="decrement"]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.target;
      const target = document.getElementById(targetId);
      if (!target) return;
      const min = parseInt(target.min) || 0;
      const max = parseInt(target.max) || Infinity;
      let val = parseInt(target.value) || 0;
      val += btn.dataset.action === 'increment' ? 1 : -1;
      val = Math.max(min, Math.min(max, val));
      target.value = val;
      target.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
}

// ========== KEYBOARD FLOW ==========
function setupKeyboardFlow() {
  const modal = document.getElementById('addModal');
  if (!modal) return;
  modal.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const target = e.target;
    if (target.tagName === 'BUTTON' || target.tagName === 'TEXTAREA' || target.type === 'submit' || target.type === 'checkbox') return;
    if (e.shiftKey) { e.preventDefault(); focusPreviousField(target); return; }
    e.preventDefault();
    focusNextField(target);
  });
}

function focusNextField(current) {
  const fields = getFormFields('addForm');
  const idx = fields.indexOf(current);
  if (idx >= 0 && idx < fields.length - 1) {
    const next = fields[idx + 1];
    next.focus();
    if (next.select) next.select();
  } else {
    submitAddForm();
  }
}

function focusPreviousField(current) {
  const fields = getFormFields('addForm');
  const idx = fields.indexOf(current);
  if (idx > 0) {
    const prev = fields[idx - 1];
    prev.focus();
    if (prev.select) prev.select();
  }
}

function getFormFields(formId) {
  const form = document.getElementById(formId);
  if (!form) return [];
  return Array.from(form.querySelectorAll(
    'input[data-field], select[data-field], textarea[data-field]'
  )).filter(el => !el.disabled && !el.closest('.hidden'));
}

// ========== PHONE DUPLICATE CHECK (debounced) ==========
let phoneCheckTimer = null;

function schedulePhoneCheck() {
  clearTimeout(phoneCheckTimer);
  const input = document.getElementById('addPhone');
  if (!input) return;
  phoneCheckTimer = setTimeout(() => {
    const raw = input.value || '';
    const normalized = Phone.normalize(raw);
    if (normalized.length >= 9) {
      const dupName = Phone.findDuplicate(normalized);
      const warningEl = document.getElementById('addPhoneWarning');
      const dupNameEl = document.getElementById('addPhoneDupName');
      if (dupName && !warningEl.classList.contains('shown')) {
        warningEl.classList.remove('hidden');
        warningEl.classList.add('shown');
        if (dupNameEl) dupNameEl.textContent = '→ ' + dupName;
        input.dataset.duplicateCustomer = dupName;
        input.style.borderColor = 'var(--color-warning)';
        input.style.boxShadow = '0 0 0 3px rgba(249,115,22,0.15)';
      } else if (!dupName) {
        clearPhoneWarning();
      }
    } else {
      clearPhoneWarning();
    }
  }, 600);
}

function clearPhoneWarning() {
  const warningEl = document.getElementById('addPhoneWarning');
  const input = document.getElementById('addPhone');
  if (warningEl) { warningEl.classList.add('hidden'); warningEl.classList.remove('shown'); }
  if (input) {
    delete input.dataset.duplicateCustomer;
    input.style.borderColor = '';
    input.style.boxShadow = '';
  }
}

// ========== FORM VALIDATION ==========
function validateAddForm() {
  var nameEl = document.getElementById('addName');
  var phoneEl = document.getElementById('addPhone');
  var name = nameEl ? nameEl.value.trim() : '';
  var phone = phoneEl ? phoneEl.value.trim() : '';
  if (!name) {
    showToast('Vui lòng nhập tên khách hàng', 'error');
    if (nameEl) nameEl.focus();
    return null;
  }
  if (phone) {
    var normalized = Phone.normalize(phone);
    if (!Phone.isValid(normalized)) {
      showToast('Số điện thoại không hợp lệ (cần 10 số, bắt đầu 0)', 'error');
      if (phoneEl) phoneEl.focus();
      return null;
    }
  }
  // Khu vực khách hàng — BẮT BUỘC
  var regionEl = document.getElementById('addRegionId');
  var regionId = regionEl ? regionEl.value : '';
  if (!regionId) {
    showToast('Vui lòng chọn Khu vực khách hàng', 'error');
    if (regionEl) regionEl.focus();
    return null;
  }
  return { name, phone: Phone.normalize(phone) || null, region_id: parseInt(regionId, 10) };
}

// ========== SUBMIT ADD FORM ==========
async function submitAddForm() {
  clearTimeout(phoneCheckTimer);
  const validation = validateAddForm();
  if (!validation) return;

  const name = validation.name;
  const phone = validation.phone;
  const addPhoneInput = document.getElementById('addPhone');
  const existingCustomer = addPhoneInput ? addPhoneInput.dataset.duplicateCustomer : null;

  if (existingCustomer && phone) {
    if (!confirm('SĐT đã tồn tại: "' + existingCustomer + '"\n\nBạn muốn cập nhật khách này thay vì tạo mới?')) {
      return;
    }
  }

  var data = { name: name, phone: phone };
  if (validation.region_id) data.region_id = validation.region_id;
  var addDepositEl = document.getElementById('addDeposit');
  var addHorizontalFridgeEl = document.getElementById('addHorizontalFridge');
  var addVerticalFridgeEl = document.getElementById('addVerticalFridge');
  var addSalesIdEl = document.getElementById('addSalesId');
  data.deposit = parseFormattedNumber(addDepositEl ? addDepositEl.value : '0');
  data.horizontal_fridge = parseInt(addHorizontalFridgeEl ? addHorizontalFridgeEl.value : '0') || 0;
  data.vertical_fridge = parseInt(addVerticalFridgeEl ? addVerticalFridgeEl.value : '0') || 0;
  data.sales_id = addSalesIdEl && addSalesIdEl.value ? parseInt(addSalesIdEl.value) : null;

  var addAddressEl = document.getElementById('addAddress');
  var addLatEl = document.getElementById('addLat');
  var addLngEl = document.getElementById('addLng');
  var addAddress = addAddressEl ? addAddressEl.value.trim() : '';
  var addLat = addLatEl ? parseFloat(String(addLatEl.value).replace(',', '.')) : NaN;
  var addLng = addLngEl ? parseFloat(String(addLngEl.value).replace(',', '.')) : NaN;
  if (addAddress) data.address = addAddress;
  if (Number.isFinite(addLat) && addLat >= -90 && addLat <= 90) data.lat = addLat;
  if (Number.isFinite(addLng) && addLng >= -180 && addLng <= 180) data.lng = addLng;
  if ((addLatEl && addLatEl.value.trim()) || (addLngEl && addLngEl.value.trim())) {
    if (!Number.isFinite(addLat) || !Number.isFinite(addLng)) {
      showToast('Vĩ độ/kinh độ không hợp lệ', 'error');
      return;
    }
  }

  const prices = {};
  document.querySelectorAll('#addPriceList input[data-product]').forEach(input => {
    const raw = input.value.replace(/,/g, '');
    const price = parseFloat(raw);
    if (!isNaN(price) && price > 0) prices[input.dataset.product] = price;
  });
  if (Object.keys(prices).length > 0) data.prices = prices;

  const btn = document.querySelector('[onclick="submitAddForm()"]');
  var btnState = btn ? setButtonLoading(btn) : null;

  try {
    var res = await fetch('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      cache: 'no-store'
    });
    var result;
    try { result = await res.json(); } catch (_) { result = {}; }
    if (!res.ok) throw new Error(result.error || 'Thêm khách hàng thất bại');
    showToast('Đã thêm khách hàng', 'success');
    hideModal('addModal');
    resetAddForm();
    await loadPageData(currentTab);
  } catch (err) {
    // silenced
    showToast('Lỗi khi thêm khách hàng', 'error');
  } finally {
    if (btnState) restoreButtonLoading(btnState);
  }
}

function resetAddForm() {
  var nameEl = document.getElementById('addName');
  var phoneEl = document.getElementById('addPhone');
  var depositEl = document.getElementById('addDeposit');
  var hfEl = document.getElementById('addHorizontalFridge');
  var vfEl = document.getElementById('addVerticalFridge');
  var salesEl = document.getElementById('addSalesId');
  if (nameEl) nameEl.value = '';
  if (phoneEl) phoneEl.value = '';
  if (depositEl) {
    depositEl.value = '0';
    formatNumberInput(depositEl, true);
  }
  if (hfEl) hfEl.value = 0;
  if (vfEl) vfEl.value = 0;
  if (salesEl) salesEl.value = '';
  var regionEl = document.getElementById('addRegionId');
  if (regionEl) regionEl.value = '';
  var regionSearch = document.getElementById('addRegionSearch');
  if (regionSearch) regionSearch.value = '';
  clearPhoneWarning();
  var pf = document.getElementById('addPriceFields');
  if (pf && !pf.classList.contains('hidden')) pf.classList.add('hidden');
  var tb = document.getElementById('togglePriceBtnWrapper');
  if (tb) {
    tb.classList.remove('is-open');
    tb.setAttribute('aria-expanded', 'false');
  }
  addProductsLoaded = false;
  var addAddressEl = document.getElementById('addAddress');
  if (addAddressEl) addAddressEl.value = '';
  var addLatEl = document.getElementById('addLat');
  if (addLatEl) addLatEl.value = '';
  var addLngEl = document.getElementById('addLng');
  if (addLngEl) addLngEl.value = '';
  var addGpsStatusEl = document.getElementById('addGpsStatus');
  if (addGpsStatusEl) addGpsStatusEl.textContent = '';
}

// Lấy GPS cho form Thêm khách hàng: điền toạ độ + tự tra địa chỉ qua
// /api/geocode/reverse (giống modal Cập nhật vị trí sẵn có).
function getAddGPSLocation() {
  var statusEl = document.getElementById('addGpsStatus');
  var addressEl = document.getElementById('addAddress');
  var latEl = document.getElementById('addLat');
  var lngEl = document.getElementById('addLng');
  if (!navigator.geolocation) {
    if (statusEl) statusEl.textContent = 'Trình duyệt không hỗ trợ lấy vị trí — vui lòng nhập tay.';
    return;
  }
  if (statusEl) statusEl.textContent = 'Đang lấy vị trí GPS…';
  navigator.geolocation.getCurrentPosition(async function (position) {
    var lat = position.coords.latitude;
    var lng = position.coords.longitude;
    if (latEl) latEl.value = lat.toFixed(6);
    if (lngEl) lngEl.value = lng.toFixed(6);
    if (statusEl) statusEl.textContent = 'Đã lấy GPS: ' + lat.toFixed(5) + ', ' + lng.toFixed(5) + ' — đang tra địa chỉ…';
    try {
      var res = await fetch('/api/geocode/reverse?lat=' + lat + '&lng=' + lng);
      var data = await res.json();
      if (data.success && data.address) {
        if (addressEl && !addressEl.value.trim()) addressEl.value = data.address;
        if (statusEl) statusEl.textContent = '✓ Đã điền địa chỉ từ GPS';
      } else if (statusEl) {
        statusEl.textContent = 'Đã lấy toạ độ — chưa tra được địa chỉ, nhập tay giúp nhé';
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = 'Đã lấy toạ độ — chưa tra được địa chỉ, nhập tay giúp nhé';
    }
  }, function () {
    if (statusEl) statusEl.textContent = 'Không lấy được vị trí GPS — vui lòng nhập tay hoặc thử lại.';
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
}

// Load danh sách sales cho dropdown
async function loadSalesList() {
  var salesEl = document.getElementById('addSalesId');
  if (!salesEl) return;
  try {
    var res = await fetch('/api/sales-staff');
    var data = await res.json();
    if (data.success && data.data) {
      var options = '<option value="">-- Không gán sales --</option>';
      data.data.forEach(function(s) {
        options += '<option value="' + s.id + '">' + s.name + '</option>';
      });
      salesEl.innerHTML = options;
    }
  } catch (e) { console.error('loadSalesList error:', e); }
}

// Mở modal thêm khách hàng
async function openAddCustomerModal() {
  showModal('addModal');
  loadSalesList();
  await loadBusinessRegions();
  renderRegionOptions(document.getElementById('addRegionId'), '');
  attachRegionQuickSearch(
    document.getElementById('addRegionSearch'),
    document.getElementById('addRegionId')
  );
}

function formatVND(amount) {
  if (amount === null || amount === undefined || amount === '') return '0 đ';
  const num = Number(amount);
  if (isNaN(num)) return '0 đ';
  return new Intl.NumberFormat('vi-VN').format(num) + ' đ';
}

/**
 * Rút gọn số tiền cho cột số liệu hẹp: 78.400.000 → "78,4tr".
 * Giữ đơn vị ngắn gọn để cột không đẩy tên khách bị thu hẹp.
 */
function formatVNDCompact(amount) {
  var num = Number(amount) || 0;
  if (Math.abs(num) >= 1000000000) {
    return (num / 1000000000).toFixed(1).replace('.', ',') + 't';
  }
  if (Math.abs(num) >= 1000000) {
    return (num / 1000000).toFixed(1).replace('.', ',') + 'tr';
  }
  if (Math.abs(num) >= 1000) {
    return Math.round(num / 1000) + 'k';
  }
  return String(num);
}

/** Chữ cái đầu của tên — giúp quét danh sách bằng mắt. */
function initialOf(name) {
  var s = String(name || '').trim();
  if (!s) return '?';
  // Lấy chữ cái đầu của từ đầu tiên, bỏ qua các tiền tố danh xưng.
  var words = s.split(/\s+/).filter(function (w) {
    return w && !/^(lê|le|trần|tran|phạm|pham|nguyễn|nguyen|võ|vo|đặng|dang|bùi|bui|đỗ|do|hoàng|hoang|hồ|hô|ngô|ngo|dương|duong|ly|nguyễn|phí|phi)\.?$/i.test(w);
  });
  var pick = words.length ? words[0] : s;
  return pick.charAt(0).toUpperCase() || '?';
}

/** Dòng trạng thái: chấm + mốc so sánh (chừa chỗ cho 1 câu ngắn). */
function statusOf(c) {
  if (currentTab !== 'active') return { dot: '', note: '' };

  var days = c.days_since_last_order;
  var hasDays = days !== null && days !== undefined && days !== '';

  if (!hasDays) {
    return { dot: 'cust-dot--warning', note: 'chưa có đơn' };
  }
  if (days >= 7) {
    return { dot: 'cust-dot--danger', note: days + ' ngày chưa mua' };
  }

  // ⚠️ KHÔNG dùng `daily_avg` — trường này không tồn tại trong API/DB.
  // Trạng thái "chậm hơn nhịp" được tính từ thanh KPI (đã mua vs mốc tháng).
  var kpi = kpiOf(c);
  if (kpi && kpi.rawPct < 70) {
    return { dot: 'cust-dot--warning', note: 'chậm hơn nhịp' };
  }
  return { dot: 'cust-dot--success', note: days + ' ngày trước' };
}

/* ── Kỳ vọng doanh số (KPI) ──────────────────────────────────────────────
   Mô hình TUYỆT ĐỐI: đã mua trong tháng / mốc tháng.
   → 100% = đã đạt mốc tháng. Thanh đầy = đạt mốc.
   (Không dùng "môc theo thời gian" vì khách mua gộp cả tháng trong vài
   ngày đầu → % theo ngày luôn vượt 500%, mất tác dụng phân biệt.)

   Nguồn số liệu:
     - customers.monthly_purchased_liters : sản lượng đã mua trong tháng
     - avg_liters_3m                     : TB 3 tháng có phát sinh (backend tính)
     - customers.monthly_expected        : mốc riêng do admin đặt (ưu tiên cao nhất)
     - settings.monthly_expected         : mốc chung hệ thống (cuối cùng) */

/**
 * Mốc kỳ vọng THÁNG của 1 khách (bình/tháng), null nếu không xác định.
 * Ưu tiên: mốc riêng → TB 3 tháng → mốc chung hệ thống.
 */
function monthlyTargetOf(c) {
  var own = Number(c.monthly_expected);
  if (own > 0) return own;

  var avg3 = Number(c.avg_liters_3m);
  if (avg3 > 0) return Math.max(50, Math.round(avg3 / 10) * 10);

  var shared = (typeof window !== 'undefined' && window.__CUST_EXPECTED__) || 0;
  if (Number(shared) > 0) return Number(shared);

  return null;
}

/**
 * Thanh kỳ vọng: đã mua / mốc tháng.
 * Trả về null nếu không có đủ dữ liệu để vẽ.
 */
function kpiOf(c) {
  if (currentTab !== 'active') return null;
  if (c.exclude_expected) return null; // khách được miễn KPI

  var target = monthlyTargetOf(c);
  if (!target) return null;

  var bought = Number(c.monthly_purchased_liters) || 0;
  var pct = Math.round((bought / target) * 100);
  var state = pct >= 100 ? 'done' : pct >= 70 ? 'near' : 'behind';

  return {
    bought: bought,
    target: target,
    pct: Math.min(100, Math.max(0, pct)),
    rawPct: pct,
    state: state,
    // Còn thiếu bao nhiêu để đạt mốc
    gap: Math.max(0, target - bought)
  };
}

/**
 * So sánh sản lượng THÁNG NÀY vs THÁNG TRƯỚC (đơn vị: bình).
 *
 * Dùng `liters_this_month` / `liters_last_month` từ `customer_monthly_stats`.
 * Trả null khi thiếu dữ liệu tháng trước (không có bản ghi = chưa từng mua,
 * hoặc dữ liệu chưa được tạo) — lúc đó hiển thị "mới" thay vì % sai.
 */
function momOf(c) {
  if (currentTab !== 'active') return null;

  var cur = Number(c.liters_this_month);
  var prev = Number(c.liters_last_month);

  // Không có bản ghi tháng trước (NULL) → chưa có mốc so sánh.
  if (c.liters_last_month === null || c.liters_last_month === undefined) return null;

  var diff = cur - prev;
  var state;
  if (prev === 0 && cur === 0) state = 'flat';
  else if (diff > 0) state = 'up';
  else if (diff < 0) state = 'down';
  else state = 'flat';

  // % chỉ có nghĩa khi mốc cũ > 0. Mốc cũ = 0 và hiện tại > 0 → "mới".
  var pct = prev > 0 ? Math.round((diff / prev) * 100) : null;

  return {
    cur: cur,
    prev: prev,
    diff: diff,
    pct: pct,
    state: state,
    isNew: prev === 0 && cur > 0,
    // Cả 2 tháng đều không mua → không có gì để so sánh, hiện "—".
    isIdle: prev === 0 && cur === 0
  };
}

/** Nhãn hạng thưởng đã đạt (300L→20L, 500L→40L). */
function rewardLabelOf(c) {
  var tier = String(c.reward_tier || '').toUpperCase();
  if (!tier || tier === 'NONE') return null;
  var m = tier.match(/BONUS_(\d+)L/);
  return m ? 'Tặng ' + m[1] + 'L' : null;
}

/** Render 1 dòng khách hàng. */
function renderCustomerCard(c) {
  const hFridge = c.horizontal_fridge || 0;
  const vFridge = c.vertical_fridge || 0;
  const st = statusOf(c);
  const kpi = kpiOf(c);

  const nameArg = String(c.name).replace(/'/g, "\\'");
  const phoneArg = String(c.phone || '').replace(/'/g, "\\'");

  // ── Dòng 2: thông tin phụ + số liệu kinh doanh ──
  const metaParts = [];

  metaParts.push(
    '<span title="Điện thoại"><svg class="ico" aria-hidden="true"><use href="#i-phone"></use></svg>' +
    escapeHtml(c.phone || 'Chưa có SĐT') + '</span>'
  );

  if (c.region_name) {
    metaParts.push(
      '<span title="Khu vực"><svg class="ico" aria-hidden="true"><use href="#i-map"></use></svg>' +
      escapeHtml(c.region_name) + '</span>'
    );
  }

  if (c.address) {
    metaParts.push(
      '<span class="cust-meta-wide" title="Địa chỉ"><svg class="ico" aria-hidden="true"><use href="#i-pin"></use></svg>' +
      escapeHtml(c.address) + '</span>'
    );
  }

  if (hFridge || vFridge) {
    metaParts.push(
      '<span title="Tủ lạnh: ' + hFridge + ' tủ nằm, ' + vFridge + ' tủ đứng">' +
      '<svg class="ico" aria-hidden="true"><use href="#i-cold"></use></svg>' +
      hFridge + '/' + vFridge + ' tủ</span>'
    );
  }

  if (Number(c.deposit) > 0) {
    metaParts.push(
      '<span title="Tiền đặt cọc"><svg class="ico" aria-hidden="true"><use href="#i-money"></use></svg>' +
      formatVND(Number(c.deposit)) + '</span>'
    );
  }

  const rewardLabel = rewardLabelOf(c);
  if (rewardLabel) {
    metaParts.push(
      '<span class="cust-meta-tier" title="Hạng thưởng doanh số tháng này">' +
      '<svg class="ico" aria-hidden="true"><use href="#i-medal"></use></svg>' +
      escapeHtml(rewardLabel) + '</span>'
    );
  }

  // Sản lượng trung bình
  if (Number(c.monthly_liters) > 0) {
    metaParts.push(
      '<span title="Sản lượng trung bình"><svg class="ico" aria-hidden="true"><use href="#i-trend-up"></use></svg>' +
      c.monthly_liters + ' bình/th</span>'
    );
  }

  // ── Toàn bộ thông tin phụ ──
  // `.cust-row-meta` có flex-wrap nên hiển thị đủ không làm vỡ bố cục —
  // người dùng cần nhìn thấy hết thông tin, không phải đoán số "+N".
  const metaVisible = metaParts;

  // ── Số liệu kinh doanh (vùng số bên phải) ──
  const debt = Number(c.debt) || 0;
  const metrics = [];

  if (debt > 0) {
    metrics.push(
      '<span class="cust-metric cust-metric--debt" title="Công nợ đang nợ: ' + formatVND(debt) + '">' +
      '<svg class="ico" aria-hidden="true"><use href="#i-wallet"></use></svg>' +
      formatVNDCompact(debt) + '</span>'
    );
  }

  const totalRevenue = Number(c.total_revenue) || 0;
  if (totalRevenue > 0) {
    metrics.push(
      '<span class="cust-metric" title="Tổng doanh thu từ trước đến nay: ' + formatVND(totalRevenue) + '">' +
      '<svg class="ico" aria-hidden="true"><use href="#i-chart"></use></svg>' +
      formatVNDCompact(totalRevenue) + '</span>'
    );
  }

  const menuItems = currentTab === 'active' ? `
      <button type="button" onclick="editCustomer(${c.id}, '${nameArg}', '${phoneArg}', ${c.deposit}); closeCustomerMenu();">
        <svg class="ico" aria-hidden="true"><use href="#i-edit"></use></svg> Sửa thông tin
      </button>
      <button type="button" onclick="getLocation(${c.id}); closeCustomerMenu();">
        <svg class="ico" aria-hidden="true"><use href="#i-pin"></use></svg> Vị trí GPS
      </button>
      <button type="button" onclick="showPriceModal(${c.id}, '${nameArg}'); closeCustomerMenu();">
        <svg class="ico" aria-hidden="true"><use href="#i-money"></use></svg> Bảng giá riêng
      </button>
      <button type="button" onclick='editKegBalance(${c.id}, ${c.keg_balance || 0}, ${JSON.stringify(c.name)}); closeCustomerMenu();'>
        <svg class="ico" aria-hidden="true"><use href="#i-keg"></use></svg> Sửa số vỏ
      </button>
      <button type="button" onclick="archiveCustomer(${c.id}); closeCustomerMenu();">
        <svg class="ico" aria-hidden="true"><use href="#i-box"></use></svg> Lưu trữ
      </button>
      <button type="button" class="is-danger" onclick="deleteCustomer(${c.id}); closeCustomerMenu();">
        <svg class="ico" aria-hidden="true"><use href="#i-trash"></use></svg> Xóa
      </button>
    ` : `
      <button type="button" onclick="unarchiveCustomer(${c.id}); closeCustomerMenu();">
        <svg class="ico" aria-hidden="true"><use href="#i-upload"></use></svg> Khôi phục
      </button>
      <button type="button" class="is-danger" onclick="deleteCustomer(${c.id}); closeCustomerMenu();">
        <svg class="ico" aria-hidden="true"><use href="#i-trash"></use></svg> Xóa
      </button>
    `;

  // ── Thanh kỳ vọng (KPI) — đã mua / mốc tháng ──
  const kpiTitle = kpi
    ? 'Kỳ vọng doanh số tháng này:\n' +
      'Đã mua ' + kpi.bought + '/' + kpi.target + ' bình (' + kpi.rawPct + '%)\n' +
      (kpi.gap > 0 ? 'Còn thiếu ' + kpi.gap + ' bình để đạt mốc' : 'Đã đạt mốc')
    : '';
  const kpiHtml = kpi ? `
        <div class="cust-kpi cust-kpi--${kpi.state}" title="${escapeHtml(kpiTitle)}">
          <div class="cust-kpi-head">
            <svg class="ico" aria-hidden="true"><use href="#i-target"></use></svg>
            <span class="cust-kpi-label">${kpi.bought}/${kpi.target}</span>
            <span class="cust-kpi-pct">${kpi.rawPct}%</span>
          </div>
          <div class="cust-kpi-bar"><span style="width:${kpi.pct}%"></span></div>
        </div>` : '';

  // ── So sánh tháng này vs tháng trước ──
  // Vẽ bên cạnh thanh KPI: mũi tên + % (hoặc "mới" khi tháng trước = 0).
  const mom = momOf(c);
  let momHtml = '';
  if (mom) {
    const momTitle =
      'Sản lượng tháng này so với tháng trước:\n' +
      'Tháng này: ' + mom.cur + ' bình\n' +
      'Tháng trước: ' + mom.prev + ' bình\n' +
      (mom.isIdle
        ? 'Cả 2 tháng đều không có sản lượng'
        : mom.isNew
          ? 'Khách mới — tháng trước chưa có sản lượng'
          : 'Chênh lệch: ' + (mom.diff > 0 ? '+' : '') + mom.diff + ' bình' +
            (mom.pct !== null ? ' (' + (mom.pct > 0 ? '+' : '') + mom.pct + '%)' : ''));

    const momText = mom.isIdle
      ? '—'
      : mom.isNew
        ? 'Mới'
        : (mom.diff > 0 ? '+' : mom.diff < 0 ? '−' : '') +
          (mom.pct !== null ? Math.abs(mom.pct) + '%' : Math.abs(mom.diff) + ' bình');

    const momIcon = mom.isIdle
      ? 'i-minus'
      : mom.isNew ? 'i-sparkle' : mom.diff > 0 ? 'i-trend-up' : mom.diff < 0 ? 'i-trend-down' : 'i-minus';

    momHtml = `
        <div class="cust-mom cust-mom--${mom.state}" title="${escapeHtml(momTitle)}">
          <svg class="ico" aria-hidden="true"><use href="#${momIcon}"></use></svg>
          <span>${momText}</span>
        </div>`;
  }

  // ── Vùng KPI: thanh kỳ vọng + badge so sánh tháng ──
  // Cùng một cột grid (`kpi`) — thanh kỳ vọng bên trên, so sánh tháng bên dưới.
  const kpiCol = (kpiHtml || momHtml)
    ? `<div class="cust-kpi-col">${kpiHtml}${momHtml}</div>`
    : '';

  return `
    <div class="cust-row ${c.archived ? 'is-archived' : ''}" data-customer-id="${c.id}" data-name="${String(c.name).toLowerCase()}">
      <div class="cust-avatar" aria-hidden="true">${initialOf(c.name)}</div>

      <div class="cust-row-main">
        <a href="/customers/${c.id}" class="cust-row-title">${escapeHtml(c.name)}</a>
        ${st.dot ? `<span class="cust-dot ${st.dot}" title="${escapeHtml(st.note || 'Trạng thái mua hàng')}"></span>` : ''}
        ${st.note ? `<span class="cust-row-status">${escapeHtml(st.note)}</span>` : ''}
      </div>

      <div class="cust-row-meta">
        ${metaVisible.join('')}
      </div>

      ${kpiCol}

      <div class="cust-row-metrics">
        ${metrics.join('')}
      </div>

      <div class="cust-row-actions">
        <span class="cust-keg" title="Số vỏ khách đang giữ">
          <svg class="ico" aria-hidden="true"><use href="#i-keg"></use></svg>
          <b>${c.keg_balance || 0}</b><small>vỏ</small>
        </span>
        <button type="button" class="cust-icon-btn" aria-label="Thao tác với ${escapeHtml(c.name)}" onclick="toggleCustomerMenu(this, ${c.id})">
          <svg class="ico" aria-hidden="true"><use href="#i-more"></use></svg>
        </button>
      </div>

      <div class="cust-menu hidden" data-menu-for="${c.id}">
        ${menuItems}
      </div>
    </div>`;
}

/** Mở/đóng menu "…" của một dòng khách. */
function toggleCustomerMenu(btn, customerId) {
  var menu = document.querySelector('.cust-menu[data-menu-for="' + customerId + '"]');
  if (!menu) return;
  var willOpen = menu.classList.contains('hidden');
  closeCustomerMenu();
  if (!willOpen) return;
  menu.classList.remove('hidden');
  // Menu nằm trong .cust-row → đưa ra <body> để không bị cắt bởi overflow.
  document.body.appendChild(menu);
  var rect = btn.getBoundingClientRect();
  var menuRect = menu.getBoundingClientRect();
  var left = Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - 8);
  var top = rect.bottom + 4;
  if (top + menuRect.height > window.innerHeight - 8) {
    top = Math.max(8, rect.top - menuRect.height - 4);
  }
  menu.style.position = 'fixed';
  menu.style.left = Math.max(8, left) + 'px';
  menu.style.top = top + 'px';
}

function closeCustomerMenu() {
  var menus = document.querySelectorAll('.cust-menu:not(.hidden)');
  for (var i = 0; i < menus.length; i++) {
    var m = menus[i];
    m.classList.add('hidden');
    // Trả menu về vị trí gốc trong row để không rò rỉ DOM
    var id = m.getAttribute('data-menu-for');
    var holder = document.querySelector('[data-customer-id="' + id + '"]');
    if (holder && m.parentElement === document.body) {
      holder.appendChild(m);
      m.style.position = '';
      m.style.left = '';
      m.style.top = '';
    }
  }
}

document.addEventListener('click', function (e) {
  var t = e.target;
  if (!t || !t.closest) return;
  // Bấm nút "…" → để toggleCustomerMenu xử lý
  if (t.closest('.cust-icon-btn')) return;
  if (!t.closest('.cust-menu')) closeCustomerMenu();
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') closeCustomerMenu();
});


// Toast notification — dùng token của design system, không animation trượt.
function showToast(message, type = 'success') {
  const existing = document.querySelector('.cust-toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = 'cust-toast';
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const icon = type === 'error' ? 'i-alert' : (type === 'info' ? 'i-info' : 'i-check');
  toast.innerHTML =
    '<svg class="ico" aria-hidden="true"><use href="#' + icon + '"></use></svg>' +
    '<span>' + escapeHtml(message) + '</span>';

  document.body.appendChild(toast);
  setTimeout(function () {
    toast.classList.add('is-out');
    setTimeout(function () { toast.remove(); }, 200);
  }, 3200);
}

// ========== PAGINATION STATE ==========
let customers = [];
let archivedCustomers = [];
let currentTab = 'active';
let products = [];

// Pagination state
let custPagination = {
  page: 1,
  limit: 100,  // Load more for client-side search
  total: 0,
  totalPages: 0
};

// Search debounce
let searchTimeout = null;
let isSearching = false; // Track if we're in search mode

function initCustomersPage(data) {
  if (data.customers) {
    customers = data.customers;
    window.store.customers = customers;
  }
  if (data.archived) archivedCustomers = data.archived;
  if (products.length === 0 && data.products) products = data.products;

  // Bộ lọc khu vực — nạp danh mục khu vực (idempotent, chỉ nạp 1 lần)
  if (typeof initRegionFilter === 'function') initRegionFilter();

  // Update pagination state from API response
  if (data.page !== undefined) {
    custPagination.page = data.page;
    custPagination.limit = data.limit;
    custPagination.total = data.total;
    custPagination.totalPages = data.totalPages;
  }

  updateCount();
  renderCustomers();
  renderPagination();
}

function updateCount() {
  const countEl = document.getElementById('customerCount');
  if (!countEl) return;
  countEl.textContent = custPagination.total;
}

function switchCustomerTab(tab) {
  currentTab = tab;
  custPagination.page = 1; // Reset to first page on tab switch

  var tabActive = document.getElementById('tabActive');
  var tabArchived = document.getElementById('tabArchived');
  var archivedSection = document.getElementById('archivedSection');

  if (tabActive) tabActive.classList.toggle('is-active', tab === 'active');
  if (tabArchived) tabArchived.classList.toggle('is-active', tab === 'archived');
  if (archivedSection) archivedSection.classList.toggle('hidden', tab !== 'archived');

  loadPageData(tab);
}

async function loadPageData(tab, searchQuery = '') {
  try {
    const params = new URLSearchParams({ page: custPagination.page, limit: custPagination.limit, tab: tab });
    if (searchQuery) {
      params.set('search', searchQuery);
    }
    const regionFilter = document.getElementById('regionFilter');
    if (regionFilter && regionFilter.value) {
      params.set('regionId', regionFilter.value);
    }
    const res = await fetch('/customers/data?' + params.toString(), { cache: 'no-store' });
    const data = await res.json();

    if (tab === 'active') {
      customers = data.customers || [];
    } else {
      archivedCustomers = data.archived || [];
    }

    // Mốc kỳ vọng chung (bình/tháng) do backend trả về → dùng cho thanh KPI.
    if (data.monthlyExpected !== undefined && data.monthlyExpected !== null) {
      window.__CUST_EXPECTED__ = Number(data.monthlyExpected) || null;
    }

    // Update pagination state
    custPagination.total = data.total || 0;
    custPagination.totalPages = data.totalPages || 0;

    updateCount();
    renderCustomers();
    renderPagination();
  } catch (err) {
    // silenced
  }
}

document.addEventListener('click', function (e) {
  var b = e.target.closest ? e.target.closest('#customerSearchClear') : null;
  if (b) clearCustomerSearch();
});

function renderCustomers() {
  const container = document.getElementById('customersList');
  if (!container) return;

  const searchInput = document.getElementById('searchInput');
  const search = searchInput ? searchInput.value.toLowerCase().trim() : '';

  const source = currentTab === 'active' ? customers : archivedCustomers;
  const filtered = source.filter(c => {
    if (!search) return true;
    const nameMatch = c.name && c.name.toLowerCase().includes(search);
    const phoneMatch = c.phone && (c.phone.includes(search) || Phone.normalize(c.phone).includes(search.replace(/\s/g, '')));
    return nameMatch || phoneMatch;
  });

  var countEl = document.getElementById('customerSearchCount');
  if (countEl) countEl.textContent = search ? (filtered.length + ' khách khớp') : '';
  var _clearBtn = document.getElementById('customerSearchClear');
  if (_clearBtn) _clearBtn.hidden = !searchInput || !searchInput.value;

  if (filtered.length === 0) {
    var noCustomerMsg = search
      ? '<div class="cust-empty"><svg class="ico" aria-hidden="true"><use href="#i-search"></use></svg>' +
        '<div class="cust-empty-title">Không có khách nào khớp</div>' +
        '<div class="cust-empty-desc">Thử từ khoá khác hoặc xoá bộ lọc để xem toàn bộ sổ khách</div>' +
        '<div class="ds-empty-action"><button type="button" class="btn-secondary" onclick="clearCustomerSearch()">Xoá bộ lọc</button></div></div>'
      : '<div class="cust-empty"><svg class="ico" aria-hidden="true"><use href="#i-users"></use></svg>' +
        '<div class="cust-empty-title">Sổ khách còn trống</div>' +
        '<div class="cust-empty-desc">Thêm khách hàng đầu tiên bằng nút góc dưới</div></div>';
    container.innerHTML = noCustomerMsg;
    return;
  }

  container.innerHTML = filtered.map(renderCustomerCard).join('');

  // Cache DOM refs for patchCustomerRow
  _custCardMap.clear();
  for (const c of filtered) {
    const el = document.querySelector(`[data-customer-id="${c.id}"]`);
    if (el) _custCardMap.set(c.id, el);
  }
}

// ========== PAGINATION CONTROLS ==========
function renderPagination() {
  const container = document.getElementById('customersList');
  if (!container) return;
  const { page, totalPages, total } = custPagination;

  // Remove old pagination nav if exists
  var oldNav = container.querySelector('nav[role="navigation"]');
  if (oldNav) oldNav.remove();

  if (totalPages <= 1) {
    if (total > 0) {
      container.insertAdjacentHTML('beforeend',
        '<div class="cust-pager-total" style="text-align:center; padding-top: var(--space-3);">Tổng ' + total + ' khách</div>'
      );
    }
    return;
  }

  const prevD = page === 1;
  const nextD = page === totalPages;

  container.insertAdjacentHTML('beforeend',
    `<nav class="cust-pager" role="navigation" aria-label="Phân trang">
      <button onclick="changeCustPage(${page - 1})" ${prevD ? 'disabled' : ''}
        class="cust-pager-btn" aria-label="Trang trước" aria-disabled="${prevD}">
        <svg class="ico" aria-hidden="true"><use href="#i-chevron-left"></use></svg>
      </button>
      <div class="cust-pager-label">
        <span class="cust-pager-page">${page} / ${totalPages}</span>
        <span class="cust-pager-total">${total} khách</span>
      </div>
      <button onclick="changeCustPage(${page + 1})" ${nextD ? 'disabled' : ''}
        class="cust-pager-btn" aria-label="Trang sau" aria-disabled="${nextD}">
        <svg class="ico" aria-hidden="true"><use href="#i-chevron-right"></use></svg>
      </button>
    </nav>`
  );
}

function changeCustPage(newPage) {
  if (newPage < 1 || newPage > custPagination.totalPages) return;
  custPagination.page = newPage;
  loadPageData(currentTab);
  var anchor = document.getElementById('customersList');
  if (anchor) anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ========== SHOW/HIDE MODALS ==========
function closeModal(id) {
  if (!id) {
    // Close all modals
    document.querySelectorAll('.fixed.inset-0.z-50').forEach(m => m.remove());
    document.querySelectorAll('[id$="Modal"]').forEach(m => {
      if (!m.classList.contains('hidden')) {
        m.classList.add('hidden');
        m.classList.remove('flex');
      }
    });
  } else {
    var m = document.getElementById(id);
    if (m) {
      if (m.classList.contains('fixed')) {
        m.remove();
      } else {
        m.classList.add('hidden');
        m.classList.remove('flex');
      }
    }
  }
}

function showModal(id, html) {
  // If html is provided, create a dynamic modal
  if (html) {
    var container = document.getElementById('modalContainer');
    container.innerHTML = '<div id="' + id + '" class="fixed inset-0 z-50 flex items-center justify-center bg-black/50">' +
      '<div class="bg-card rounded-xl p-6 w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">' +
      html +
      '</div></div>';
    // Auto-bind close buttons
    container.querySelectorAll('[onclick*="closeModal"]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        closeModal(id);
      });
    });
    return;
  }

  var m = document.getElementById(id);
  if (!m) return;
  m.classList.remove('hidden');
  m.classList.add('flex');

  // Initialize add form when opened
  if (id === 'addModal') {
    initAddForm();
  }
}

function initAddForm() {
  // Autofocus on name field
  setTimeout(() => {
    const nameEl = document.getElementById('addName');
    if (nameEl) { nameEl.focus(); }
  }, 150);

  // Format deposit input
  const depEl = document.getElementById('addDeposit');
  if (depEl) { formatNumberInput(depEl, true); }

  // Setup steppers if not already
  setupSteppers();

  // Setup keyboard flow
  setupKeyboardFlow();

  // Auto-jump: name field contains only digits → move to phone
  const nameInput = document.getElementById('addName');
  if (nameInput) {
    nameInput.addEventListener('input', () => {
      const val = nameInput.value.trim();
      if (/^\d+$/.test(val) && val.length >= 7) {
        focusNextField(nameInput);
      }
    });
  }

  // Phone input listener — trigger duplicate check on input
  const phoneInput = document.getElementById('addPhone');
  if (phoneInput) {
    phoneInput.addEventListener('input', schedulePhoneCheck);
    phoneInput.addEventListener('blur', () => {
      // Format on blur: show display format if valid
      const raw = phoneInput.value || '';
      const normalized = Phone.normalize(raw);
      if (Phone.isValid(normalized)) {
        phoneInput.value = Phone.format(normalized);
      }
    });
  }

  // Clear any previous warning
  clearPhoneWarning();
}

function hideModal(id) {
  var m = document.getElementById(id);
  if (!m) return;
  m.classList.add('hidden');
  m.classList.remove('flex');
}

async function softRefreshCustomers() {
  await loadPageData(currentTab);
}

async function saveKegBalance() {
  var kegCustomerIdEl = document.getElementById('kegCustomerId');
  var kegBalanceInputEl = document.getElementById('kegBalanceInput');
  var kegNoteEl = document.getElementById('kegNote');
  if (!kegCustomerIdEl || !kegBalanceInputEl) return;

  var customerId = kegCustomerIdEl.value;
  var newBalance = parseInt(kegBalanceInputEl.value);
  var note = kegNoteEl ? kegNoteEl.value : '';

  if (isNaN(newBalance) || newBalance < 0) {
    showToast('Số bình không hợp lệ', 'error');
    return;
  }

  var btn = document.querySelector('[onclick="saveKegBalance()"]');
  var btnState = btn ? setButtonLoading(btn) : null;

  try {
    var res = await fetch('/api/payments/keg/update-balance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerId: parseInt(customerId), balance: newBalance, note: note }),
      cache: 'no-store'
    });
    var data;
    try { data = await res.json(); } catch (_) { data = {}; }
    if (!res.ok) throw new Error(data.error || 'Cập nhật thất bại');
    showToast('Đã cập nhật số vỏ: ' + newBalance, 'success');
    hideModal('kegModal');
    var idx = customers.findIndex(function(c) { return String(c.id) === String(customerId); });
    if (idx !== -1) {
      customers[idx].keg_balance = newBalance;
      window.store.customers = customers;
      patchCustomerRow(customers[idx]);
    }
  } catch (err) {
    // silenced
    await softRefreshCustomers();
  } finally {
    if (btnState) restoreButtonLoading(btnState);
  }
}

function clearCustomerSearch() {
  var el = document.getElementById('searchInput');
  if (el) el.value = '';
  var region = document.getElementById('regionFilter');
  if (region) region.value = '';
  filterCustomers();
  if (el) el.focus();
}
window.clearCustomerSearch = clearCustomerSearch;

function filterCustomers() {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => {
    const searchInput = document.getElementById('searchInput');
    const search = searchInput ? searchInput.value.toLowerCase().trim() : '';

    // Always start from page 1
    custPagination.page = 1;
    isSearching = search.length > 0;

    // Reload data with search query
    loadPageData(currentTab, search);
  }, 200);
}

/** Lọc khách hàng theo khu vực kinh doanh. */
function filterByRegion() {
  custPagination.page = 1;
  const searchInput = document.getElementById('searchInput');
  loadPageData(currentTab, searchInput ? searchInput.value.toLowerCase().trim() : '');
}

/** Nạp danh mục khu vực vào bộ lọc. */
async function initRegionFilter() {
  const sel = document.getElementById('regionFilter');
  if (!sel) return;
  const regions = await loadBusinessRegions();
  sel.innerHTML = '<option value="">Tất cả khu vực</option>' + regions.map(function (r) {
    return '<option value="' + r.id + '">' + escapeHtml(r.name) + '</option>';
  }).join('');
}

function editCustomer(id, name, phone, deposit) {
  var editIdEl = document.getElementById('editId');
  var editNameEl = document.getElementById('editName');
  var editPhoneEl = document.getElementById('editPhone');
  var depEl = document.getElementById('editDeposit');
  var hfEl = document.getElementById('editHorizontalFridge');
  var vfEl = document.getElementById('editVerticalFridge');
  var exEl = document.getElementById('editExcludeExpected');
  if (!editIdEl || !editNameEl || !editPhoneEl || !depEl) return;

  editIdEl.value = id;
  editNameEl.value = name;
  editPhoneEl.value = phone || '';
  depEl.value = deposit != null ? String(deposit) : '0';
  if (typeof formatNumberInput === 'function') {
    formatNumberInput(depEl, true);
  }

  // Load fridge counts, exclude_expected và khu vực
  fetch('/api/customers/' + id)
    .then(res => res.json())
    .then(async data => {
      if (hfEl) hfEl.value = data.horizontal_fridge || 0;
      if (vfEl) vfEl.value = data.vertical_fridge || 0;
      if (exEl) exEl.checked = data.exclude_expected === 1;

      await loadBusinessRegions();
      var regionEl = document.getElementById('editRegionId');
      renderRegionOptions(regionEl, data.region_id || '');
      attachRegionQuickSearch(
        document.getElementById('editRegionSearch'),
        regionEl
      );
    });

  showModal('editModal');

  // Auto focus vào Tên sau khi modal mở
  setTimeout(() => {
    if (editNameEl) { editNameEl.focus(); editNameEl.select(); }
  }, 150);
}

// Nút + / − cho số lượng tủ
function adjustQty(inputId, delta) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const min = parseInt(input.min) || 0;
  let val = parseInt(input.value) || 0;
  val = Math.max(min, val + delta);
  input.value = val;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

// Giữ input không âm
function clampQty(input, _min) {
  if (parseInt(input.value) < 0) input.value = 0;
}

async function saveCustomerEdit() {
  var editIdEl = document.getElementById('editId');
  var editNameEl = document.getElementById('editName');
  var editPhoneEl = document.getElementById('editPhone');
  var editDepositEl = document.getElementById('editDeposit');
  var editHfEl = document.getElementById('editHorizontalFridge');
  var editVfEl = document.getElementById('editVerticalFridge');
  var editExEl = document.getElementById('editExcludeExpected');
  var editRegionEl = document.getElementById('editRegionId');

  if (!editIdEl) { showToast('Không tìm thấy khách hàng', 'error'); return; }
  var id = editIdEl.value;
  var name = editNameEl ? editNameEl.value : '';
  var phone = editPhoneEl ? editPhoneEl.value : '' || null;
  var deposit = editDepositEl ? parseFormattedNumber(editDepositEl.value) : 0;
  var horizontal_fridge = editHfEl ? (parseInt(editHfEl.value) || 0) : 0;
  var vertical_fridge = editVfEl ? (parseInt(editVfEl.value) || 0) : 0;
  var exclude_expected = editExEl && editExEl.checked ? 1 : 0;
  var region_id = editRegionEl && editRegionEl.value ? parseInt(editRegionEl.value, 10) : null;

  if (!id) {
    showToast('Không tìm thấy khách hàng', 'error');
    return;
  }

  if (!name || name.trim() === '') {
    showToast('Vui lòng nhập tên khách hàng', 'error');
    return;
  }

  var submitBtn = document.getElementById('editForm')?.querySelector('[type="submit"]');
  var btnState = submitBtn ? setButtonLoading(submitBtn) : null;

  try {
    var res = await fetch('/api/customers/' + id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, phone, deposit, horizontal_fridge, vertical_fridge, exclude_expected, region_id }),
      cache: 'no-store'
    });
    var result;
    try { result = await res.json(); } catch (_) { result = {}; }
    if (!res.ok) throw new Error(result.error || 'Cập nhật thất bại');
    hideModal('editModal');
    var updated = result.customer || result;
    var idx = customers.findIndex(function(c) { return String(c.id) === String(updated.id); });
    if (idx !== -1) {
      Object.assign(customers[idx], updated);
      window.store.customers = customers;
      patchCustomerRow(updated);
    }

    // Đổi khu vực → đơn chưa hoàn tất đã được tái điều phố
    var rd = result.redispatch;
    if (rd) {
      var parts = [];
      if (rd.reassigned > 0) parts.push(rd.reassigned + ' đơn chuyển tới ' + (rd.driverUsername || 'tài xế mới'));
      if (rd.unassigned > 0) parts.push(rd.unassigned + ' đơn chờ điều phố');
      if (rd.preserved > 0) parts.push(rd.preserved + ' đơn đã hoàn tất giữ nguyên');
      showToast(
        ' Đã cập nhật khu vực' + (parts.length ? ': ' + parts.join(' · ') : ''),
        rd.unassigned > 0 ? 'info' : 'success'
      );
    }
  } catch (err) {
    // silenced
    await softRefreshCustomers();
  } finally {
    if (btnState) restoreButtonLoading(btnState);
  }
}

function showPriceModal(id, name) {
  var priceCustomerNameEl = document.getElementById('priceCustomerName');
  var priceListEl = document.getElementById('priceList');
  if (!priceCustomerNameEl || !priceListEl) return;
  priceCustomerNameEl.textContent = name;
  priceListEl.innerHTML = '<div class="text-muted text-center py-4">Đang tải sản phẩm...</div>';

  // Load products and existing prices in parallel
  Promise.all([
    fetch('/api/products').then(res => {
      if (!res.ok) throw new Error('Failed to load products');
      return res.json();
    }),
    fetch('/api/products/prices?customerId=' + id).then(res => {
      if (!res.ok) throw new Error('Failed to load prices');
      return res.json();
    })
  ]).then(([products, existingPrices]) => {
    var productPrices = {};
    existingPrices.forEach(p => {
      productPrices[p.product_id] = p.price;
    });

    var container = document.getElementById('priceList');
    if (!container) return;
    if (products.length === 0) {
      container.innerHTML = '<div class="text-muted text-center py-4">Chưa có sản phẩm nào</div>';
      return;
    }

    var html = '';
    products.forEach(p => {
      var price = productPrices[p.id] || '';
      html += '<div class="cust-price-item">' +
        '<span class="cust-price-name">' + escapeHtml(p.name) + '</span>' +
        '<input type="text" data-product="' + p.id + '" value="' + price + '" data-format-number inputmode="decimal" ' +
        'class="cust-price-input" placeholder="Giá">' +
      '</div>';
    });
    container.innerHTML = html;
    window.currentPriceCustomerId = id;

    // Initialize number format for new inputs
    if (typeof initAllNumberFormats === 'function') initAllNumberFormats();
  }).catch(err => {
    // silenced
    var plEl = document.getElementById('priceList');
    if (plEl) plEl.innerHTML = '<div class="text-danger text-center py-4">Lỗi tải dữ liệu: ' + escapeHtml(err.message) + '</div>';
  });

  showModal('priceModal');
}

async function savePrices() {
  var customerId = window.currentPriceCustomerId;
  if (!customerId) return;

  var inputs = document.querySelectorAll('#priceList input');
  var prices = [];

  inputs.forEach(function(i) {
    var rawValue = i.value.replace(/,/g, '');
    var price = parseFloat(rawValue);
    if (!isNaN(price)) {
      prices.push({
        product_id: parseInt(i.dataset.product),
        price: price
      });
    }
  });

  var btn = document.querySelector('[onclick="savePrices()"]');
  var btnState = btn ? setButtonLoading(btn) : null;

  try {
    var res = await fetch('/api/products/prices/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customer_id: customerId, prices: prices }),
      cache: 'no-store'
    });
    var data;
    try { data = await res.json(); } catch (_) { data = {}; }
    if (!res.ok) throw new Error(data.error || 'Lưu bảng giá thất bại');
    showToast('Đã lưu bảng giá', 'success');
    hideModal('priceModal');
  } catch (err) {
    // silenced
    await softRefreshCustomers();
  } finally {
    if (btnState) restoreButtonLoading(btnState);
  }
}

let addProductsLoaded = false;
function toggleAddPrices() {
  var priceFields = document.getElementById('addPriceFields');
  var toggleBtn = document.getElementById('togglePriceBtnWrapper');
  if (!priceFields) return;

  if (priceFields.classList.contains('hidden')) {
    priceFields.classList.remove('hidden');
    if (toggleBtn) {
      toggleBtn.classList.add('is-open');
      toggleBtn.setAttribute('aria-expanded', 'true');
    }
    if (!addProductsLoaded) loadAddProducts();
  } else {
    priceFields.classList.add('hidden');
    if (toggleBtn) {
      toggleBtn.classList.remove('is-open');
      toggleBtn.setAttribute('aria-expanded', 'false');
    }
  }
}

async function loadAddProducts() {
  try {
    const res = await fetch('/api/products');
    if (!res.ok) throw new Error('Failed to load products');
    const products = await res.json();
    
    var container = document.getElementById('addPriceList');
    if (!container) return;
    if (products.length === 0) {
      container.innerHTML = '<div class="text-muted text-sm text-center py-2">Chưa có sản phẩm nào</div>';
    } else {
      container.innerHTML = products.map(p =>
        '<div class="cust-price-item">' +
          '<span class="cust-price-name">' + escapeHtml(p.name) + '</span>' +
          '<input type="text" name="price_' + p.id + '" data-product="' + p.id + '" data-format-number inputmode="decimal" ' +
            'class="cust-price-input" placeholder="Giá">' +
        '</div>'
      ).join('');
      addProductsLoaded = true;
      initAllNumberFormats();
    }
  } catch (e) {
    // silenced
  }
}

// addForm submit is now handled by submitAddForm() via button onclick
// Keep Enter key handling via keyboard flow setup in initAddForm

(function() {
  var form = document.getElementById('editForm');
  if (form) form.addEventListener('submit', function(e) {
    e.preventDefault();
    saveCustomerEdit();
  });
})();

async function archiveCustomer(id) {
  var customer = customers.find(c => c.id === id);
  if (!customer) customer = archivedCustomers.find(c => c.id === id);
  if (!customer) return;

  // Show archive modal with keg input
  document.getElementById('archiveCustomerId').value = id;
  document.getElementById('archiveCustomerName').textContent = customer.name;
  document.getElementById('archiveKegCount').textContent = customer.keg_balance || 0;
  document.getElementById('archiveKegsCollect').value = customer.keg_balance || 0;
  document.getElementById('archiveKegsCollect').max = customer.keg_balance || 0;
  updateArchiveKegNote();
  openModal('archiveModal');
}

function updateArchiveKegNote() {
  var total = parseInt(document.getElementById('archiveKegCount').textContent) || 0;
  var collect = parseInt(document.getElementById('archiveKegsCollect').value) || 0;
  var lost = Math.max(0, total - collect);
  var noteEl = document.getElementById('archiveKegNote');
  if (noteEl) {
    if (lost > 0) {
      noteEl.innerHTML = '<span style="color: var(--danger);">' + lost + ' vỏ sẽ tính vào vỏ mất</span>';
    } else {
      noteEl.textContent = '';
    }
  }
}

// Listen for kegs input change
document.addEventListener('DOMContentLoaded', function() {
  var kegCollectInput = document.getElementById('archiveKegsCollect');
  if (kegCollectInput) {
    kegCollectInput.addEventListener('input', updateArchiveKegNote);
  }
  initRegionFilter();
});

async function submitArchiveCustomer() {
  var id = parseInt(document.getElementById('archiveCustomerId').value);
  var kegsToCollect = parseInt(document.getElementById('archiveKegsCollect').value) || 0;

  if (!confirm('Lưu trữ khách hàng này?\n\n- Khách sẽ không hiển thị khi bán hàng\n- Doanh thu vẫn giữ nguyên')) return;

  var btn = event.target;
  var originalText = btn.textContent;
  btn.textContent = 'Đang xử lý...';
  btn.disabled = true;

  try {
    var res = await fetch('/api/customers/' + id + '/archive', {
      method: 'PUT',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collectKegs: kegsToCollect })
    });
    var data;
    try { data = await res.json(); } catch (_) { data = {}; }
    if (!res.ok) throw new Error(data.error || 'Lưu trữ thất bại');
    showToast('Đã lưu trữ khách hàng', 'success');
    hideModal('archiveModal');
    await loadPageData(currentTab);
  } catch (err) {
    showToast(err.message || 'Lưu trữ thất bại', 'error');
  } finally {
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

async function unarchiveCustomer(id) {
  if (!confirm('Khôi phục khách hàng này?')) return;

  var btn = document.querySelector('[onclick="unarchiveCustomer(' + id + ')"]');
  var btnState = btn ? setButtonLoading(btn) : null;

  try {
    var res = await fetch('/api/customers/' + id + '/archive', { method: 'PUT', cache: 'no-store' });
    var data;
    try { data = await res.json(); } catch (_) { data = {}; }
    if (!res.ok) throw new Error(data.error || 'Khôi phục thất bại');
    showToast('Đã khôi phục khách hàng', 'success');
    await loadPageData(currentTab);
  } catch (err) {
    // silenced
    await softRefreshCustomers();
  } finally {
    if (btnState) restoreButtonLoading(btnState);
  }
}

async function deleteCustomer(id) {
  if (!confirm('XÓA VĨNH VIỄN khách hàng này?\n\nTất cả dữ liệu (đơn hàng, công nợ...) sẽ bị mất!\n\nKhuyến nghị: Nên dùng "Lưu trữ" thay vì xóa.')) return;

  var btn = document.querySelector('[onclick="deleteCustomer(' + id + ')"]');
  var btnState = btn ? setButtonLoading(btn) : null;

  try {
    var res = await fetch('/api/customers/' + id, { method: 'DELETE', cache: 'no-store' });
    var data;
    try { data = await res.json(); } catch (_) { data = {}; }
    if (!res.ok) throw new Error(data.error || 'Xóa thất bại');
    showToast('Đã xóa khách hàng', 'success');
    await loadPageData(currentTab);
  } catch (err) {
    // silenced
    await softRefreshCustomers();
  } finally {
    if (btnState) restoreButtonLoading(btnState);
  }
}

function getLocation(customerId) {
  // Find the customer data to check if GPS already exists
  var customer = customers.find(c => c.id === customerId) || archivedCustomers.find(c => c.id === customerId);
  var hasExistingGPS = customer && customer.lat && customer.lng;

  var locationCustomerIdEl = document.getElementById('locationCustomerId');
  var manualLatEl = document.getElementById('manualLat');
  var manualLngEl = document.getElementById('manualLng');
  var gpsStatusEl = document.getElementById('gpsStatus');
  var detectedAddressEl = document.getElementById('detectedAddress');
  var existingGPSInfoEl = document.getElementById('existingGPSInfo');
  var updateGPSSectionEl = document.getElementById('updateGPSSection');
  if (!locationCustomerIdEl || !manualLatEl || !manualLngEl) return;

  locationCustomerIdEl.value = customerId;
  manualLatEl.value = '';
  manualLngEl.value = '';
  if (gpsStatusEl) gpsStatusEl.innerHTML = '';
  if (detectedAddressEl) detectedAddressEl.innerHTML = '';
  if (existingGPSInfoEl) existingGPSInfoEl.innerHTML = '';
  if (updateGPSSectionEl) updateGPSSectionEl.classList.add('hidden');
  window.detectedAddress = null;
  showModal('locationModal');

  if (hasExistingGPS) {
    // Customer already has GPS — show existing info, don't auto-update
    if (existingGPSInfoEl) existingGPSInfoEl.innerHTML = `
      <div style="border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-primary); padding: var(--space-3);">
        <div style="display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2);">
          <svg class="ico" aria-hidden="true" style="width: 14px; height: 14px; color: var(--success);"></svg>
          <span style="font-size: var(--text-xs); font-weight: var(--font-semibold); color: var(--text-primary);">Đã có vị trí</span>
        </div>
        <div class="cust-option-desc" style="font-family: var(--font-mono);">${customer.lat.toFixed(6)}, ${customer.lng.toFixed(6)}</div>
        ${customer.address ? '<div class="cust-option-desc" style="margin-top: var(--space-1);">' + escapeHtml(customer.address) + '</div>' : ''}
      </div>
    `;
    if (manualLatEl) manualLatEl.value = customer.lat.toFixed(6);
    if (manualLngEl) manualLngEl.value = customer.lng.toFixed(6);
    if (updateGPSSectionEl) updateGPSSectionEl.classList.remove('hidden');

    // ── Tự động tra địa chỉ khi khách CÓ GPS nhưng CHƯA CÓ địa chỉ ───────
    if (!customer.address || !String(customer.address).trim()) {
      if (detectedAddressEl) {
        detectedAddressEl.innerHTML = '<span class="cust-option-desc">Đang tra địa chỉ từ tọa độ đã lưu…</span>';
      }
      fetch('/api/geocode/reverse?lat=' + customer.lat + '&lng=' + customer.lng)
        .then(function (res) { return res.json(); })
        .then(function (data) {
          if (!data.success || !data.address) {
            if (detectedAddressEl) {
              detectedAddressEl.innerHTML = '<span class="cust-option-desc">Không tra được địa chỉ — bấm Lấy vị trí GPS để thử lại</span>';
            }
            return;
          }
          window.detectedAddress = data.address;
          if (detectedAddressEl) {
            detectedAddressEl.innerHTML = '<span style="font-size: var(--text-sm); color: var(--text-primary);">' + escapeHtml(data.address) + '</span>' +
              '<div class="cust-option-desc" style="margin-top: var(--space-1);">Đã điền địa chỉ — bấm Lưu tọa độ để ghi vào hồ sơ</div>';
          }
        })
        .catch(function () {
          if (detectedAddressEl) {
            detectedAddressEl.innerHTML = '<span class="cust-option-desc">Không tra được địa chỉ — vui lòng nhập tay</span>';
          }
        });
    }
  } else {
    // No GPS yet — auto-trigger GPS acquisition
    setTimeout(() => {
      if (navigator.geolocation) {
        getGPSLocation();
      }
    }, 500);
  }
}

function getGPSLocation() {
  var customerIdEl = document.getElementById('locationCustomerId');
  var statusEl = document.getElementById('gpsStatus');
  var addressEl = document.getElementById('detectedAddress');
  var manualLatEl = document.getElementById('manualLat');
  var manualLngEl = document.getElementById('manualLng');

  if (!statusEl) return;
  if (!navigator.geolocation) {
    statusEl.innerHTML = '<div style="color: var(--danger); font-size: var(--text-sm);">Trình duyệt không hỗ trợ lấy vị trí</div>' +
      '<div class="cust-option-desc" style="margin-top: var(--space-1);">Vui lòng nhập tay</div>';
    return;
  }

  // Show loading
  statusEl.innerHTML = `
    <div style="color: var(--text-secondary); font-size: var(--text-sm);">Đang lấy vị trí GPS…</div>
    <div class="cust-option-desc" style="margin-top: var(--space-1);">Chờ quyền truy cập vị trí</div>
    <button type="button" onclick="getGPSLocation()" class="cust-btn cust-btn-ghost" style="margin-top: var(--space-2); align-self: center; padding: 0 var(--space-3); font-size: var(--text-sm); min-height: 44px; width: auto;">
      Thử lại
    </button>
  `;

  var options = {
    enableHighAccuracy: true,
    timeout: 20000,
    maximumAge: 0
  };

  navigator.geolocation.getCurrentPosition(
    async (position) => {
      var lat = position.coords.latitude;
      var lng = position.coords.longitude;
      var accuracy = Math.round(position.coords.accuracy);

      // Display accuracy
      var accuracyText = '';
      if (accuracy <= 10) {
        accuracyText = '<span style="color: var(--success);">Rất tốt (≤10m)</span>';
      } else if (accuracy <= 50) {
        accuracyText = '<span style="color: var(--success);">Tốt (≤50m)</span>';
      } else if (accuracy <= 100) {
        accuracyText = '<span style="color: var(--warning);">Trung bình (≤100m)</span>';
      } else {
        accuracyText = '<span style="color: var(--danger);">Kém (>100m)</span>';
      }

      statusEl.innerHTML = '<div style="color: var(--success); font-size: var(--text-sm);">Đã lấy được vị trí</div>' +
        '<div class="cust-option-desc" style="margin-top: var(--space-1);">Độ chính xác: ' + accuracyText + '</div>' +
        '<div class="cust-option-desc" style="font-family: var(--font-mono);">Tọa độ: ' + lat.toFixed(6) + ', ' + lng.toFixed(6) + '</div>';

      // Fill in the coordinates
      if (manualLatEl) manualLatEl.value = lat.toFixed(6);
      if (manualLngEl) manualLngEl.value = lng.toFixed(6);

      // ── Tự động lấy địa chỉ từ tọa độ (reverse geocode qua server) ───────
      // Gọi server (cache tập trung + rate-limit) thay vì Nominatim trực tiếp
      // từ trình duyệt (dễ bị 429/CORS).
      if (addressEl) {
        addressEl.innerHTML = '<span class="cust-option-desc">Đang lấy địa chỉ từ GPS…</span>';
        try {
          var res = await fetch('/api/geocode/reverse?lat=' + lat + '&lng=' + lng);
          var data = await res.json();

          if (data.success && data.address) {
            // Tự động chọn luôn — không bắt user bấm "Sử dụng địa chỉ này".
            window.detectedAddress = data.address;
            addressEl.innerHTML = '<span style="font-size: var(--text-sm); color: var(--text-primary);">' + escapeHtml(data.address) + '</span>' +
              '<div class="cust-option-desc" style="margin-top: var(--space-1);">Đã điền địa chỉ — bấm Lưu tọa độ để ghi vào hồ sơ</div>' +
              '<button type="button" id="btnUseDetectedAddress" class="cust-btn cust-btn-ghost" style="margin-top: var(--space-2); align-self: center; padding: 0 var(--space-3); font-size: var(--text-sm); min-height: 44px; width: auto;">' +
              'Đổi địa chỉ</button>';
            var useBtn = document.getElementById('btnUseDetectedAddress');
            if (useBtn) {
              useBtn.addEventListener('click', function () {
                window.detectedAddress = null;
                addressEl.innerHTML = '<span class="cust-option-desc">Đã bỏ địa chỉ tự động — bấm Lấy vị trí GPS để lấy lại</span>';
              });
            }
          } else {
            addressEl.innerHTML = '<span class="cust-option-desc">Không tìm thấy địa chỉ cho tọa độ này — vui lòng nhập tay</span>';
          }
        } catch (err) {
          addressEl.innerHTML = '<span class="cust-option-desc">Không lấy được địa chỉ tự động — vui lòng nhập tay</span>';
        }
      }
    },
    (error) => {
      var errorMsg = 'Không lấy được vị trí';
      switch (error.code) {
        case error.PERMISSION_DENIED:
          errorMsg = 'Bạn đã từ chối cho phép truy cập vị trí';
          break;
        case error.POSITION_UNAVAILABLE:
          errorMsg = 'Không xác định được vị trí';
          break;
        case error.TIMEOUT:
          errorMsg = 'Hết thời gian chờ';
          break;
      }
      statusEl.innerHTML = '<div style="color: var(--danger); font-size: var(--text-sm);">' + errorMsg + '</div>' +
        '<div class="cust-option-desc" style="margin-top: var(--space-1);">Vui lòng nhập tay hoặc thử lại</div>' +
        '<button type="button" onclick="getGPSLocation()" class="cust-btn cust-btn-ghost" style="margin-top: var(--space-3); align-self: center; padding: 0 var(--space-3); font-size: var(--text-sm); min-height: 44px; width: auto;">Thử lại</button>';
    },
    options
  );
}

function useDetectedAddress(address) {
  // Store the address to be saved with coordinates
  window.detectedAddress = address;
  showToast('Đã chọn địa chỉ — bấm Lưu tọa độ để ghi vào hồ sơ', 'success');
}

async function saveManualLocation() {
  var customerIdEl = document.getElementById('locationCustomerId');
  var manualLatEl = document.getElementById('manualLat');
  var manualLngEl = document.getElementById('manualLng');
  if (!customerIdEl || !manualLatEl || !manualLngEl) return;

  var customerId = customerIdEl.value;
  var lat = parseFloat(manualLatEl.value);
  var lng = parseFloat(manualLngEl.value);
  var address = window.detectedAddress || null;

  if (isNaN(lat) || isNaN(lng)) {
    showToast('Vui lòng nhập đầy đủ vĩ độ và kinh độ', 'error');
    return;
  }

  // Validate coordinate ranges for Vietnam
  if (lat < 8 || lat > 24 || lng < 102 || lng > 110) {
    if (!confirm('Tọa độ có vẻ không nằm trong Việt Nam. Bạn có muốn tiếp tục không?')) {
      return;
    }
  }

  try {
    var res = await fetch('/api/customers/location', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: parseInt(customerId),
        lat: lat,
        lng: lng,
        address: address
      })
    });

    var data = await res.json();
    if (res.ok) {
      hideModal('locationModal');
      window.detectedAddress = null;
      showToast('Đã cập nhật vị trí', 'success');
      await softRefreshCustomers();
      if (window.BeerStore && typeof window.BeerStore.invalidateAndRefresh === 'function') {
        window.BeerStore.invalidateAndRefresh('customers:location').catch(function() {});
      }
      window.dispatchEvent(new CustomEvent('data:mutated', {
        detail: { entity: 'customer', source: 'customers:location', at: Date.now() }
      }));
    } else {
      showToast('Cập nhật thất bại: ' + (data.error || 'Lỗi không xác định'), 'error');
    }
  } catch (err) {
    showToast('Lỗi kết nối: ' + err.message, 'error');
  }
}

function editKegBalance(id, balance, name) {
  var kegCustomerIdEl = document.getElementById('kegCustomerId');
  var kegCustomerNameEl = document.getElementById('kegCustomerName');
  var kegBalanceInputEl = document.getElementById('kegBalanceInput');
  var kegNoteEl = document.getElementById('kegNote');
  if (!kegCustomerIdEl || !kegCustomerNameEl || !kegBalanceInputEl) return;
  kegCustomerIdEl.value = id;
  kegCustomerNameEl.textContent = name;
  kegBalanceInputEl.value = balance;
  if (kegNoteEl) kegNoteEl.value = '';
  showModal('kegModal');
}

// Initialize bottom nav active state (wrapped in DOMContentLoaded to ensure DOM is ready)
document.addEventListener('DOMContentLoaded', function() {
  var path = window.location.pathname;
  var homePath = path === '/' || path === '/dashboard';
  document.querySelectorAll('.bottomnav a').forEach(function(a) {
    var href = a.getAttribute('href');
    var homeHref = href === '/' || href === '/dashboard';
    if (href === path || (homePath && homeHref)) {
      a.classList.add('active');
    }
  });
});

window.addEventListener('data:mutated', function(evt) {
  var detail = evt && evt.detail ? evt.detail : {};
  if (!detail.entity || detail.entity === 'customer' || detail.entity === 'sale' || detail.entity === 'expense' || detail.entity === 'sync') {
    softRefreshCustomers();
  }
});

// Realtime từ máy khác dùng `realtime:refetch` (xem public/js/realtime.js).
// Không nghe event này thì danh sách chỉ cập nhật khi F5.
window.addEventListener('realtime:refetch', function (evt) {
  var entities = evt && evt.detail && Array.isArray(evt.detail.entities)
    ? evt.detail.entities : [];
  if (entities.length === 0 || entities.indexOf('all') !== -1 ||
      entities.indexOf('customers') !== -1 || entities.indexOf('orders') !== -1) {
    softRefreshCustomers();
  }
});
