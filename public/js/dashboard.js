// Dashboard Page JavaScript
// Tách riêng để dễ bảo trì và cache
// formatVND đã được định nghĩa trong format.js

let _warningOpen = false;

function toggleWarning() {
  const content = document.getElementById('warningContent');
  const icon = document.getElementById('warningIcon');
  if (!content || !icon) return;
  _warningOpen = !_warningOpen;
  content.classList.toggle('open', _warningOpen);
  icon.classList.toggle('up', _warningOpen);
}

/**
 * Hiển thị số tiền: .money > .value + .unit + phân cấp màu (unified.css).
 * @param {HTMLElement|null} el
 * @param {number} amount
 * @param {'success'|'profit'|'danger'|'neutral'|'primary'} kind — primary = tổng tiền màu brand (chart)
 * @param {{ size?: 'lg'|'stat', compact?: boolean, omitUnit?: boolean }} [opts] compact = ô biểu đồ nhỏ; omitUnit = không hiện "đ" (số bình bán ra)
 */
function setMoneyAmount(el, amount, kind, opts) {
  if (!el || typeof Format === 'undefined') return;
  opts = opts || {};
  var sizeMod = 'money--kpi-stat';
  if (opts.compact) sizeMod = 'money--chart-mini';
  else if (opts.size === 'lg') sizeMod = 'money--kpi-hero';

  var kindClass = {
    success: 'money-success',
    profit: 'money-profit',
    danger: 'money-danger',
    neutral: 'money-neutral',
    primary: 'money-chart-primary'
  }[kind] || 'money-success';

  var unitHtml = opts.omitUnit ? '' : '<span class="unit">đ</span>';

  el.className = 'min-w-0 text-center w-full';
  el.innerHTML =
    '<div class="money ' + sizeMod + ' ' + kindClass + '">' +
      '<span class="value">' + Format.number(amount) + '</span>' +
      unitHtml +
    '</div>';
}

