/**
 * Test: Đánh dấu ĐÃ TRẢ LƯƠNG -> tự ghi chi phí nhân công (migration 085)
 * ─────────────────────────────────────────────────────────────────────────────
 * Nghiệp vụ:
 *  - Trả lương tài xế / nhân viên bán -> đúng 1 bút toán expenses
 *    category='Nhân công', is_auto=1, amount = số THỰC TRẢ, kèm ghi chú.
 *  - Bấm trả lại / sửa lương khi đã trả -> CẬP NHẬT bút toán, không trùng.
 *  - Bỏ đánh dấu đã trả -> bút toán archived=1 (giữ vết đối soát).
 *  - Thực trả 0đ (ứng nhiều hơn lương) -> không ghi bút toán.
 */

const db = require('../database');
const DriverStaffService = require('../src/services/DriverStaffService');
const SalesStaffService = require('../src/services/salesStaff');
const SalaryExpense = require('../src/services/salaryExpense');

const Y = 2026;
const M = 11;
const STAMP = Date.now().toString().slice(-6);

function expensesByRef(refKey) {
  return db.prepare('SELECT * FROM expenses WHERE ref_key = ? ORDER BY id').all(refKey);
}
function activeByRef(refKey) {
  return expensesByRef(refKey).filter((e) => !e.archived);
}

