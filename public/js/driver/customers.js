/**
 * Driver Portal — Module KHÁCH HÀNG
 */
(function () {
  'use strict';

  var D = window.Drv;

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;');
  }

  function $(id) { return document.getElementById(id); }

  function markup() {
    return '' +
      '<section class="ds-section ds-customers__section">' +
        '<div class="ds-field ds-customers__search">' +
          '<input class="ds-input" id="cust-search" type="search" inputmode="search" ' +
            'placeholder=" Tìm khách theo tên, SĐT, địa chỉ…" autocomplete="off">' +
        '</div>' +
        '<button class="ds-btn ds-btn--primary ds-btn--block ds-customers__new" id="btn-new-cust" type="button">' +
          ' Thêm khách hàng mới' +
        '</button>' +
      '</section>' +
      '<section class="ds-section ds-customers__section">' +
        '<div class="ds-list ds-customers__list" id="cust-list">' +
          '<div class="ds-loading">Đang tải…</div>' +
        '</div>' +
      '</section>';
  }

  async function load(q) {
    var el = $('cust-list');
    try {
      var res = await D.api.customers(q || '');
      var list = res.customers || [];

      if (!list.length) {
        el.innerHTML = window.DrvShell.empty('', 'Không tìm thấy khách hàng');
        return;
      }

      el.innerHTML = list.map(function (c) {
        var debtBadge = (c.debt > 0)
          ? '<span class="ds-badge ds-badge--danger">Nợ ' + D.moneyShort(c.debt) + '</span>'
          : '<span class="ds-badge ds-badge--ok">Sạch nợ</span>';
        var kegBadge = '<span class="ds-badge ds-badge--info">Vỏ: ' +
          D.num(c.keg_balance || 0) + '</span>';

        // Chỉ đường: dùng toạ độ nếu có, không thì theo địa chỉ.
        // Không có cả hai → không hiện nút (bấm cũng không đi đâu được).
        var dirLink = D.mapDirectionsLink(c);
        var dirBtn = dirLink
          ? '<a class="ds-btn ds-btn--sm ds-btn--soft ds-customers__dir" href="' + esc(dirLink) + '"' +
              ' target="_blank" rel="noopener" onclick="event.stopPropagation()"' +
              ' aria-label="Chỉ đường tới ' + esc(c.name) + '">' +
              '<svg class="ico" aria-hidden="true"><use href="#i-map"></use></svg> Chỉ đường</a>'
          : '';

        return '<div class="ds-row ds-card--tap" data-cust-id="' + c.id + '">' +
          '<span class="ds-row__body">' +
            '<span class="ds-row__title">' + esc(c.name) + '</span>' +
            (c.region_name
              ? '<span class="ds-row__meta"><svg class="ico" aria-hidden="true"><use href="#i-map"></use></svg> ' + esc(c.region_name) + '</span>'
              : '') +
            '<span class="ds-row__meta">' +
              (c.phone
                ? '<a href="tel:' + esc(c.phone) + '" style="color:var(--ds-brand-500);">' + esc(c.phone) + '</a>'
                : '—') +
              (c.address ? ' · ' + esc(c.address) : '') +
            '</span>' +
            '<span class="ds-wrap ds-mt-2">' + debtBadge + kegBadge + dirBtn + '</span>' +
          '</span>' +
          '<span class="ds-row__tail ds-muted" style="font-size:1.3rem;">›</span>' +
        '</div>';
      }).join('');
    } catch (err) {
      el.innerHTML = window.DrvShell.empty('', esc(err.message));
    }
  }

  async function openDetail(id) {
    try {
      var c = await D.api.customer(id);
      var history = c.purchaseHistory || [];

      var html =
        '<div class="drv-cart__row"><span class="drv-cart__label">Khu vực</span>' +
          '<strong>' + (c.region_name ? ' ' + esc(c.region_name) : '—') + '</strong></div>' +
        '<div class="drv-cart__row"><span class="drv-cart__label">Số điện thoại</span>' +
          '<strong>' + (c.phone
            ? '<a href="tel:' + esc(c.phone) + '" style="color:var(--accent);">' + esc(c.phone) + '</a>'
            : '—') + '</strong></div>' +
        '<div class="drv-cart__row"><span class="drv-cart__label">Địa chỉ</span>' +
          '<strong style="text-align:right;max-width:60%;">' + esc(c.address || '—') + '</strong></div>' +
        '<div class="drv-cart__row"><span class="drv-cart__label">Công nợ</span>' +
          '<strong>' + D.money(c.debt || 0) + '</strong></div>' +
        '<div class="drv-cart__row"><span class="drv-cart__label">Số vỏ đang giữ</span>' +
          '<strong>' + D.num(c.keg_balance || 0) + '</strong></div>' +
        '<div class="drv-cart__row"><span class="drv-cart__label">Đơn gần nhất</span>' +
          '<strong>' + (c.last_order_date ? D.dateLabel(c.last_order_date) : '—') + '</strong></div>' +
        (c.note ? '<div class="drv-cart__row"><span class="drv-cart__label">Ghi chú</span>' +
          '<strong style="text-align:right;max-width:60%;">' + esc(c.note) + '</strong></div>' : '') +

        '<div class="drv-btn-row drv-mt-16">' +
          '<button class="drv-btn drv-btn--ghost" id="cd-close" type="button">Đóng</button>' +
          '<button class="drv-btn drv-btn--primary" id="cd-order" type="button">Bán cho khách này</button>' +
        '</div>' +
        '<button class="drv-btn drv-btn--ghost drv-mt-8" id="cd-dir" type="button"><svg class="ico" aria-hidden="true"><use href="#i-map"></use></svg> Chỉ đường</button>' +
        '<button class="drv-btn drv-btn--warning drv-mt-8" id="cd-pay" type="button"><svg class="ico" aria-hidden="true"><use href="#i-money"></use></svg> Thu tiền công nợ</button>' +

        (history.length
          ? '<div class="drv-section__title drv-mt-16">Lịch sử đã mua</div>' +
            history.slice(0, 15).map(function (h) {
              return '<div class="drv-cart__row" style="font-size:0.85rem;">' +
                '<span>' + esc(h.product_name || h.product_slug) + '</span>' +
                '<strong>' + D.num(h.quantity) + ' × ' + D.money(h.price) + '</strong>' +
              '</div>';
            }).join('')
          : '<div class="drv-section__title drv-mt-16">Chưa có lịch sử mua</div>');

      D.openModal(html, { title: c.name });

      document.getElementById('cd-close').addEventListener('click', D.closeModal);

      document.getElementById('cd-order').addEventListener('click', function () {
        try { sessionStorage.setItem('drv_pick_customer', String(c.id)); } catch (_) {}
        window.location.href = '/driver/ban-hang';
      });

      document.getElementById('cd-dir').addEventListener('click', function () {
        D.openDirections(c);
      });

      document.getElementById('cd-pay').addEventListener('click', async function () {
        var amount = await D.prompt('Thu tiền công nợ', 'Số tiền thu (đ)', String(c.debt || 0), {
          type: 'number', inputmode: 'numeric'
        });
        if (amount === null) return;
        var val = parseFloat(amount);
        if (!val || val <= 0) { D.toast('Số tiền không hợp lệ', 'warning'); return; }
        try {
          await D.api.payDebt(c.id, val, 'Thu tiền tại điểm giao');
          D.closeModal();
          D.toast('Đã ghi nhận thanh toán', 'success');
          load($('cust-search').value);
        } catch (err) { D.toast(err.message, 'error'); }
      });
    } catch (err) {
      D.toast(err.message, 'error');
    }
  }

  function createCustomer() {
    var gps = { lat: null, lng: null };

    var body = D.openSheet(
      '<div class="ds-field">' +
        '<label class="ds-label" for="nc-name">Tên khách *</label>' +
        '<input class="ds-input" id="nc-name" type="text" autocomplete="off" placeholder="VD: Quán nhậu A">' +
      '</div>' +

      '<div class="ds-field">' +
        '<label class="ds-label" for="nc-phone">Số điện thoại</label>' +
        '<input class="ds-input" id="nc-phone" type="tel" inputmode="tel" autocomplete="off" placeholder="0xxx xxx xxx">' +
      '</div>' +

      '<div class="ds-field">' +
        '<label class="ds-label" for="nc-address">Vị trí / Địa chỉ</label>' +
        '<input class="ds-input" id="nc-address" type="text" autocomplete="off" placeholder="Nhập địa chỉ hoặc bấm Lấy vị trí GPS">' +
        '<button class="ds-btn ds-btn--ghost ds-mt-2" id="nc-gps-btn" type="button">' +
          '<svg class="ico" aria-hidden="true"><use href="#i-map"></use></svg> Lấy vị trí GPS' +
        '</button>' +
        '<div id="nc-gps" class="ds-muted ds-mt-2"></div>' +
      '</div>' +

      '<div class="ds-field">' +
        '<button class="ds-btn ds-btn--ghost ds-btn--block" id="nc-toggle-prices" type="button" aria-expanded="false">' +
          '<span>Bảng giá riêng cho khách</span>' +
          '<svg class="ico" aria-hidden="true"><use href="#i-chevron-down"></use></svg>' +
        '</button>' +
        '<div id="nc-prices-wrap" hidden>' +
          '<p class="ds-muted ds-mt-2">Để trống = dùng giá chung ghi trong ô. Nhập giá nào thì đó là giá riêng của khách (giống trang admin).</p>' +
          '<div class="ds-list ds-mt-2" id="nc-price-list">' +
            '<div class="ds-loading">Đang tải sản phẩm…</div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="ds-btn-row ds-mt-4">' +
        '<button class="ds-btn ds-btn--ghost" id="nc-cancel" type="button">Huỷ</button>' +
        '<button class="ds-btn ds-btn--primary" id="nc-save" type="button">Tạo khách hàng</button>' +
      '</div>',
      { title: 'Thêm khách hàng mới' }
    );
    if (!body) return;

    function parsePrice(v) {
      var n = parseFloat(String(v || '').replace(/[^\d]/g, ''));
      return Number.isFinite(n) && n > 0 ? n : 0;
    }

    function loadPrices() {
      var box = $('nc-price-list');
      if (!box) return;
      D.api.products().then(function (res) {
        var products = (res && res.products) || [];
        if (!products.length) {
          box.innerHTML = '<div class="ds-empty">Chưa có sản phẩm nào</div>';
          return;
        }
        box.innerHTML = products.map(function (p) {
          var def = Number(p.sell_price) > 0 ? D.num(Math.round(Number(p.sell_price))) : '';
          return '<div class="ds-price-row">' +
            '<span class="ds-price-row__name">' + esc(p.name) + '</span>' +
            '<input class="ds-input ds-price-row__input" type="text" inputmode="numeric" ' +
              'data-product="' + p.id + '" value="" placeholder="' + esc(def) + '">' +
          '</div>';
        }).join('');
      }).catch(function () {
        if (box) box.innerHTML = '<div class="ds-empty">Không tải được sản phẩm</div>';
      });
    }

    var toggleBtn = $('nc-toggle-prices');
    var pricesWrap = $('nc-prices-wrap');
    var pricesLoaded = false;
    if (toggleBtn && pricesWrap) {
      toggleBtn.addEventListener('click', function () {
        var open = pricesWrap.hidden;
        pricesWrap.hidden = !open;
        toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open && !pricesLoaded) { pricesLoaded = true; loadPrices(); }
      });
    }

    $('nc-cancel').addEventListener('click', D.closeSheet);
    $('nc-save').addEventListener('click', async function () {
      var name = $('nc-name').value.trim();
      if (!name) { D.toast('Vui lòng nhập tên khách', 'warning'); $('nc-name').focus(); return; }
      var prices = {};
      document.querySelectorAll('#nc-price-list input[data-product]').forEach(function (input) {
        var v = parsePrice(input.value);
        if (v > 0) prices[input.getAttribute('data-product')] = v;
      });
      var saveBtn = $('nc-save');
      saveBtn.disabled = true;
      try {
        await D.api.createCustomer({
          name: name,
          phone: $('nc-phone').value.trim() || null,
          address: $('nc-address').value.trim() || null,
          lat: gps.lat,
          lng: gps.lng,
          prices: prices
        });
        D.closeSheet();
        D.toast('Đã tạo khách hàng', 'success');
        load($('cust-search').value);
      } catch (err) {
        D.toast(err.message, 'error');
        saveBtn.disabled = false;
      }
    });

    // ── GPS: tự lấy khi mở form (tài xế đang đứng tại điểm giao) ─────────
    // và cho bấm lại nếu lần đầu bị từ chối / chưa có quyền.
    function captureGps() {
      return captureGpsIntoAddress(gps);
    }
    var gpsBtn = $('nc-gps-btn');
    if (gpsBtn) gpsBtn.addEventListener('click', captureGps);
    captureGps();
  }

  /**
   * Lấy tọa độ hiện tại → tra địa chỉ (server reverse-geocode) → điền vào ô
   * "Địa chỉ" nếu người dùng chưa tự nhập. `gps` là object {lat,lng} giữ
   * tọa độ để gửi kèm khi tạo khách (server tự tra lại nếu thiếu địa chỉ).
   */
  async function captureGpsIntoAddress(gps) {
    var gpsEl = $('nc-gps');
    var addressEl = $('nc-address');
    if (!gpsEl || !addressEl) return;

    if (!navigator.geolocation) {
      gpsEl.textContent = 'Thiết bị không hỗ trợ GPS — vui lòng nhập địa chỉ tay.';
      return;
    }

    gpsEl.textContent = 'Đang lấy vị trí GPS…';
    try {
      var pos = await new Promise(function (resolve, reject) {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 30000
        });
      });
      var lat = pos.coords.latitude;
      var lng = pos.coords.longitude;
      if (gps) { gps.lat = lat; gps.lng = lng; }

      gpsEl.textContent = lat.toFixed(5) + ', ' + lng.toFixed(5) + ' — đang tra địa chỉ…';

      var res = await fetch('/api/geocode/reverse?lat=' + lat + '&lng=' + lng);
      var data = await res.json().catch(function () { return {}; });

      if (data.success && data.address) {
        if (!addressEl.value.trim()) addressEl.value = data.address;
        gpsEl.textContent = '✓ GPS: ' + lat.toFixed(5) + ', ' + lng.toFixed(5) + ' — đã điền địa chỉ từ GPS';
      } else {
        gpsEl.textContent = 'GPS: ' + lat.toFixed(5) + ', ' + lng.toFixed(5) + ' — chưa tra được địa chỉ, nhập tay giúp nhé';
      }
    } catch (err) {
      gpsEl.textContent = 'Không lấy được vị trí GPS — vui lòng nhập địa chỉ tay.';
    }
  }

  function debounce(fn, ms) {
    var t;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  async function init() {
    await D.requireAuth();

    // Dựng shell dùng chung (app bar + main + bottom nav)
    window.DrvShell.mount({
      key: 'customers',
      icon: 'i-users',
      title: 'Khách hàng',
      content: markup()
    });

    D.setupHeader();
    load();

    $('cust-search').addEventListener('input', debounce(function () {
      load($('cust-search').value.trim());
    }, 280));

    $('btn-new-cust').addEventListener('click', createCustomer);

    $('cust-list').addEventListener('click', function (e) {
      var item = e.target.closest('[data-cust-id]');
      if (!item) return;
      openDetail(parseInt(item.getAttribute('data-cust-id')));
    });
  }

  init();
})();
