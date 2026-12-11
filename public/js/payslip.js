/**
 * Phiếu lương chi tiết (Sales + tài xế) — dựng HTML, không phụ thuộc DOM.
 * Dùng được ở browser (window.Payslip) và Jest (module.exports).
 *
 * Bố cục theo kiểu MODAL HOÁ ĐƠN (inv-pos):
 *   tổng tiền lớn ở đầu → thông tin → danh sách dòng → tổng kết.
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

  /**
   * Nội dung chuyển khoản cho phiếu lương, tối đa ~50 ký tự (giới hạn VietQR).
   * VD: "Luong Nguyen Van A T12/2026"
   */
  function transferContent(name, year, month) {
    var clean = String(name || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .replace(/[^A-Za-z0-9 ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    var text = 'Luong ' + clean + ' T' + Number(month) + '/' + Number(year);
    return text.slice(0, 50).trim();
  }

  /**
   * URL ảnh VietQR để chuyển khoản đúng số tiền.
   * Trả '' nếu thiếu ngân hàng hoặc số tài khoản.
   * @param {{bankCode, accountNo, accountName, amount, content}} input
   */
  function vietQR(input) {
    var bank = String((input && input.bankCode) || '').trim().toUpperCase();
    var acc = String((input && input.accountNo) || '').replace(/\s+/g, '');
    if (!bank || !acc) return '';
    var amount = Math.max(0, Math.round(Number(input.amount) || 0));
    var url = 'https://img.vietqr.io/image/' + encodeURIComponent(bank) + '-' + encodeURIComponent(acc) +
      '-compact2.png?amount=' + amount;
    if (input.content) {
      var content = String(input.content);
      // VietinBank (ICB): SePay chỉ nhận biến động số dư khi nội dung bắt
      // đầu bằng "SEVQR" → luôn thêm tiền tố cho tài khoản VietinBank.
      if (bank === 'ICB' && !/^SEVQR\b/i.test(content)) content = ('SEVQR ' + content).trim();
      url += '&addInfo=' + encodeURIComponent(content);
    }
    if (input.accountName) url += '&accountName=' + encodeURIComponent(String(input.accountName).toUpperCase());
    return url;
  }

  /* Khối QR trên phiếu: ảnh + thông tin nhận tiền. Không có TK → ghi chú. */
  function qrBlock(bank) {
    bank = bank || {};
    var url = vietQR({
      bankCode: bank.bankCode,
      accountNo: bank.accountNo,
      accountName: bank.accountName,
      amount: bank.amount,
      content: bank.content,
    });
    if (!url) {
      return '<div class="payslip__bank payslip__bank--empty">Chưa có tài khoản ngân hàng để chuyển khoản.</div>';
    }
    return (
      '<div class="payslip__bank">' +
        '<img class="payslip__qr" src="' + esc(url) + '" alt="QR chuyển khoản" loading="lazy">' +
        '<div class="payslip__bank-info">' +
          '<div><b>' + esc(bank.bankCode) + '</b> · ' + esc(bank.accountNo) + '</div>' +
          (bank.accountName ? '<div>' + esc(String(bank.accountName).toUpperCase()) + '</div>' : '') +
          '<div>' + esc(money(bank.amount)) + '</div>' +
          (bank.content ? '<div class="payslip__bank-note">ND: ' + esc(bank.content) + '</div>' : '') +
        '</div>' +
      '</div>'
    );
  }

  /* Dòng kiểu hoá đơn: nhãn trái, số tiền phải (dùng class .invoice-item). */
  function item(name, total, sub) {
    return (
      '<div class="invoice-item">' +
        '<div class="invoice-item-left">' +
          '<div class="invoice-item-name">' + esc(name) + '</div>' +
          (sub ? '<small>' + esc(sub) + '</small>' : '') +
        '</div>' +
        '<div class="invoice-item-total">' + esc(total) + '</div>' +
      '</div>'
    );
  }

  function itemMoney(name, amount, sub) {
    return item(name, money(amount), sub);
  }

  function headerTotal(label, value) {
    return (
      '<div class="invoice-total">' +
        '<div class="invoice-total-label">' + esc(label) + '</div>' +
        '<div class="invoice-total-value">' + esc(value) + '</div>' +
      '</div>'
    );
  }

  function info(input) {
    return (
      '<div class="invoice-info">' +
        '<div class="invoice-info-date">' + esc(monthTitle(input.year, input.month)) + '</div>' +
        '<div class="invoice-info-customer">' + esc(input.name) + ' · ' + esc(input.role) + '</div>' +
      '</div>'
    );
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
      (isPaid
        ? '<div class="payslip__paid">✓ Đã thanh toán</div>'
        : '<div class="payslip__pending">Chưa thanh toán</div>') +
      '<div class="payslip__note">Phiếu xem trước khi thanh toán. Trạng thái thanh toán chỉ thay đổi khi quản lý đánh dấu “Đã trả”.</div>'
    );
  }

  function wrap(inner, isPaid) {
    return (
      '<div class="payslip">' +
        '<div class="payslip__brand">' + esc(COMPANY) + '</div>' +
        inner +
        signatures() +
        footer(isPaid) +
      '</div>'
    );
  }

  var PRODUCT_LABELS = { keg: 'Keg (bồn)', pet: 'Pet (chai nhựa)', bottle: 'Chai', box: 'Thùng', other: 'Khác' };

  function sales(input) {
    var s = input.salary || {};
    var name = input.staffName || 'Sales';

    var list = item('Tổng lít bán được', (Number(s.totalLiters) || 0) + ' L');

    var byType = s.byProductType || {};
    Object.keys(byType).forEach(function (key) {
      var t = byType[key] || {};
      list += item(
        '• ' + (PRODUCT_LABELS[key] || PRODUCT_LABELS.other),
        money(t.salary),
        (Number(t.liters) || 0) + ' L'
      );
    });

    list += itemMoney('Lương theo sản lượng', s.totalSalary);
    list += itemMoney(
      'Hoa hồng mở cửa hàng' + (s.newCustomersCount ? ' (' + s.newCustomersCount + ' khách đạt)' : ''),
      s.commissionAmount
    );

    return wrap(
      headerTotal('TỔNG CẦN TRẢ', money(s.totalAmount)) +
        info({ year: input.year, month: input.month, name: name, role: 'Nhân viên Sales' }) +
        '<hr class="divider">' +
        '<div class="invoice-list">' + list + '</div>' +
        '<div class="inv-spacer"></div>' +
        '<hr class="divider">' +
        '<div class="invoice-list">' + item('TỔNG CẦN TRẢ', money(s.totalAmount)) + '</div>' +
        qrBlock({
          bankCode: input.bankCode,
          accountNo: input.bankAccount,
          accountName: input.bankAccountName,
          amount: s.totalAmount,
          content: transferContent(name, input.year, input.month),
        }),
      s.isPaid
    );
  }

  function driver(input) {
    var s = input.salary || {};
    var advances = input.advances || [];
    var name = input.driverName || 'Tài xế';
    var standard = Number(s.standardWorkDays) || 26;

    var list = itemMoney('Lương cố định / tháng', s.baseSalary);
    list += item('Lương 1 ngày', money(s.dailyRate), 'Lương tháng ÷ ' + standard);
    list += item('Số ngày làm', (Number(s.workDays) || 0) + ' / ' + standard + ' ngày');
    list += itemMoney('Lương theo ngày làm', s.proratedBase);
    list += itemMoney('Thưởng', s.bonus);
    list += itemMoney('Phạt / trừ', s.deduction);

    var gross = s.grossTotal;
    if (gross === null || gross === undefined) {
      gross = (Number(s.proratedBase) || 0) + (Number(s.bonus) || 0) - (Number(s.deduction) || 0);
    }
    list += itemMoney('Tổng trước ứng', gross);

    var activeAdvances = advances.filter(function (a) { return a && a.status !== 'cancelled'; });
    activeAdvances.forEach(function (a) {
      var sub = a.method || 'tiền mặt';
      if (a.note) sub += ' — ' + a.note;
      if (a.created_at) sub += ' · ' + String(a.created_at).slice(0, 10);
      list += itemMoney('Ứng lương', a.amount, sub);
    });
    if (!activeAdvances.length) list += itemMoney('Đã ứng trước', s.advanceTotal);

    return wrap(
      headerTotal('THỰC NHẬN', money(s.total)) +
        info({ year: input.year, month: input.month, name: name, role: 'Tài xế' }) +
        '<hr class="divider">' +
        '<div class="invoice-list">' + list + '</div>' +
        '<div class="inv-spacer"></div>' +
        '<hr class="divider">' +
        '<div class="invoice-list">' + item('THỰC NHẬN', money(s.total)) + '</div>' +
        qrBlock({
          bankCode: input.bankCode,
          accountNo: input.bankAccount,
          accountName: input.bankAccountName,
          amount: s.total,
          content: transferContent(name, input.year, input.month),
        }),
      s.isPaid
    );
  }

  return { COMPANY: COMPANY, esc: esc, money: money, transferContent: transferContent, vietQR: vietQR, sales: sales, driver: driver };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Payslip;
}
