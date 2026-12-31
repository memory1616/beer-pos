/**
 * Backfill bút toán chi phí nhân công cho các kỳ lương ĐÃ TRẢ trước khi
 * tính năng tự ghi chi phí (migration 085) được deploy.
 *
 * Idempotent: mỗi kỳ lương đã trả ↔ đúng 1 bút toán expenses theo
 * ref_key (driver_salary:<id>:YYYY-MM / sales_salary:<id>:YYYY-MM).
 * Chạy lại không tạo trùng; số tiền ≤ 0 thì bỏ qua (không có chi phí).
 * Ngày bút toán = ngày trả lương (paid_at, giờ VN) để nằm đúng kỳ xem
 * chi phí; paid_at trống thì dùng hôm nay.
 *
 * Chạy:  node scripts/backfill-salary-expenses.js [--dry-run]
 */
const db = require('../database');
const DriverStaffService = require('../src/services/DriverStaffService');
const SalesStaffService = require('../src/services/salesStaff');
const SalaryExpense = require('../src/services/salaryExpense');

const DRY_RUN = process.argv.includes('--dry-run');

/** paid_at (ISO UTC / 'YYYY-MM-DD HH:mm:ss' VN) → ngày VN YYYY-MM-DD */
function paidDateVn(paidAt) {
  if (!paidAt) return db.getVietnamDateStr();
  const s = String(paidAt);
  if (s.includes('T')) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      return new Date(d.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
    }
  }
  return s.slice(0, 10);
}

function run() {
  SalaryExpense.ensureRefCols();
  const summary = { drivers: 0, sales: 0, skippedZero: 0, created: 0, updated: 0 };

  // ── Tài xế: số thực trả = cột `total` đã lưu của kỳ lương ──────────────
  const driverRows = db
    .prepare(
      `SELECT * FROM driver_monthly_salary WHERE status = 'paid' ORDER BY year, month, driver_id`
    )
    .all();

  for (const row of driverRows) {
    const refKey = SalaryExpense.buildRefKey('driver_salary', row.driver_id, row.year, row.month);
    const amount = Number(row.total) || 0;
    if (!(amount > 0)) { summary.skippedZero++; continue; }

    const computed = DriverStaffService.getMonthlySalary(row.driver_id, row.year, row.month);
    const drv = DriverStaffService.getById(row.driver_id);
    const name = (drv && (drv.full_name || drv.username)) || ('Tài xế #' + row.driver_id);
    const mm = String(row.month).padStart(2, '0');
    const advance = Number(computed.advance_total) || 0;
    const gross = Number(computed.gross_total) || amount;
    let desc =
      'Trả lương tài xế ' + name + ' tháng ' + mm + '/' + row.year +
      ' — ' + (computed.work_days || 0) + ' ngày làm';
    if (advance > 0) {
      desc += '; tổng gốc ' + SalaryExpense.fmt(gross) + 'đ, đã ứng ' +
        SalaryExpense.fmt(advance) + 'đ (trừ vào lương)';
    }
    desc += '; thực trả ' + SalaryExpense.fmt(amount) + 'đ (bổ sung bút toán chi phí)';

    const date = paidDateVn(row.paid_at);
    if (DRY_RUN) {
      console.log('[dry-run] driver', refKey, amount, date);
      summary.drivers++;
      continue;
    }
    const res = SalaryExpense.upsertSalaryExpense({
      refType: 'driver_salary', refId: row.id, refKey,
      amount, description: desc, date,
    });
    if (res.action === 'created') summary.created++;
    if (res.action === 'updated') summary.updated++;
    summary.drivers++;
  }

  // ── Nhân viên bán: số thực trả = cột `total_amount` đã lưu ─────────────
  const salesRows = db
    .prepare(
      `SELECT * FROM sales_monthly_salary WHERE status = 'paid' ORDER BY year, month, sales_id`
    )
    .all();

  for (const row of salesRows) {
    const refKey = SalaryExpense.buildRefKey('sales_salary', row.sales_id, row.year, row.month);
    const amount = Number(row.total_amount) || 0;
    if (!(amount > 0)) { summary.skippedZero++; continue; }

    const calc = {
      totalLiters: Number(row.total_liters) || 0,
      totalSalary: Number(row.salary_amount) || 0,
      commissionAmount: Number(row.commission_amount) || 0,
      totalAmount: amount,
      newCustomersCount: 0,
    };
    const desc =
      SalesStaffService._salaryExpenseDescription(row.sales_id, row.year, row.month, calc) +
      ' (bổ sung bút toán chi phí)';
    const date = paidDateVn(row.paid_at);

    if (DRY_RUN) {
      console.log('[dry-run] sales', refKey, amount, date);
      summary.sales++;
      continue;
    }
    const res = SalaryExpense.upsertSalaryExpense({
      refType: 'sales_salary', refId: row.id, refKey,
      amount, description: desc, date,
    });
    if (res.action === 'created') summary.created++;
    if (res.action === 'updated') summary.updated++;
    summary.sales++;
  }

  console.log(JSON.stringify({ dryRun: DRY_RUN, ...summary }));
  return summary;
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error('backfill failed:', err.message);
    process.exit(1);
  }
  process.exit(0);
}

module.exports = { run, paidDateVn };
