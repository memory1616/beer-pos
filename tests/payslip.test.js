const Payslip = require('../public/js/payslip.js');

const salesSalary = {
  totalLiters: 1234.5,
  totalSalary: 1234567,
  commissionAmount: 500000,
  totalAmount: 1734567,
  newCustomersCount: 1,
  minimumKegLiters: 200,
  byProductType: { keg: { liters: 1200, salary: 1200000 }, box: { liters: 34.5, salary: 34567 } },
  isPaid: false,
};

const driverSalary = {
  baseSalary: 7800000,
  standardWorkDays: 26,
  dailyRate: 300000,
  workDays: 22,
  proratedBase: 6600000,
  bonus: 200000,
  deduction: 50000,
  grossTotal: 6750000,
  advanceTotal: 1000000,
  total: 5750000,
  isPaid: false,
};

const fs = require('fs');
const path = require('path');

describe('Payslip.money', () => {
  test('định dạng tiền Việt Nam', () => {
    expect(Payslip.money(1234567)).toBe('1.234.567 đ');
  });
  test('giá trị thiếu hoặc không hợp lệ trả 0 đ', () => {
    expect(Payslip.money(null)).toBe('0 đ');
    expect(Payslip.money(undefined)).toBe('0 đ');
    expect(Payslip.money('abc')).toBe('0 đ');
  });
});

describe('Payslip.esc', () => {
  test('escape ký tự HTML', () => {
    expect(Payslip.esc('<b>"A" & B</b>')).toBe('&lt;b&gt;&quot;A&quot; &amp; B&lt;/b&gt;');
  });
});

describe('Payslip.sales', () => {
  test('có tên công ty, tiêu đề tháng và tổng cần trả', () => {
    const html = Payslip.sales({ staffName: 'Nguyễn Văn A', year: 2026, month: 12, salary: salesSalary });
    expect(html).toContain('Bia Tươi Gia Huy');
    expect(html).toContain('Tháng 12/2026');
    expect(html).toContain('1.734.567 đ');
    expect(html).toContain('Nguyễn Văn A');
  });
  test('tháng 1 chữ số vẫn hiển thị đúng', () => {
    const html = Payslip.sales({ staffName: 'A', year: 2026, month: 1, salary: salesSalary });
    expect(html).toContain('Tháng 1/2026');
  });
  test('escape tên nhân viên', () => {
    const html = Payslip.sales({ staffName: '<script>x</script>', year: 2026, month: 12, salary: salesSalary });
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('&lt;script&gt;');
  });
  test('không có dữ liệu sản phẩm vẫn không ném lỗi', () => {
    const html = Payslip.sales({ staffName: 'A', year: 2026, month: 12, salary: {} });
    expect(html).toContain('0 đ');
    expect(html).not.toContain('NaN');
  });
});

describe('Payslip.driver', () => {
  test('có đủ thưởng, phạt, ứng và thực nhận', () => {
    const html = Payslip.driver({ driverName: 'Trần B', year: 2026, month: 12, salary: driverSalary, advances: [] });
    expect(html).toContain('Bia Tươi Gia Huy');
    expect(html).toContain('Tháng 12/2026');
    expect(html).toContain('200.000 đ'); // thưởng
    expect(html).toContain('50.000 đ'); // phạt
    expect(html).toContain('1.000.000 đ'); // ứng
    expect(html).toContain('5.750.000 đ'); // thực nhận
  });
  test('bỏ qua khoản ứng đã huỷ', () => {
    const html = Payslip.driver({
      driverName: 'B',
      year: 2026,
      month: 12,
      salary: driverSalary,
      advances: [
        { amount: 500000, method: 'cash', status: 'active', created_at: '2026-12-02' },
        { amount: 900000, method: 'cash', status: 'cancelled', created_at: '2026-12-03' },
      ],
    });
    expect(html).toContain('500.000 đ');
    expect(html).not.toContain('900.000 đ');
  });
  test('không có dữ liệu lương vẫn không ném lỗi', () => {
    const html = Payslip.driver({ driverName: 'B', year: 2026, month: 12, salary: {} });
    expect(html).toContain('0 đ');
    expect(html).not.toContain('NaN');
  });
});

