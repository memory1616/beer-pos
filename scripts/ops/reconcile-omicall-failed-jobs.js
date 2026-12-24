/**
 * Đối soát job thông báo OmniCall thất bại (2026-12-03 → 2026-12-05)
 * theo hạng mục còn mở trong docs/ops/TRANG_THAI_PRODUCTION_2026-12-22.md.
 *
 * CHỈ ĐỌC — không UPDATE/INSERT bất kỳ bảng nào, không gửi lại tin.
 * Chạy trên bản sao DB:
 *   DB_PATH=<bản sao.sqlite> node scripts/ops/reconcile-omicall-failed-jobs.js
 * Hoặc chạy trên DB thường (dbWriteGuard vẫn chặn ghi vì allowWrite: false).
 *
 * Kết quả in ra danh sách job cần đối soát tay, không chứa nội dung tin nhắn
 * hay số điện thoại khách thật.
 */
process.env.TZ = 'Asia/Ho_Chi_Minh';
const guard = require('../../src/utils/dbWriteGuard');
guard.requireSafeDb({ context: 'chỉ đọc: reconcile-omicall-failed-jobs.js', allowWrite: false });
const db = require('../../database');

const hasTable = db.prepare(
  "SELECT 1 FROM sqlite_master WHERE type='table' AND name='debt_notification_jobs'"
).get();
if (!hasTable) {
  console.log('Bảng debt_notification_jobs chưa tồn tại → không có job cần đối soát.');
  db.close();
  process.exit(0);
}

const columns = new Set(
  db.prepare('PRAGMA table_info(debt_notification_jobs)').all().map((c) => c.name)
);
const hasCreatedAt = columns.has('created_at');
const hasProvider = columns.has('provider');
const hasLastError = columns.has('last_error');
const hasLastErrorCode = columns.has('last_error_code');

const where = [
  "status = 'failed'",
  hasProvider ? "(provider LIKE '%omicall%' OR provider = 'fallback' OR provider LIKE '%fallback%')" : '1=1'
];
const params = [];
if (hasCreatedAt) {
  where.push('created_at >= ? AND created_at < ?');
  params.push('2026-12-03 00:00:00', '2026-12-06 00:00:00');
}

const sql = `
  SELECT id, customer_id, transaction_id, event_type, group_id,
         ${hasProvider ? 'provider,' : "'unknown' AS provider,"}
         ${hasCreatedAt ? 'created_at,' : "'' AS created_at,"}
         ${hasLastError ? 'last_error,' : "'' AS last_error,"}
         ${hasLastErrorCode ? 'last_error_code' : "'' AS last_error_code"}
    FROM debt_notification_jobs
   WHERE ${where.join(' AND ')}
   ORDER BY id
`;
const rows = db.prepare(sql).all(...params);

console.log('=== Đối soát job OmniCall thất bại 2026-12-03 → 2026-12-05 (CHỈ ĐỌC) ===');
console.log('Tổng số job:', rows.length);
if (rows.length) {
  const byProvider = {};
  const byDay = {};
  for (const r of rows) {
    byProvider[r.provider || 'unknown'] = (byProvider[r.provider || 'unknown'] || 0) + 1;
    const day = String(r.created_at || '').slice(0, 10) || 'unknown';
    byDay[day] = (byDay[day] || 0) + 1;
  }
  console.log('Theo provider:', JSON.stringify(byProvider));
  console.log('Theo ngày:', JSON.stringify(byDay));
  console.table(rows.map((r) => ({
    id: r.id,
    customer_id: r.customer_id,
    transaction_id: r.transaction_id,
    event_type: r.event_type,
    provider: r.provider,
    created_at: r.created_at,
    last_error_code: r.last_error_code,
    last_error: r.last_error ? String(r.last_error).slice(0, 90) : ''
  })));
  console.log('Lưu ý: CP11 đã gỡ OmniCall/fallback khỏi runtime — KHÔNG gửi lại các job này.');
}

db.close();
process.exit(0);
