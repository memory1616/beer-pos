/**
 * Đối soát SỐ VỎ KHÁCH (read-only) — B6.1-E.
 *
 * Kiểm tra 3 nguồn có khớp nhau không:
 *   1. `customers.keg_balance`              (số dư hiện tại của khách)
 *   2. `keg_stats.customer_holding`         (tổng hiển thị ở trang kho)
 *   3. `keg_transactions_log`               (lịch sử giao dịch vỏ)
 *
 * KHÔNG ghi gì vào DB. Chỉ in báo cáo lệch.
 * Dùng: node scripts/audit/check-keg-balance.js
 *
 * ⚠️ Ledger là lịch sử TÍCH LUỸ nên có thể bắt đầu trước mốc số dư hiện tại
 *    (dữ liệu cũ, chỉnh tay). Vì vậy cột `ledger` chỉ để THAM KHẢO — chỉ báo
 *    MISMATCH khi chênh lệch giữa `keg_balance` và `customer_holding`.
 */
process.env.NODE_ENV = 'test';

const db = require('../../database');

function num(n) {
  return Number(n) || 0;
}

const holdingRow = db.prepare('SELECT customer_holding FROM keg_stats WHERE id = 1').get();
const sumBalance = num(
  db.prepare('SELECT COALESCE(SUM(keg_balance), 0) AS t FROM customers').get().t
);
const holding = num(holdingRow ? holdingRow.customer_holding : 0);

console.log('=== Đối soát số vỏ khách (read-only) ===');
console.log('SUM(customers.keg_balance)   =', sumBalance);
console.log('keg_stats.customer_holding   =', holding);
console.log(
  'chênh lệch (holding - SUM)    =',
  holding - sumBalance,
  holding === sumBalance ? '✓ KHỚP' : '✗ LỆCH'
);

// Khách có số vỏ âm (không nên xảy ra).
const negative = db
  .prepare('SELECT id, name, keg_balance FROM customers WHERE keg_balance < 0')
  .all();
if (negative.length) {
  console.log('\n✗ Khách có số vỏ ÂM:');
  negative.forEach((c) => console.log(`  #${c.id} ${c.name}: ${c.keg_balance}`));
} else {
  console.log('\n✓ Không có khách âm vỏ.');
}

// Ledger tham khảo: chỉ in các khách lệch lớn so với ledger (không kết luận).
const ledgerRows = db
  .prepare(
    `SELECT c.id, c.name, c.keg_balance,
            COALESCE(SUM(CASE WHEN k.type IN ('deliver','gift') THEN k.quantity
                              WHEN k.type IN ('collect','sell_empty','lost','replacement') THEN -k.quantity
                              ELSE 0 END), 0) AS ledger
       FROM customers c
       LEFT JOIN keg_transactions_log k ON k.customer_id = c.id
      WHERE c.archived = 0
      GROUP BY c.id
      HAVING ABS(COALESCE(c.keg_balance,0) - ledger) > 0`
  )
  .all();

console.log(`\nLedger tham khảo: ${ledgerRows.length} khách lệch so với lịch sử giao dịch`);
console.log('(không kết luận sai/đúng — ledger có thể bắt đầu trước mốc số dư hiện tại)');
ledgerRows.slice(0, 20).forEach((r) => {
  console.log(`  #${r.id} ${r.name}: balance=${r.keg_balance} ledger=${r.ledger}`);
});

const ok = holding === sumBalance && negative.length === 0;
console.log('\nKẾT LUẬN:', ok ? '✓ ĐỒNG NHẤT' : '✗ CẦN ĐỐI CHIẾU TAY (không tự sửa)');
process.exit(ok ? 0 : 1);