describe('Payslip vietQR & transferContent', () => {
  test('nội dung chuyển khoản bỏ dấu, giới hạn 50 ký tự', () => {
    const c = Payslip.transferContent('Nguyễn Văn Ánh', 2026, 12);
    expect(c.startsWith('Luong Nguyen Van Anh')).toBe(true);
    expect(c.endsWith('T12/2026')).toBe(true);
    expect(c.length).toBeLessThanOrEqual(50);
  });

  test('thiếu ngân hàng hoặc số TK → không tạo QR', () => {
    expect(Payslip.vietQR({ bankCode: '', accountNo: '123', amount: 1 })).toBe('');
    expect(Payslip.vietQR({ bankCode: 'VCB', accountNo: '', amount: 1 })).toBe('');
  });

  test('QR chứa ngân hàng, số TK, số tiền và nội dung', () => {
    const url = Payslip.vietQR({
      bankCode: 'vcb',
      accountNo: '0123456789',
      accountName: 'Nguyen Van A',
      amount: 1734567,
      content: 'Luong A T12/2026',
    });
    expect(url).toContain('img.vietqr.io/image/VCB-0123456789-');
    expect(url).toContain('amount=1734567');
    expect(url).toContain('addInfo=SEVQR%20Luong%20A%20T12%2F2026');
    expect(url).toContain('accountName=NGUYEN%20VAN%20A');
  });

  test('QR luôn có nội dung bắt đầu bằng SEVQR (SePay)', () => {
    const url = Payslip.vietQR({
      bankCode: 'ICB',
      accountNo: '107875230331',
      accountName: 'Nguyen Van A',
      amount: 100000,
      content: 'Chuyen tien',
    });
    expect(url).toContain('addInfo=SEVQR%20Chuyen%20tien');
  });

  test('QR ngân hàng khác CŨNG thêm SEVQR (không phụ thuộc ngân hàng)', () => {
    const url = Payslip.vietQR({
      bankCode: 'VCB',
      accountNo: '0123456789',
      amount: 100000,
      content: 'Chuyen tien',
    });
    expect(url).toContain('addInfo=SEVQR%20Chuyen%20tien');
  });

  test('nội dung đã có SEVQR thì không lặp tiền tố', () => {
    const url = Payslip.vietQR({
      bankCode: 'VCB',
      accountNo: '0123456789',
      amount: 100000,
      content: 'SEVQR Chuyen tien',
    });
    expect(url).toContain('addInfo=SEVQR%20Chuyen%20tien');
    expect(url).not.toContain('SEVQR%20SEVQR');
  });

  test('phiếu Sales có thông tin ngân hàng thì hiện QR', () => {
    const html = Payslip.sales({
      staffName: 'Nguyễn Văn A', year: 2026, month: 12, salary: salesSalary,
      bankCode: 'VCB', bankAccount: '0123456789', bankAccountName: 'Nguyen Van A',
    });
    expect(html).toContain('img.vietqr.io');
    expect(html).toContain('VCB');
  });

  test('driver() nhận cả tên trường camelCase từ API lương (bankCode/bankAccount)', () => {
    // Lỗi 2026-12-09: API /salary/summary trả bankCode/bankAccount nhưng view
    // đọc row.bank_code → phiếu luôn báo "Chưa có tài khoản ngân hàng".
    const html = Payslip.driver({
      driverName: 'Duy', year: 2026, month: 12, salary: driverSalary, advances: [],
      bankCode: 'ICB', bankAccount: '102882664522', bankAccountName: 'TRAN QUANG DUY',
    });
    expect(html).toContain('img.vietqr.io/image/ICB-102882664522-');
    expect(html).not.toContain('Chưa có tài khoản ngân hàng');
  });

  test('phiếu không có tài khoản → ghi chú thay vì QR', () => {
    const html = Payslip.driver({ driverName: 'B', year: 2026, month: 12, salary: driverSalary, advances: [] });
    expect(html).not.toContain('img.vietqr.io');
    expect(html).toContain('Chưa có tài khoản ngân hàng');
  });
});

