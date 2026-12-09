/**
 * Phiếu lương chi tiết (Sales + tài xế) — dựng HTML, không phụ thuộc DOM.
 * Dùng được ở browser (window.Payslip) và Jest (module.exports).
 *
 * Không tính toán lại lương: chỉ trình bày số liệu do server tính sẵn.
 */
var Payslip = (function () {
  'use strict';

  var COMPANY = 'Bia Tươi Gia Huy';

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function money(v) {
    var n = Number(v);
    if (v === null || v === undefined || v === '' || isNaN(n)) return '0 đ';
    return new Intl.NumberFormat('vi-VN').format(Math.round(n)) + ' đ';
  }

  function monthTitle(year, month) {
    return 'Tháng ' + Number(month) + '/' + Number(year);
  }

  function header(input) {
    return (
      '<div class="payslip__company">' + esc(COMPANY) + '</div>' +
      '<div class="payslip__title">PHIẾU LƯƠNG</div>' +
      '<div class="payslip__period">' + esc(monthTitle(input.year, input.month)) + '</div>' +
      '<div class="payslip__meta">' +
        row('Họ tên', input.name) +
        row('Chức vụ', input.role) +
      '</div>'
    );
  }

  function row(label, value, opts) {
    opts = opts || {};
    return (
      '<div class="payslip__row' + (opts.total ? ' payslip__row--total' : '') + '">' +
        '<span class="payslip__label">' + esc(label) + '</span>' +
        '<span class="payslip__value">' + (opts.raw ? value : esc(value)) + '</span>' +
      '</div>'
    );
  }

  function moneyRow(label, value, opts) {
    return row(label, money(value), Object.assign({ raw: true }, opts || {}));
  }

  function signatures() {
    return (
      '<div class="payslip__sign">' +
        '<div>Người lập phiếu<br><br><br>………………</div>' +
        '<div>Người nhận<br><br><br>………………</div>' +
      '</div>'
    );
  }

  function footer(isPaid) {
    return (
      (isPaid ? '<div class="payslip__row" style="justify-content:center;font-weight:700;">Đã thanh toán</div>' : '') +
      '<div class="payslip__note">Phiếu xem trước khi thanh toán. Trạng thái thanh toán chỉ thay đổi khi quản lý đánh dấu “Đã trả”.</div>'
    );
  }

  var PRODUCT_LABELS = { keg: 'Keg (bồn)', pet: 'Pet (chai nhựa)', bottle: 'Chai', box: 'Thùng', other: 'Khác' };

  function sales(input) {
    var s = input.salary || {};
    var body = header({ year: input.year, month: input.month, name: input.staffName, role: 'Nhân viên Sales' });

    body += row('Tổng lít bán được', (Number(s.totalLiters) || 0) + ' L');

    var byType = s.byProductType || {};
    Object.keys(byType).forEach(function (key) {
      var t = byType[key] || {};
      body += row(
        '• ' + (PRODUCT_LABELS[key] || PRODUCT_LABELS.other),
        (Number(t.liters) || 0) + ' L → ' + money(t.salary)
      );
    });

    body += moneyRow('Lương theo sản lượng', s.totalSalary);
    body += moneyRow('Hoa hồng mở cửa hàng' + (s.newCustomersCount ? ' (' + s.newCustomersCount + ' khách đạt)' : ''), s.commissionAmount);
    body += moneyRow('TỔNG CẦN TRẢ', s.totalAmount, { total: true });

    return '<div class="payslip">' + body + signatures() + footer(s.isPaid) + '</div>';
  }

  function driver(input) {
    var s = input.salary || {};
    var advances = input.advances || [];
    var body = header({ year: input.year, month: input.month, name: input.driverName, role: 'Tài xế' });

    var standard = Number(s.standardWorkDays) || 26;
    body += moneyRow('Lương cố định / tháng', s.baseSalary);
    body += moneyRow('Lương 1 ngày (÷ ' + standard + ')', s.dailyRate);
    body += row('Số ngày làm', (Number(s.workDays) || 0) + ' / ' + standard + ' ngày');
    body += moneyRow('Lương theo ngày làm', s.proratedBase);
    body += moneyRow('Thưởng', s.bonus);
    body += moneyRow('Phạt / trừ', s.deduction);

    var gross = s.grossTotal;
    if (gross === null || gross === undefined) {
      gross = (Number(s.proratedBase) || 0) + (Number(s.bonus) || 0) - (Number(s.deduction) || 0);
    }
    body += moneyRow('Tổng trước ứng', gross);

    var activeAdvances = advances.filter(function (a) { return a && a.status !== 'cancelled'; });
    activeAdvances.forEach(function (a) {
      var note = 'Ứng lương ' + (a.method || 'tiền mặt');
      if (a.note) note += ' — ' + a.note;
      if (a.created_at) note += ' (' + String(a.created_at).slice(0, 10) + ')';
      body += moneyRow(note, a.amount);
    });
    if (!activeAdvances.length) body += moneyRow('Đã ứng trước', s.advanceTotal);

    body += moneyRow('THỰC NHẬN', s.total, { total: true });

    return '<div class="payslip">' + body + signatures() + footer(s.isPaid) + '</div>';
  }

  return { COMPANY: COMPANY, esc: esc, money: money, sales: sales, driver: driver };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Payslip;
}
