const fs = require('fs');
const path = require('path');

describe('VietQR content consistency', () => {
  test('debts.js và sales-invoice.js cùng dùng template hóa đơn HD<id>', () => {
    const root = path.join(__dirname, '..');
    const debts = fs.readFileSync(path.join(root, 'public/js/debts.js'), 'utf8');
    const sales = fs.readFileSync(path.join(root, 'public/js/sales-invoice.js'), 'utf8');
    expect(debts).toContain('Thanh toan HD {invoice_id}');
    expect(sales).toContain('Thanh toan HD {invoice_id}');
    expect(debts).toContain('claimState.orders[0]');
    expect(debts).toContain("content.replace(/\\{invoice_id\\}/gi, String(invoiceId || claimState.customerId || ''))");
  });
});