describe('Migration 077 — cột ngân hàng cho nhân viên', () => {
  const migration = require('../database/migrations/077_staff_bank_payout.js');
  const Database = require('better-sqlite3');

  function freshDb() {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE sales_staff (id INTEGER PRIMARY KEY, name TEXT)');
    db.exec('CREATE TABLE driver_staff (id INTEGER PRIMARY KEY, username TEXT, bank_account TEXT)');
    return db;
  }

  function columns(db, table) {
    return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  }

  test('thêm cột ngân hàng cho sales_staff', () => {
    const db = freshDb();
    migration.up(db);
    const cols = columns(db, 'sales_staff');
    expect(cols).toEqual(expect.arrayContaining(['bank_code', 'bank_account', 'bank_account_name']));
    db.close();
  });

  test('thêm bank_code + tên chủ TK cho driver_staff, không nhân đôi bank_account', () => {
    const db = freshDb();
    migration.up(db);
    const cols = columns(db, 'driver_staff');
    expect(cols).toEqual(expect.arrayContaining(['bank_code', 'bank_account_name']));
    expect(cols.filter((c) => c === 'bank_account')).toHaveLength(1);
    db.close();
  });

  test('chạy 2 lần không lỗi (idempotent)', () => {
    const db = freshDb();
    migration.up(db);
    expect(() => migration.up(db)).not.toThrow();
    db.close();
  });
});

describe('views/sales-staff.html — phiếu lương', () => {
  const view = fs.readFileSync(path.join(__dirname, '..', 'views', 'sales-staff.html'), 'utf8');

  test('nạp module payslip.js', () => {
    expect(view).toContain('/js/payslip.js');
  });
  test('có sheet và khung phiếu', () => {
    expect(view).toContain('id="payslipModal"');
    expect(view).toContain('id="payslipPaper"');
  });
  test('có nút mở phiếu cho Sales và tài xế', () => {
    expect(view).toContain('onclick="openSalesPayslip()"');
    expect(view).toContain('onclick="openDriverPayslip()"');
  });

  test('mọi hàm gọi từ onclick đều được export ra window', () => {    // Lỗi 2026-12-09: openDriverPayslip nằm trong IIFE nhưng không nằm
    // trong Object.assign(window, {...}) → onclick báo ReferenceError.
    const exported = new Set();
    const exportBlock = view.slice(view.indexOf('Object.assign(window, {'));
    exportBlock.replace(/(\w+)\s*:\s*(\w+)/g, (m, key) => { exported.add(key); return m; });

    const called = new Set();
    view.replace(/onclick="(\w+)\(/g, (m, fn) => { called.add(fn); return m; });

    const missing = [...called].filter((fn) => !exported.has(fn));
    expect(missing).toEqual([]);
  });

  test('không có ô nhập nào bị trùng id (lỗi 2026-12-09: 2 dòng "Tên chủ tài khoản")', () => {
    const ids = [];
    view.replace(/\bid="([^"]+)"/g, (m, id) => { ids.push(id); return m; });
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    expect([...new Set(dup)]).toEqual([]);
  });

  test('view truyền ngân hàng tài xế từ trường camelCase của API', () => {
    expect(view).toContain('row.bankCode || row.bank_code');
    expect(view).toContain('row.bankAccount || row.bank_account');
  });

  test('ngân hàng chọn bằng dropdown, không phải ô text', () => {
    expect(view).toContain('<select id="staffBankCode"');
    expect(view).toContain('<select id="driverBankCode"');
    expect(view).not.toContain('<input type="text" id="staffBankCode"');
    expect(view).not.toContain('<input type="text" id="driverBankCode"');
  });
});