describe('Salary -> Chi phí nhân công', () => {
  let driverId;
  let salesId;
  const driverRef = () => SalaryExpense.buildRefKey('driver_salary', driverId, Y, M);
  const salesRef = () => SalaryExpense.buildRefKey('sales_salary', salesId, Y, M);
  const salesRef2 = () => SalaryExpense.buildRefKey('sales_salary', salesId, Y, M + 1);

  beforeAll(() => {
    const res = DriverStaffService.create({
      username: 'salexp_drv_' + STAMP,
      password: 'TaiXeLuong@2026',
      fullName: 'Tài xế lương mẫu',
      monthlySalary: 5200000,
      startDate: `${Y}-${String(M).padStart(2, '0')}-01`,
    });
    expect(res.success).toBe(true);
    driverId = res.id;

    const ins = db.prepare('INSERT INTO sales_staff (name) VALUES (?)')
      .run('Nhân viên bán mẫu ' + STAMP);
    salesId = ins.lastInsertRowid;
  });

  afterAll(() => {
    try {
      db.prepare('DELETE FROM expenses WHERE ref_key IN (?, ?, ?)').run(driverRef(), salesRef(), salesRef2());
      db.prepare('DELETE FROM driver_salary_advances WHERE driver_id = ?').run(driverId);
      db.prepare('DELETE FROM driver_monthly_salary WHERE driver_id = ?').run(driverId);
      db.prepare('DELETE FROM driver_staff WHERE id = ?').run(driverId);
      db.prepare('DELETE FROM sales_monthly_salary WHERE sales_id = ?').run(salesId);
      db.prepare('DELETE FROM sales_staff WHERE id = ?').run(salesId);
    } catch (_) {}
  });

  describe('A. Lương tài xế', () => {
    test('Đánh dấu đã trả -> tạo 1 bút toán Nhân công bằng số thực trả (đã trừ ứng), kèm ghi chú', () => {
      const set = DriverStaffService.setMonthlySalary(driverId, Y, M, {
        baseSalary: 5200000, bonus: 300000, deduction: 100000,
      });
      expect(set.success).toBe(true);
      expect(set.salaryExpense).toBeNull();

      DriverStaffService.createAdvance(driverId, Y, M, { amount: 1000000 });
      const salary = DriverStaffService.getMonthlySalary(driverId, Y, M);
      expect(salary.advance_total).toBe(1000000);
      expect(salary.total).toBe(Math.max(0, salary.gross_total - 1000000));

      const res = DriverStaffService.markSalaryPaid(driverId, Y, M, true);
      expect(res.success).toBe(true);
      expect(res.status).toBe('paid');
      expect(res.salaryExpense).toBeTruthy();

      const rows = activeByRef(driverRef());
      expect(rows.length).toBe(1);
      const exp = rows[0];
      expect(exp.category).toBe(SalaryExpense.resolveLaborCategory());
      expect(exp.type).toBe('other');
      expect(exp.is_auto).toBe(1);
      expect(exp.amount).toBe(salary.total);
      expect(exp.amount).toBe(res.salaryExpense.amount);
      expect(exp.description).toContain('Tài xế lương mẫu');
      expect(exp.description).toContain(`tháng ${String(M).padStart(2, '0')}/${Y}`);
      expect(exp.description).toContain('ngày làm');
      expect(exp.description).toContain('đã ứng 1.000.000đ');
      expect(exp.description).toContain('thực trả');
      expect(exp.date).toBe(db.getVietnamDateStr());
    });

    test('Bấm trả lương lại -> KHÔNG tạo trùng, cập nhật cùng bút toán', () => {
      const before = activeByRef(driverRef())[0];
      const res = DriverStaffService.markSalaryPaid(driverId, Y, M, true);
      expect(res.success).toBe(true);
      const rows = activeByRef(driverRef());
      expect(rows.length).toBe(1);
      expect(rows[0].id).toBe(before.id);
    });

    test('Sửa lương khi đã trả -> bút toán được đồng bộ theo số thực trả mới', () => {
      const set = DriverStaffService.setMonthlySalary(driverId, Y, M, { bonus: 800000 });
      expect(set.success).toBe(true);
      expect(set.salaryExpense).toBeTruthy();
      expect(set.salaryExpense.action).toBe('updated');

      const salary = DriverStaffService.getMonthlySalary(driverId, Y, M);
      const rows = activeByRef(driverRef());
      expect(rows.length).toBe(1);
      expect(rows[0].amount).toBe(salary.total);
      expect(rows[0].description).toContain('thưởng 800.000đ');
    });

    test('Bỏ đánh dấu đã trả -> bút toán archived=1, lương về pending', () => {
      const res = DriverStaffService.markSalaryPaid(driverId, Y, M, false);
      expect(res.success).toBe(true);
      expect(res.status).toBe('pending');

      expect(activeByRef(driverRef()).length).toBe(0);
      const all = expensesByRef(driverRef());
      expect(all.length).toBe(1);
      expect(all[0].archived).toBe(1);

      const salary = DriverStaffService.getMonthlySalary(driverId, Y, M);
      expect(salary.status).toBe('pending');
    });

    test('Đánh dấu trả lại sau khi hoàn tác -> bút toán hiệu lực mới, vết cũ vẫn archived', () => {
      const res = DriverStaffService.markSalaryPaid(driverId, Y, M, true);
      expect(res.success).toBe(true);
      expect(activeByRef(driverRef()).length).toBe(1);
      expect(expensesByRef(driverRef()).length).toBe(2);
    });

    test('Thực trả 0đ (ứng vượt lương) -> không ghi bút toán chi phí', () => {
      DriverStaffService.createAdvance(driverId, Y, M, { amount: 999999999 });
      const salary = DriverStaffService.getMonthlySalary(driverId, Y, M);
      expect(salary.total).toBe(0);

      const res = DriverStaffService.markSalaryPaid(driverId, Y, M, true);
      expect(res.success).toBe(true);
      expect(res.salaryExpense).toBeNull();
      // Bút toán cũ (trước đó > 0) phải bị lưu trữ, không còn hiệu lực
      expect(activeByRef(driverRef()).length).toBe(0);
    });
  });

  describe('B. Lương nhân viên bán', () => {
    test('Đánh dấu đã trả -> tạo chi phí nhân công bằng total_amount, kèm ghi chú doanh số', () => {
      db.prepare(`
        INSERT INTO sales_monthly_salary
          (sales_id, year, month, total_liters, salary_amount, commission_amount, total_amount, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')
      `).run(salesId, Y, M, 1500, 1200000, 500000, 1700000);

      const res = SalesStaffService.markSalaryPaid(salesId, Y, M);
      expect(res.success).toBe(true);
      expect(res.salaryExpense).toBeTruthy();

      const rows = activeByRef(salesRef());
      expect(rows.length).toBe(1);
      expect(rows[0].category).toBe(SalaryExpense.resolveLaborCategory());
      expect(rows[0].is_auto).toBe(1);
      expect(rows[0].amount).toBe(1700000);
      expect(rows[0].description).toContain('Nhân viên bán mẫu');
      expect(rows[0].description).toContain('lương sản lượng 1.200.000đ (1500 L)');
      expect(rows[0].description).toContain('hoa hồng mở cửa hàng 500.000đ');
      expect(rows[0].description).toContain('thực trả 1.700.000đ');

      const rec = db.prepare('SELECT status FROM sales_monthly_salary WHERE sales_id = ? AND year = ? AND month = ?')
        .get(salesId, Y, M);
      expect(rec.status).toBe('paid');
    });

    test('Trả lại lần 2 không trùng; hoàn tác -> archived + pending', () => {
      SalesStaffService.markSalaryPaid(salesId, Y, M);
      expect(activeByRef(salesRef()).length).toBe(1);

      const res = SalesStaffService.markSalaryPaid(salesId, Y, M, false);
      expect(res.success).toBe(true);
      expect(res.status).toBe('pending');
      expect(activeByRef(salesRef()).length).toBe(0);
      expect(expensesByRef(salesRef())[0].archived).toBe(1);

      const rec = db.prepare('SELECT status, paid_at FROM sales_monthly_salary WHERE sales_id = ? AND year = ? AND month = ?')
        .get(salesId, Y, M);
      expect(rec.status).toBe('pending');
      expect(rec.paid_at).toBeNull();
    });

    test('Chưa có bản ghi lương -> tự tạo bản ghi đã trả; lương 0đ không ghi chi phí', () => {
      const res = SalesStaffService.markSalaryPaid(salesId, Y, M + 1);
      expect(res.success).toBe(true);
      const rec = db.prepare('SELECT status FROM sales_monthly_salary WHERE sales_id = ? AND year = ? AND month = ?')
        .get(salesId, Y, M + 1);
      expect(rec.status).toBe('paid');
      expect(activeByRef(salesRef2()).length).toBe(0);
    });
  });

  describe('C. API', () => {
    const request = require('supertest');
    let app;
    beforeAll(() => {
      const express = require('express');
      app = express();
      app.use(express.json());
      app.use('/api/sales-staff', require('../routes/api/sales-staff'));
    });

    test('POST /mark-salary-paid trả salaryExpense và ghi chi phí', async () => {
      const res = await request(app)
        .post('/api/sales-staff/mark-salary-paid')
        .send({ salesId, year: Y, month: M, paid: true });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.salaryExpense).toBeTruthy();
      expect(activeByRef(salesRef()).length).toBe(1);
    });

    test('POST /mark-salary-paid paid=false hoàn tác chi phí', async () => {
      const res = await request(app)
        .post('/api/sales-staff/mark-salary-paid')
        .send({ salesId, year: Y, month: M, paid: false });
      expect(res.status).toBe(200);
      expect(activeByRef(salesRef()).length).toBe(0);
    });
  });
});
