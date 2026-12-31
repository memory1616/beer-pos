// Sales Staff Commission Service
// Xử lý tính lương và hoa hồng cho nhân viên sales

const db = require('../../database');
const SalaryExpense = require('./salaryExpense');
let logger;
try {
  logger = require('../../src/utils/logger');
} catch (e) {
  logger = { info: () => {}, error: () => {} };
}

const SalesStaffService = {
  // Lấy danh sách nhân viên sales
  getAll() {
    return db.prepare(`
      SELECT ss.*,
        (SELECT COUNT(*) FROM customer_sales_assignments csa WHERE csa.sales_id = ss.id) as total_customers,
        (SELECT COALESCE(SUM(spc.salary_per_liter * si.quantity), 0)
         FROM sales s
         JOIN sale_items si ON si.sale_id = s.id
         JOIN customer_sales_assignments csa ON csa.customer_id = s.customer_id
         JOIN products p ON p.id = si.product_id
         LEFT JOIN sales_product_commission spc ON (spc.product_id = p.id OR spc.product_type = 'all')
         WHERE csa.sales_id = ss.id
           AND s.type = 'sale'
           AND s.archived = 0
           AND strftime('%Y', s.date) = strftime('%Y', 'now')
           AND strftime('%m', s.date) = strftime('%m', 'now')
           AND si.price > 0
           AND spc.active = 1
        ) as this_month_sales
      FROM sales_staff ss
      WHERE ss.active = 1
      ORDER BY ss.name
    `).all();
  },

  // Lấy 1 nhân viên
  getById(id) {
    return db.prepare('SELECT * FROM sales_staff WHERE id = ?').get(id);
  },

  // Tạo nhân viên mới
  create(data) {
    // Nhân viên + cấu hình lương mặc định phải cùng commit/rollback.
    const createTx = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO sales_staff (name, phone, email, bank_code, bank_account, bank_account_name)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        data.name,
        data.phone || null,
        data.email || null,
        data.bankCode || null,
        data.bankAccount || null,
        data.bankAccountName || null
      );
      const staffId = result.lastInsertRowid;

      // Tạo cấu hình lương mặc định cho nhân viên mới
      this.createDefaultSalaryConfig(staffId);
      return staffId;
    });

    const staffId = createTx();

    return { id: staffId, ...data };
  },

  // Tạo cấu hình lương mặc định cho nhân viên mới
  createDefaultSalaryConfig(staffId) {
    // Lấy lương mặc định từ global config
    const globalConfig = db.prepare(`
      SELECT salary_per_liter FROM sales_product_commission 
      WHERE product_type = 'all' AND active = 1 LIMIT 1
    `).get();
    const defaultSalary = globalConfig ? globalConfig.salary_per_liter : 1000;

    // Tạo config cho từng loại sản phẩm trong 1 transaction.
    const insertConfig = db.prepare('INSERT OR IGNORE INTO staff_salary_config (staff_id, product_type, salary_per_liter) VALUES (?, ?, ?)');
    const seedTx = db.transaction(() => {
      ['keg', 'pet', 'box'].forEach(type => {
        insertConfig.run(staffId, type, defaultSalary);
      });
    });
    seedTx();
  },

  // Cập nhật nhân viên
  update(id, data) {
    const current = this.getById(id) || {};
    db.prepare(`
      UPDATE sales_staff SET name = ?, phone = ?, email = ?,
        bank_code = ?, bank_account = ?, bank_account_name = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      data.name,
      data.phone || null,
      data.email || null,
      data.bankCode !== undefined ? (data.bankCode || null) : (current.bank_code || null),
      data.bankAccount !== undefined ? (data.bankAccount || null) : (current.bank_account || null),
      data.bankAccountName !== undefined ? (data.bankAccountName || null) : (current.bank_account_name || null),
      id
    );
    return this.getById(id);
  },

  // Xóa nhân viên (soft delete)
  delete(id) {
    db.prepare('UPDATE sales_staff SET active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
    return { success: true };
  },

  // Gán khách hàng cho sales (ai mở cửa hàng)
  assignCustomer(customerId, salesId) {
    // Gán khách + tạo hoa hồng mở cửa hàng phải cùng commit/rollback.
    const assignTx = db.transaction(() => {
      // Kiểm tra đã gán chưa
      const existing = db.prepare('SELECT * FROM customer_sales_assignments WHERE customer_id = ?').get(customerId);

      if (existing) {
        // Cập nhật sales mới
        db.prepare('UPDATE customer_sales_assignments SET sales_id = ?, assigned_at = CURRENT_TIMESTAMP WHERE customer_id = ?')
          .run(salesId, customerId);
      } else {
        // Tạo mới
        db.prepare('INSERT INTO customer_sales_assignments (customer_id, sales_id) VALUES (?, ?)')
          .run(customerId, salesId);

        // Tạo hoa hồng mở cửa hàng (500.000đ)
        this.createNewShopCommission(customerId, salesId);
      }
    });
    assignTx();
    return { success: true };
  },

  // Tạo hoa hồng mở cửa hàng
  createNewShopCommission(customerId, salesId) {
    const config = db.prepare('SELECT * FROM sales_commission_config WHERE id = 1').get();
    const amount = config ? config.new_shop_commission : 500000;

    db.prepare(`
      INSERT INTO sales_commissions (sales_id, customer_id, type, amount, status)
      VALUES (?, ?, 'new_shop', ?, 'pending')
    `).run(salesId, customerId, amount);

    logger.info(`[SalesStaff] New shop commission created: sales=${salesId}, customer=${customerId}, amount=${amount}`);
  },

  // Lấy khách hàng của sales
  getAssignedCustomers(salesId) {
    return db.prepare(`
      SELECT c.*, csa.assigned_at
      FROM customers c
      JOIN customer_sales_assignments csa ON csa.customer_id = c.id
      WHERE csa.sales_id = ?
      ORDER BY c.name
    `).all(salesId);
  },

  // Lấy sales của khách hàng
  getSalesForCustomer(customerId) {
    return db.prepare(`
      SELECT ss.*, csa.assigned_at
      FROM sales_staff ss
      JOIN customer_sales_assignments csa ON csa.sales_id = ss.id
      WHERE csa.customer_id = ?
    `).get(customerId);
  },

  // Lấy cấu hình hoa hồng
  getCommissionConfig() {
    const config = db.prepare('SELECT * FROM sales_commission_config WHERE id = 1').get();
    return config || {
      id: 1,
      new_shop_commission: 500000,
      new_shop_window_days: 30,
      new_shop_min_keg_liters: 200
    };
  },

  // Cập nhật cấu hình hoa hồng mở cửa hàng
  updateCommissionConfig({ newShopCommission, newShopWindowDays, newShopMinKegLiters }) {
    db.exec(`INSERT OR IGNORE INTO sales_commission_config (id, new_shop_commission, new_shop_window_days, new_shop_min_keg_liters) VALUES (1, 500000, 30, 200)`);
    db.prepare(`
      UPDATE sales_commission_config
      SET new_shop_commission = ?,
          new_shop_window_days = ?,
          new_shop_min_keg_liters = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `).run(newShopCommission, newShopWindowDays, newShopMinKegLiters);
    return this.getCommissionConfig();
  },

  // Lấy cấu hình hoa hồng theo sản phẩm
  getProductCommissions() {
    try {
      return db.prepare(`
        SELECT spc.id, spc.product_id, spc.product_type, spc.salary_per_liter, spc.active, spc.updated_at,
               p.name as product_name
        FROM sales_product_commission spc
        LEFT JOIN products p ON p.id = spc.product_id
        WHERE spc.active = 1
        ORDER BY spc.product_type, p.name
      `).all();
    } catch (e) {
      return [];
    }
  },

  // Cập nhật hoa hồng theo sản phẩm
  updateProductCommission(id, salaryPerLiter) {
    db.prepare(`
      UPDATE sales_product_commission SET salary_per_liter = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(salaryPerLiter, id);
    return { success: true };
  },

  // Thêm cấu hình hoa hồng cho sản phẩm cụ thể
  addProductCommission(productId, salaryPerLiter, productType = 'all') {
    let existing;
    if (productId) {
      existing = db.prepare(`
        SELECT id FROM sales_product_commission WHERE product_id = ?
      `).get(productId);
    } else {
      existing = db.prepare(`
        SELECT id FROM sales_product_commission
        WHERE product_id IS NULL AND product_type = ?
      `).get(productType);
    }

    if (existing) {
      // Cập nhật nếu đã tồn tại
      db.prepare(`
        UPDATE sales_product_commission SET salary_per_liter = ?, active = 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(salaryPerLiter, existing.id);
      return { id: existing.id, updated: true };
    }
    
    const result = db.prepare(`
      INSERT INTO sales_product_commission (product_id, product_type, salary_per_liter, active)
      VALUES (?, ?, ?, 1)
    `).run(productId || null, productType, salaryPerLiter);
    return { id: result.lastInsertRowid };
  },

  // Xóa cấu hình hoa hồng theo sản phẩm
  deleteProductCommission(id) {
    db.prepare('DELETE FROM sales_product_commission WHERE id = ?').run(id);
    return { success: true };
  },

  // Tính lương tháng cho 1 sales (sử dụng cấu hình lương riêng của từng staff)
  calculateMonthlySalary(salesId, year, month) {
    const yearStr = String(year);
    const monthStr = String(month).padStart(2, '0');

    // Lấy trạng thái đã trả
    const paidRecord = db.prepare(`
      SELECT status, paid_at FROM sales_monthly_salary
      WHERE sales_id = ? AND year = ? AND month = ?
    `).get(salesId, yearStr, monthStr);
    const isPaid = paidRecord && paidRecord.status === 'paid';

    // Lấy tất cả đơn hàng của khách được gán cho sales này trong tháng
    // Ưu tiên: staff_salary_config (riêng của từng staff) > sales_product_commission (mặc định)
    const salesData = db.prepare(`
      SELECT
        si.quantity,
        si.price,
        p.type as product_type,
        p.id as product_id,
        COALESCE(
          (SELECT ssc.salary_per_liter FROM staff_salary_config ssc 
           WHERE ssc.staff_id = ? AND ssc.product_type = p.type AND ssc.active = 1 LIMIT 1),
          (SELECT spc.salary_per_liter FROM sales_product_commission spc 
           WHERE spc.product_id = p.id AND spc.active = 1 LIMIT 1),
          (SELECT spc.salary_per_liter FROM sales_product_commission spc 
           WHERE spc.product_type = p.type AND spc.product_id IS NULL AND spc.active = 1 LIMIT 1),
          1000
        ) as salary_per_liter
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      JOIN products p ON p.id = si.product_id
      JOIN customer_sales_assignments csa ON csa.customer_id = s.customer_id
      WHERE csa.sales_id = ?
        AND s.type = 'sale'
        AND s.archived = 0
        AND strftime('%Y', s.date) = ?
        AND strftime('%m', s.date) = ?
        AND si.price > 0
    `).all(salesId, salesId, yearStr, monthStr);

    // Tính tổng lít và lương
    let totalLiters = 0;
    let totalSalary = 0;
    const byProductType = {};

    for (const row of salesData) {
      totalLiters += row.quantity;
      const salary = row.quantity * row.salary_per_liter;
      totalSalary += salary;

      const key = row.product_type || 'other';
      if (!byProductType[key]) {
        byProductType[key] = { liters: 0, salary: 0 };
      }
      byProductType[key].liters += row.quantity;
      byProductType[key].salary += salary;
    }

  // Tính hoa hồng mở cửa hàng
    const commissionConfig = this.getCommissionConfig();
    const commissionRate = commissionConfig.new_shop_commission || 500000;
    const commissionWindowDays = commissionConfig.new_shop_window_days || 30;
    const minimumKegLiters = commissionConfig.new_shop_min_keg_liters || 200;

    const qualifiedCustomers = db.prepare(`
      SELECT
        csa.customer_id,
        c.name as customer_name,
        csa.assigned_at,
        COALESCE(SUM(CASE WHEN p.type = 'keg' AND si.price > 0 THEN si.quantity ELSE 0 END), 0) as total_keg_liters
      FROM customer_sales_assignments csa
      JOIN customers c ON c.id = csa.customer_id
      LEFT JOIN sales s ON s.customer_id = csa.customer_id
        AND s.type = 'sale'
        AND s.archived = 0
        AND date(s.date) >= date(csa.assigned_at)
        AND date(s.date) <= date(csa.assigned_at, '+' || ? || ' days')
      LEFT JOIN sale_items si ON si.sale_id = s.id
      LEFT JOIN products p ON p.id = si.product_id
      WHERE csa.sales_id = ?
        AND strftime('%Y', csa.assigned_at) = ?
        AND strftime('%m', csa.assigned_at) = ?
        AND strftime('%Y-%m', c.created_at) = strftime('%Y-%m', csa.assigned_at)
      GROUP BY csa.customer_id, c.name, csa.assigned_at
      HAVING total_keg_liters >= ?
    `).all(commissionWindowDays, salesId, yearStr, monthStr, minimumKegLiters);

    const commissionAmount = qualifiedCustomers.length * commissionRate;

    return {
      salesId,
      year,
      month,
      totalLiters: Math.round(totalLiters * 100) / 100,
      totalSalary: Math.round(totalSalary),
      commissionAmount: Math.round(commissionAmount),
      totalAmount: Math.round(totalSalary + commissionAmount),
      newCustomersCount: qualifiedCustomers.length,
      commissionRate: commissionRate,
      commissionWindowDays,
      minimumKegLiters,
      qualifiedCustomers,
      isPaid: isPaid || false,
      paidAt: paidRecord && paidRecord.paid_at || null,
      byProductType
    };
  },

  // Tính lương tất cả sales trong tháng
  calculateAllMonthlySalaries(year, month) {
    const staff = this.getAll();
    const results = [];
    
    for (const s of staff) {
      const salary = this.calculateMonthlySalary(s.id, year, month);
      results.push({
        ...s,
        ...salary
      });
    }
    
    return results;
  },

  // Ghi chú chi phí nhân công cho nhân viên bán
  _salaryExpenseDescription(salesId, year, month, calc) {
    const staff = this.getById(salesId);
    const name = (staff && staff.name) || ('Nhân viên #' + salesId);
    const mm = String(month).padStart(2, '0');
    let desc = 'Trả lương nhân viên bán ' + name + ' tháng ' + mm + '/' + year;
    desc += ' — lương sản lượng ' + SalaryExpense.fmt(calc.totalSalary) + 'đ (' + (calc.totalLiters || 0) + ' L)';
    if (calc.commissionAmount > 0) {
      desc += '; hoa hồng mở cửa hàng ' + SalaryExpense.fmt(calc.commissionAmount) + 'đ (' + (calc.newCustomersCount || 0) + ' khách đạt)';
    }
    desc += '; thực trả ' + SalaryExpense.fmt(calc.totalAmount) + 'đ';
    return desc;
  },

  // Lưu kết quả tính lương vào database
  saveMonthlySalary(salesId, year, month) {
    const calc = this.calculateMonthlySalary(salesId, year, month);
    let expenseResult = null;
    let recordId = null;
    const self = this;

    const tx = db.transaction(() => {
      const existing = db.prepare(`
        SELECT id, status FROM sales_monthly_salary WHERE sales_id = ? AND year = ? AND month = ?
      `).get(salesId, year, month);

      if (existing) {
        db.prepare(`
          UPDATE sales_monthly_salary SET
            total_liters = ?,
            salary_amount = ?,
            commission_amount = ?,
            total_amount = ?
          WHERE id = ?
        `).run(calc.totalLiters, calc.totalSalary, calc.commissionAmount, calc.totalAmount, existing.id);
        recordId = existing.id;
        if (existing.status === 'paid') {
          expenseResult = SalaryExpense.upsertSalaryExpense({
            refType: 'sales_salary', refId: recordId,
            refKey: SalaryExpense.buildRefKey('sales_salary', salesId, year, month),
            amount: calc.totalAmount,
            description: self._salaryExpenseDescription(salesId, year, month, calc),
          });
        }
      } else {
        const ins = db.prepare(`
          INSERT INTO sales_monthly_salary (sales_id, year, month, total_liters, salary_amount, commission_amount, total_amount)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(salesId, year, month, calc.totalLiters, calc.totalSalary, calc.commissionAmount, calc.totalAmount);
        recordId = ins.lastInsertRowid;
      }
    });
    tx();
    SalaryExpense.emitSalaryExpense(expenseResult);
    calc.id = recordId;
    calc.salaryExpense = expenseResult && expenseResult.expense
      ? { action: expenseResult.action, id: expenseResult.expense.id, amount: expenseResult.expense.amount }
      : null;
    return calc;
  },

  // Lấy lịch sử lương của 1 sales
  getSalaryHistory(salesId) {
    return db.prepare(`
      SELECT * FROM sales_monthly_salary
      WHERE sales_id = ?
      ORDER BY year DESC, month DESC
    `).all(salesId);
  },

  // Lấy lịch sử hoa hồng
  getCommissionHistory(salesId) {
    return db.prepare(`
      SELECT sc.*, c.name as customer_name
      FROM sales_commissions sc
      LEFT JOIN customers c ON c.id = sc.customer_id
      WHERE sc.sales_id = ?
      ORDER BY sc.created_at DESC
    `).all(salesId);
  },

  // Đánh dấu hoa hồng đã trả
  markCommissionPaid(commissionId) {
    db.prepare(`
      UPDATE sales_commissions SET status = 'paid', paid_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(commissionId);
    return { success: true };
  },

  // Đánh dấu lương tháng đã trả (hoặc hoàn tác khi paid=false).
  // Đã trả -> tự ghi chi phí nhân công (số thực trả); hoàn tác -> archived.
  markSalaryPaid(salesId, year, month, paid = true) {
    const sid = parseInt(salesId, 10);
    const y = parseInt(year, 10);
    const m = parseInt(month, 10);
    if (!sid || !y || !m) return { success: false, error: 'Thiếu nhân viên hoặc kỳ lương' };
    const refKey = SalaryExpense.buildRefKey('sales_salary', sid, y, m);
    let expenseResult = null;
    let recordId = null;
    let totalAmount = 0;
    const self = this;

    const tx = db.transaction(() => {
      const existing = db.prepare(`
        SELECT * FROM sales_monthly_salary WHERE sales_id = ? AND year = ? AND month = ?
      `).get(sid, y, m);

      if (!paid) {
        if (existing) {
          db.prepare(`
            UPDATE sales_monthly_salary SET status = 'pending', paid_at = NULL
            WHERE id = ?
          `).run(existing.id);
          recordId = existing.id;
        }
        const archived = SalaryExpense.archiveSalaryExpense(refKey);
        expenseResult = archived ? { action: 'archived', expense: archived } : null;
        return;
      }

      // Đã có bản ghi lương -> dùng ĐÚNG số tiền đã lưu (admin đã xem/chốt),
      // không tính lại theo doanh số (tránh ghi đè về 0 khi chưa có đơn).
      // Chưa có bản ghi -> tính và lưu ngay trong cùng transaction.
      let calc;
      if (existing) {
        calc = {
          totalLiters: Number(existing.total_liters) || 0,
          totalSalary: Number(existing.salary_amount) || 0,
          commissionAmount: Number(existing.commission_amount) || 0,
          totalAmount: Number(existing.total_amount) || 0,
          newCustomersCount: 0,
        };
        totalAmount = calc.totalAmount;
        db.prepare(`
          UPDATE sales_monthly_salary SET status = 'paid', paid_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(existing.id);
        recordId = existing.id;
      } else {
        calc = self.calculateMonthlySalary(sid, y, m);
        totalAmount = calc.totalAmount;
        const ins = db.prepare(`
          INSERT INTO sales_monthly_salary
            (sales_id, year, month, total_liters, salary_amount, commission_amount, total_amount, status, paid_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'paid', CURRENT_TIMESTAMP)
        `).run(sid, y, m, calc.totalLiters, calc.totalSalary, calc.commissionAmount, calc.totalAmount);
        recordId = ins.lastInsertRowid;
      }
      expenseResult = SalaryExpense.upsertSalaryExpense({
        refType: 'sales_salary', refId: recordId, refKey,
        amount: calc.totalAmount,
        description: self._salaryExpenseDescription(sid, y, m, calc),
      });
    });
    tx();
    SalaryExpense.emitSalaryExpense(expenseResult);
    return {
      success: true,
      status: paid ? 'paid' : 'pending',
      salaryId: recordId,
      totalAmount,
      salaryExpense: expenseResult && expenseResult.expense
        ? { action: expenseResult.action, id: expenseResult.expense.id, amount: expenseResult.expense.amount, description: expenseResult.expense.description }
        : null,
    };
  },

  // Lấy tổng hợp doanh số theo sản phẩm cho 1 sales
  getSalesBreakdown(salesId, year, month) {
    const yearStr = String(year);
    const monthStr = String(month).padStart(2, '0');

    return db.prepare(`
      SELECT
        p.name as product_name,
        p.type as product_type,
        SUM(si.quantity) as total_liters,
        SUM(si.quantity * spc.salary_per_liter) as total_salary
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      JOIN products p ON p.id = si.product_id
      JOIN customer_sales_assignments csa ON csa.customer_id = s.customer_id
      LEFT JOIN sales_product_commission spc ON (spc.product_id = p.id OR spc.product_type = 'all')
      WHERE csa.sales_id = ?
        AND s.type = 'sale'
        AND s.archived = 0
        AND strftime('%Y', s.date) = ?
        AND strftime('%m', s.date) = ?
        AND si.price > 0
        AND spc.active = 1
      GROUP BY p.id
      ORDER BY total_liters DESC
    `).all(salesId, yearStr, monthStr);
  }
};

module.exports = SalesStaffService;