function initDashboard(data) {
  // Set today's date in header
  const dateEl = document.getElementById('dashboardDate');
  if (dateEl) {
    const now = new Date();
    const days = ['Chủ Nhật','Thứ Hai','Thứ Ba','Thứ Tư','Thứ Năm','Thứ Sáu','Thứ Bảy'];
    dateEl.textContent = days[now.getDay()] + ', ' +
      now.getDate().toString().padStart(2,'0') + '/' +
      (now.getMonth()+1).toString().padStart(2,'0') + '/' +
      now.getFullYear();
  }

  // Helper function to safely set text content
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };

  // Today's revenue
  const todayRevenue = data.todayStats?.revenue || 0;
  const todayRevenueEl = document.getElementById('todayRevenue');
  if (todayRevenueEl) {
    if (todayRevenue === 0) {
      todayRevenueEl.textContent = 'Chưa có dữ liệu hôm nay';
      todayRevenueEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else {
      // Cùng cỡ số với ô vỏ bình (text-2xl), không dùng hàng phụ “bình”
      setMoneyAmount(todayRevenueEl, todayRevenue, 'success', { size: 'lg' });
    }
  }

  // Today's units sold — cùng cỡ/màu với Doanh thu, không đơn vị "bình"
  const todayUnits = data.todayUnits?.units || 0;
  const todayUnitsEl = document.getElementById('todayUnits');
  if (todayUnitsEl) {
    if (todayUnits === 0) {
      todayUnitsEl.textContent = 'Chưa có dữ liệu hôm nay';
      todayUnitsEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else {
      setMoneyAmount(todayUnitsEl, todayUnits, 'success', { size: 'lg', omitUnit: true });
    }
  }

  // Net profit today (profit - expenses)
  const todayProfit = (data.todayStats?.profit || 0) - (data.expenses?.today || 0);
  const todayProfitEl = document.getElementById('todayProfit');
  if (todayProfitEl) {
    if (todayProfit === 0) {
      todayProfitEl.textContent = 'Chưa có dữ liệu hôm nay';
      todayProfitEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else if (todayProfit > 0) {
      setMoneyAmount(todayProfitEl, todayProfit, 'profit', { size: 'stat' });
    } else {
      setMoneyAmount(todayProfitEl, todayProfit, 'danger', { size: 'stat' });
    }
  }

  // Today's expenses
  const todayExpenseAmt = data.expenses?.today || 0;
  const todayExpenseEl = document.getElementById('todayExpense');
  if (todayExpenseEl) {
    if (todayExpenseAmt === 0) {
      todayExpenseEl.textContent = 'Không có chi phí hôm nay';
      todayExpenseEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else {
      setMoneyAmount(todayExpenseEl, todayExpenseAmt, 'danger', { size: 'stat' });
    }
  }

  // Net profit this month (profit - expenses)
  const monthProfit = (data.monthStats?.profit || 0) - (data.expenses?.month || 0);
  const monthProfitEl = document.getElementById('monthProfit');
  if (monthProfitEl) {
    if (monthProfit === 0) {
      monthProfitEl.textContent = 'Chưa có dữ liệu';
      monthProfitEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else if (monthProfit > 0) {
      setMoneyAmount(monthProfitEl, monthProfit, 'profit', { size: 'stat' });
    } else {
      setMoneyAmount(monthProfitEl, monthProfit, 'danger', { size: 'stat' });
    }
  }

  // Month's expenses
  const monthExpenseAmt = data.expenses?.month || 0;
  const monthExpenseEl = document.getElementById('monthExpense');
  if (monthExpenseEl) {
    if (monthExpenseAmt === 0) {
      monthExpenseEl.textContent = 'Không có chi phí';
      monthExpenseEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else {
      setMoneyAmount(monthExpenseEl, monthExpenseAmt, 'danger', { size: 'stat' });
    }
  }

  const todayOrders = Number(data.todayStats && data.todayStats.orders) || 0;
  const todayOrdersEl = document.getElementById('todayOrders');
  if (todayOrdersEl) {
    if (todayOrders === 0) {
      todayOrdersEl.textContent = 'Chưa có đơn hôm nay';
      todayOrdersEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else {
      todayOrdersEl.textContent = String(todayOrders);
      todayOrdersEl.className = 'kpi-card-value';
    }
  }

  const monthRevenue = (data.monthStats && data.monthStats.revenue) || 0;
  const monthRevenueEl = document.getElementById('monthRevenue');
  if (monthRevenueEl) {
    if (monthRevenue === 0) {
      monthRevenueEl.textContent = 'Chưa có doanh thu tháng này';
      monthRevenueEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else {
      setMoneyAmount(monthRevenueEl, monthRevenue, 'success', { size: 'lg' });
    }
  }

  const monthUnits = (data.monthUnits && data.monthUnits.units) || (data.monthStats && data.monthStats.units) || 0;
  const monthUnitsEl = document.getElementById('monthUnits');
  if (monthUnitsEl) {
    if (monthUnits === 0) {
      monthUnitsEl.textContent = 'Chưa có sản lượng tháng này';
      monthUnitsEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else {
      setMoneyAmount(monthUnitsEl, monthUnits, 'success', { size: 'stat', omitUnit: true });
    }
  }

  const lowCount = (data.lowStockProducts && data.lowStockProducts.length) || 0;
  const lowEl = document.getElementById('dashLowStock');
  if (lowEl) {
    if (lowCount === 0) {
      lowEl.textContent = 'Không có hàng sắp hết';
      lowEl.className = 'text-base font-medium text-muted italic text-center w-full';
    } else {
      lowEl.textContent = String(lowCount);
      lowEl.className = 'kpi-card-value red';
    }
  }

  loadDashboardDebt();

  // Set keg stats - from keg state API
  if (data.kegState) {
    const inventory = data.kegState.inventory || 0;
    const emptyCollected = data.kegState.emptyCollected || 0;
    const customerHolding = data.kegState.customerHolding || 0;
    const lostKegs = data.kegState.lostKegs || 0;
    const total = data.kegState.total || 0;
    
    setText('kegInventory', inventory);
    setText('kegEmptyCollected', emptyCollected);
    setText('kegCustomerHolding', customerHolding);
    setText('kegLost', lostKegs);
    setText('kegTotal', total);
    _lostKegCustomers = data.kegState.lostCustomers || [];

    const lostEl = document.getElementById('kegLost');
    if (lostEl) {
      lostEl.style.color = lostKegs > 0 ? 'var(--red)' : 'var(--text-muted)';
    }

    // Số vỏ rỗng ÂM = đang "tạm ứng" vỏ trước nhà máy (đã lấy vỏ đầy về
    // nhưng chưa thu được vỏ rỗng từ khách) → tô đỏ + tooltip giải thích.
    const emptyEl = document.getElementById('kegEmptyCollected');
    if (emptyEl) {
      if (emptyCollected < 0) {
        emptyEl.style.color = 'var(--red)';
        emptyEl.title = 'Đang tạm ứng ' + Math.abs(emptyCollected) +
          ' vỏ trước nhà máy (lấy vỏ đầy về nhưng chưa thu được vỏ rỗng từ khách)';
      } else {
        emptyEl.style.color = '';
        emptyEl.title = 'Vỏ rỗng đã thu về, chờ nạp lại';
      }
    }
    const emptyCard = emptyEl ? emptyEl.closest('.kpi-card') : null;
    if (emptyCard) {
      emptyCard.style.setProperty('--card-accent', emptyCollected < 0 ? 'var(--red)' : 'var(--warning)');
      emptyCard.style.setProperty('--card-accent-dim', emptyCollected < 0 ? 'var(--red-dim)' : 'var(--warning-dim)');
    }

    // % theo 3 ô Kho/Khách/Rỗng (tổng hiển thị); TỔNG VỎ có thể nhỏ hơn khi kho âm
    const sumCards = inventory + emptyCollected + customerHolding;
    const pctBase = sumCards > 0 ? sumCards : (total > 0 ? total : 1);
    const inventoryPct = Math.round((inventory / pctBase) * 100);
    const emptyPct = Math.round((emptyCollected / pctBase) * 100);
    const customerPct = Math.round((customerHolding / pctBase) * 100);
    
    setText('kegInventoryPct', inventoryPct + '%');
    setText('kegEmptyCollectedPct', emptyPct + '%');
    setText('kegCustomerHoldingPct', customerPct + '%');
  } else {
    // Fallback to old format
    setText('kegCustomerHolding', data.kegStats?.atCustomers || 0);
  }
  
  // Store for later use
  window.dashboardData = {
    ...data
  };
  
  // Render low stock (threshold from settings)
  if (data.lowStockProducts && data.lowStockProducts.length > 0) {
    const section = document.getElementById('lowStockSection');
    const list = document.getElementById('lowStockList');
    const header = document.getElementById('lowStockHeader');
    if (section) section.classList.remove('hidden');
    if (header && data.stockLowThreshold) {
      header.textContent = ' Hàng sắp hết (dưới ' + data.stockLowThreshold + ')';
    }
    if (list) {
      list.innerHTML = data.lowStockProducts.map(p =>
        '<div class="dsh-sale-row" style="padding:10px 0;">' +
          '<div class="dsh-sale-row-left">' +
            '<div class="text-sm font-semibold" style="color:var(--text-primary);">' + p.name + '</div>' +
          '</div>' +
          '<div class="font-bold tabular-nums" style="color:var(--red);font-size:14px;flex-shrink:0;">' + p.stock + ' bình</div>' +
        '</div>'
      ).join('');
    }
  }
  
  // Render KPI alerts (khách tháng trước dưới mức Kỳ vọng bình/tháng chung)
  if (data.kpiAlerts && data.kpiAlerts.length > 0) {
    const section = document.getElementById('customerAlertsSection');
    const list = document.getElementById('customerAlertsList');
    const badge = document.getElementById('warningBadge');
    if (section) section.classList.remove('hidden');
    if (badge) badge.textContent = data.kpiAlerts.length;
    if (list) {
      list.innerHTML = data.kpiAlerts.map(c => {
        const prevQty = Math.round(Number(c.prev_month_qty) || 0);
        const phoneBtn = c.phone ? '<a href="tel:' + c.phone + '" class="text-success shrink-0"><svg class="ico" aria-hidden="true"><use href="#i-phone"></use></svg></a>' : '';
        return '<div class="dsh-sale-row">' +
          '<div class="dsh-sale-row-left">' +
            '<a href="/customers/' + c.id + '" class="dsh-customer-name">' + c.name + '</a>' +
            phoneBtn +
          '</div>' +
          '<div class="text-warning font-semibold tabular-nums">' + prevQty + ' bình</div>' +
        '</div>';
      }).join('');
    }
  }
  
  // Render báo cáo vỏ thu - tiền mặt thu của từng tài xế
  renderDriverCollectionReport(data.driverCollectionReport);

  // Render promotion widgets
  if (data.promoStats) {
    const ps = data.promoStats;
    const widgets = document.getElementById('promoWidgets');
    const label = document.getElementById('promoSectionLabel');
    const nearList = document.getElementById('promoNearTierList');
    if (widgets) widgets.classList.remove('hidden');
    if (label) label.classList.remove('hidden');
    setText('promoNewShopCount', ps.activeNewShops || 0);
    setText('promoFreeLitersMonth', ps.freeLitersMonth || 0);
    setText('promoNearTierCount', ps.nearTierCount || 0);
    setText('promoCostMonth', ps.promoCostMonth || 0);
    if (nearList && ps.nearTierCustomers && ps.nearTierCustomers.length > 0) {
      nearList.classList.remove('hidden');
      nearList.innerHTML = '<div class="section-title">Khách gần đạt thưởng</div><div class="card">' +
        ps.nearTierCustomers.slice(0, 5).map(function(c) {
          return '<div class="dsh-sale-row">' +
            '<div class="dsh-sale-row-left">' +
              '<div class="dsh-customer-name">' + c.name + '</div>' +
              '<div class="dsh-sale-date">' + c.monthlyLiters + 'L tháng này — còn ' + c.litersToNext + 'L đến ' + c.nextTier + '</div>' +
            '</div>' +
            '<div class="dsh-sale-money"><span class="badge badge-warning">' + c.progressPct + '%</span></div>' +
          '</div>';
        }).join('') + '</div>';
    }
  }
}

/**
 * Render báo cáo "Vỏ thu - Tiền mặt - Hàng cần giao" của từng tài xế.
 * Thay thế chart doanh thu + mục "Bán gần đây" (2026-11-29).
 *
 * @param {object} report - data.driverCollectionReport từ /dashboard/data
 */
var _driverCollectionReport = null;
var _lostKegCustomers = [];

function renderLostKegModal() {
  var body = document.getElementById('kegLostModalBody');
  var summary = document.getElementById('kegLostModalSummary');
  if (!body) return;
  var rows = _lostKegCustomers || [];
  if (summary) {
    var totalKegs = rows.reduce(function (sum, row) { return sum + (Number(row.kegs) || 0); }, 0);
    summary.innerHTML =
      '<div class="modal-detail__stat">' +
        '<div class="modal-detail__stat-label">Tổng vỏ thất lạc</div>' +
        '<div class="modal-detail__stat-value ds-num" style="color:var(--red);">' + Format.number(totalKegs) + ' <span class="modal-detail__unit">vỏ</span></div>' +
      '</div>' +
      '<div class="modal-detail__stat">' +
        '<div class="modal-detail__stat-label">Số khách</div>' +
        '<div class="modal-detail__stat-value ds-num">' + Format.number(rows.length) + ' <span class="modal-detail__unit">khách</span></div>' +
      '</div>';
  }
  if (!rows.length) {
    body.innerHTML = '<div class="modal-detail__empty">Không có vỏ thất lạc</div>';
    return;
  }
  body.innerHTML = '<div class="modal-detail__list">' + rows.map(function (row, index) {
    return '<div class="modal-detail__row">' +
      '<span class="modal-detail__index ds-num">' + (index + 1) + '</span>' +
      '<span class="modal-detail__name">' + escapeHtml(row.name) + '</span>' +
      '<span class="modal-detail__amount ds-num modal-detail__amount--danger">' + Format.number(row.kegs || 0) + ' <span class="modal-detail__unit">vỏ</span></span>' +
    '</div>';
  }).join('') + '</div>';
}

function closeLostKegModal() {
  var modal = document.getElementById('kegLostModal');
  if (modal) modal.classList.add('hidden');
}

function openLostKegModal() {
  renderLostKegModal();
  var modal = document.getElementById('kegLostModal');
  if (modal) modal.classList.remove('hidden');
}

function bindLostKegModal() {
  var card = document.getElementById('kegLostCard');
  if (card && card.dataset.bound !== '1') {
    card.dataset.bound = '1';
    card.addEventListener('click', function (event) {
      event.preventDefault();
      openLostKegModal();
    });
  }
  // Phòng trường hợp PWA giữ bản HTML/JS cũ hoặc listener bị mất sau khi
  // re-render: ủy quyền 1 lần trên document, tự tìm thẻ theo id khi chạm.
  // Chỉ xử lý đúng nút #kegLostCard, không ảnh hưởng thẻ KPI khác.
  if (document.documentElement.dataset.lostKegDelegated !== '1') {
    document.documentElement.dataset.lostKegDelegated = '1';
    document.addEventListener('click', function (event) {
      if (event.defaultPrevented) return;
      var target = event.target && event.target.closest
        ? event.target.closest('#kegLostCard')
        : null;
      if (!target) return;
      event.preventDefault();
      openLostKegModal();
    });
  }
  var modal = document.getElementById('kegLostModal');
  if (!modal || modal.dataset.bound === '1') return;
  modal.dataset.bound = '1';
  modal.addEventListener('click', function (event) {
    if (event.target === modal) closeLostKegModal();
  });
  var closeBtn = document.getElementById('kegLostModalClose');
  if (closeBtn) closeBtn.addEventListener('click', closeLostKegModal);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !modal.classList.contains('hidden')) closeLostKegModal();
  });
}

function renderDriverCashModal(report) {
  var data = report || {};
  var dateEl = document.getElementById('driverCashModalDate');
  var summary = document.getElementById('driverCashModalSummary');
  var body = document.getElementById('driverCashModalBody');
  if (dateEl) {
    dateEl.textContent = data.date ? ('Ngày ' + data.date) : '';
    dateEl.classList.toggle('hidden', !data.date);
  }
  if (!body) return;

  var groups = data.cashFromCustomers || [];
  var grandTotal = groups.reduce(function (sum, group) { return sum + (Number(group.total) || 0); }, 0);
  var lineCount = groups.reduce(function (sum, group) { return sum + ((group.lines || []).length); }, 0);
  if (summary) {
    summary.innerHTML =
      '<div class="modal-detail__stat">' +
        '<div class="modal-detail__stat-label">Tổng tiền mặt</div>' +
        '<div class="modal-detail__stat-value ds-num" style="color:var(--brand-accent);">' + Format.number(grandTotal) + 'đ</div>' +
      '</div>' +
      '<div class="modal-detail__stat">' +
        '<div class="modal-detail__stat-label">Tài xế / khách</div>' +
        '<div class="modal-detail__stat-value ds-num">' + Format.number(groups.length) + ' / ' + Format.number(lineCount) + '</div>' +
      '</div>';
  }
  if (!groups.length) {
    body.innerHTML = '<div class="modal-detail__empty">Chưa thu tiền mặt trong ngày này</div>';
    return;
  }

  body.innerHTML = '<div class="modal-detail__groups">' + groups.map(function (group) {
    var lines = (group.lines || []).map(function (line) {
      return '<div class="modal-detail__row">' +
        '<span class="modal-detail__name">' + escapeHtml(line.customerName) + '</span>' +
        '<span class="modal-detail__amount ds-num">' + Format.number(line.amount || 0) + 'đ</span>' +
      '</div>';
    }).join('');
    return '<section class="modal-detail__group">' +
      '<div class="modal-detail__group-head">' +
        '<svg class="ico" aria-hidden="true"><use href="#i-user"></use></svg>' +
        '<span class="modal-detail__group-title">' + escapeHtml(group.fullName || group.username) + '</span>' +
        '<span class="modal-detail__group-count ds-num">' + (group.lines || []).length + ' khách</span>' +
      '</div>' +
      '<div class="modal-detail__list">' + lines + '</div>' +
      '<div class="modal-detail__subtotal">' +
        '<span>Cộng</span>' +
        '<span class="ds-num">' + Format.number(group.total || 0) + 'đ</span>' +
      '</div>' +
    '</section>';
  }).join('') + '</div>';
}

function closeDriverCashModal() {
  var modal = document.getElementById('driverCashModal');
  if (modal) modal.classList.add('hidden');
}

function openDriverCashModal() {
  renderDriverCashModal(_driverCollectionReport);
  var modal = document.getElementById('driverCashModal');
  if (modal) modal.classList.remove('hidden');
}

function bindDriverCashModal() {
  var card = document.getElementById('driverReportCashCard');
  if (card && card.dataset.bound !== '1') {
    card.dataset.bound = '1';
    card.addEventListener('click', function (event) {
      event.preventDefault();
      openDriverCashModal();
    });
  }

  var modal = document.getElementById('driverCashModal');
  if (!modal || modal.dataset.bound === '1') return;
  modal.dataset.bound = '1';
  modal.addEventListener('click', function (event) {
    if (event.target === modal) closeDriverCashModal();
  });
  var closeBtn = document.getElementById('driverCashModalClose');
  if (closeBtn) closeBtn.addEventListener('click', closeDriverCashModal);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !modal.classList.contains('hidden')) closeDriverCashModal();
  });
}

function renderDriverCollectionReport(report) {
  var data = report || {};
  _driverCollectionReport = data;
  bindDriverCashModal();

  var openModal = document.getElementById('driverCashModal');
  if (openModal && !openModal.classList.contains('hidden')) renderDriverCashModal(data);

  var body = document.getElementById('driverReportBody');
  if (!body) return;
  var drivers = data.drivers || [];
  var totals = data.totals || {};

  // Ô chọn ngày — mặc định là ngày trong báo cáo (ngày nghiệp vụ hôm nay)
  var dateInput = document.getElementById('driverReportDate');
  if (dateInput && !dateInput.value) {
    dateInput.value = data.date || '';
  }
  bindDriverReportDatePicker();

  var label = document.getElementById('driverReportLabel');
  if (label) {
    label.textContent = data.date ? ('Ngày ' + data.date) : '';
  }

  // Tổng
  var totalKegs = document.getElementById('driverReportTotalKegs');
  if (totalKegs) totalKegs.textContent = Format.number(totals.kegsCollected || 0);

  var totalCash = document.getElementById('driverReportTotalCash');
  if (totalCash) {
    totalCash.innerHTML =
      '<div class="money money--kpi-stat money-chart-primary">' +
        '<span class="value">' + Format.number(totals.cashCollected || 0) + '</span>' +
        '<span class="unit">đ</span>' +
      '</div>';
  }

  var totalLiters = document.getElementById('driverReportTotalLiters');
  if (totalLiters) totalLiters.textContent = Format.number(totals.litersToDeliver || 0);

  if (!drivers.length) {
    body.innerHTML =
      '<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:16px;">' +
      'Chưa có dữ liệu thu vỏ / tiền mặt trong ngày này</td></tr>';
    return;
  }

  body.innerHTML = drivers.map(function (d) {
    var name = d.fullName || d.username;
    var lockedBadge = d.locked
      ? ' <span class="badge badge-warning">Đã khoá</span>'
      : '';
    var kegs = d.kegsCollected || 0;
    var cash = d.cashCollected || 0;

    return '<tr class="driver-report-row">' +
      '<td class="driver-report-cell-name" style="text-align:left;">' +
        '<div style="font-weight:600;color:var(--text-primary);">' + escapeHtml(name) + lockedBadge + '</div>' +
        '<div style="font-size:11px;color:var(--text-muted);">@' + escapeHtml(d.username) + '</div>' +
      '</td>' +
      '<td class="driver-report-cell-kegs" style="text-align:right;font-weight:600;color:' + (kegs > 0 ? 'var(--green)' : 'var(--text-muted)') + ';">' +
        Format.number(kegs) + ' vỏ' +
      '</td>' +
      '<td class="driver-report-cell-cash" style="text-align:right;font-weight:600;color:' + (cash > 0 ? 'var(--primary)' : 'var(--text-muted)') + ';">' +
        Format.number(cash) + ' đ' +
      '</td>' +
      '<td class="driver-report-cell-goods" style="text-align:left;">' + renderDriverGoods(d.goods || []) + '</td>' +
    '</tr>';
  }).join('');
}

/**
 * Render TỔNG TỪNG LOẠI HÀNG cần giao hôm nay của tài xế (để xuất kho).
 * Ví dụ: "Bia Bom Vàng 350l · Bia Bom Đen 50l · Bia Pet (Chai Nhựa) 80l"
 *
 * @param {Array} goods - mảng {name, slug, type, qty}
 * @returns {string} HTML
 */
function renderDriverGoods(goods) {
  if (!goods || !goods.length) {
    return '<span style="color:var(--text-muted);font-size:12px;">—</span>';
  }

  return goods.map(function (g) {
    return '<div style="font-size:12px;line-height:1.5;">' +
      '<span style="font-weight:600;color:var(--text-secondary);">' + escapeHtml(g.name) + '</span> ' +
      '<span style="color:var(--warning);font-weight:700;">' + Format.number(g.qty || 0) + 'l</span>' +
    '</div>';
  }).join('');
}

function loadDashboardDebt() {
  const debtEl = document.getElementById('dashTotalDebt');
  const countEl = document.getElementById('dashDebtCustomers');
  if (!debtEl && !countEl) return;
  const run = (typeof authFetch === 'function') ? authFetch : fetch;
  run('/api/debts/summary', { cache: 'no-store' })
    .then(function (res) { return res.json(); })
    .then(function (body) {
      const d = body && body.data ? body.data : {};
      const total = Number(d.total_debt) || 0;
      const count = Number(d.debt_customers) || 0;
      if (debtEl) {
        if (total === 0) {
          debtEl.textContent = 'Không có công nợ';
          debtEl.className = 'text-base font-medium text-muted italic text-center w-full';
        } else {
          setMoneyAmount(debtEl, total, 'danger', { size: 'stat' });
        }
      }
      if (countEl) {
        if (count === 0) {
          countEl.textContent = 'Không có khách nợ';
          countEl.className = 'text-base font-medium text-muted italic text-center w-full';
        } else {
          countEl.textContent = String(count);
          countEl.className = 'kpi-card-value';
        }
      }
    })
    .catch(function () {
      if (debtEl) {
        debtEl.textContent = 'Chưa tải được công nợ';
        debtEl.className = 'text-base font-medium text-muted italic text-center w-full';
      }
    });
}

/** Escape HTML (tên tài xế / username có thể chứa ký tự lạ). */
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Tải lại báo cáo vỏ thu - tiền mặt thu theo ngày được chọn.
 * @param {string} date - YYYY-MM-DD
 */
function loadDriverCollectionReport(date) {
  var body = document.getElementById('driverReportBody');
  if (body && !body.dataset.loaded) {
    body.innerHTML =
      '<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:16px;">Đang tải...</td></tr>';
  }
  var url = '/api/admin/driver-staff/collection-report';
  if (date) url += '?date=' + encodeURIComponent(date);

  fetch(url, { cache: 'no-store' })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (data) {
      renderDriverCollectionReport(data);
    })
    .catch(function () {
      var b = document.getElementById('driverReportBody');
      if (b) {
        b.innerHTML =
          '<tr><td colspan="4" style="text-align:center;color:var(--red);padding:16px;">' +
          'Lỗi tải báo cáo</td></tr>';
      }
    });
}

let _dashboardRefreshTimer = null;
let _dashboardRefreshInFlight = false;

// Ô chọn ngày của báo cáo tài xế — đổi ngày → tải lại báo cáo.
function bindDriverReportDatePicker() {
  var dateInput = document.getElementById('driverReportDate');
  if (!dateInput || dateInput.dataset.bound === '1') return;
  dateInput.dataset.bound = '1';
  dateInput.addEventListener('change', function () {
    loadDriverCollectionReport(dateInput.value);
  });
}

function shouldRefreshDashboardEntity(entity) {
  if (!entity) return true;
  return entity === 'sale' || entity === 'expense' || entity === 'customer' || entity === 'product' || entity === 'purchase' || entity === 'sync';
}

function refreshDashboardFromMutation(reason) {
  if (_dashboardRefreshInFlight) return;
  _dashboardRefreshInFlight = true;
  // silenced

  fetch('/dashboard/data', { cache: 'no-store' })
    .then(function(r) {
      if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
      return r.json();
    })
    .then(function(data) {
      initDashboard(data);
    })
    .catch(function(e) {
      // silenced
    })
    .finally(() => {
      _dashboardRefreshInFlight = false;
    });
}

function queueDashboardRefresh(reason) {
  clearTimeout(_dashboardRefreshTimer);
  _dashboardRefreshTimer = setTimeout(function() {
    refreshDashboardFromMutation(reason || 'mutation');
  }, 180);
}

  // Realtime từ máy khác: realtime.js phát `realtime:refetch`, không phát
  // `data:mutated`. Khác tab sẽ không tự cập nhật nếu chỉ nghe event cũ.
  window.addEventListener('realtime:refetch', function (evt) {
    const detail = evt && evt.detail ? evt.detail : {};
    const entities = Array.isArray(detail.entities) ? detail.entities : [];
    if (entities.length === 0 ||
        entities.indexOf('all') !== -1 ||
        entities.indexOf('orders') !== -1 ||
        entities.indexOf('sales') !== -1 ||
        entities.indexOf('dashboard') !== -1) {
      queueDashboardRefresh('realtime');
    }
  });

window.addEventListener('data:mutated', function(evt) {
  const detail = evt && evt.detail ? evt.detail : {};
  if (!shouldRefreshDashboardEntity(detail.entity)) return;
  queueDashboardRefresh(detail.entity || 'mutation');
});

function shouldRefreshDashboardPath(pathname) {
  if (!pathname) return false;
  return pathname.indexOf('/api/sales') === 0 ||
    pathname.indexOf('/api/expenses') === 0 ||
    pathname.indexOf('/api/purchases') === 0 ||
    pathname.indexOf('/api/customers') === 0 ||
    pathname.indexOf('/api/products') === 0 ||
    pathname.indexOf('/api/kegs') === 0 ||
    pathname.indexOf('/dashboard/data') === 0 ||
    pathname.indexOf('/report/data') === 0;
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', function(event) {
    const data = event && event.data ? event.data : {};
    if (data.type !== 'DATA_INVALIDATED') return;
    if (!shouldRefreshDashboardPath(data.path || '')) return;
    queueDashboardRefresh('sw:' + (data.path || 'unknown'));
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', function () {
    bindDriverCashModal();
    bindLostKegModal();
  });
} else {
  bindDriverCashModal();
  bindLostKegModal();
}