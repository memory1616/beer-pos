/**
 * Helper cho test — lấy ngày theo múi giờ Việt Nam (Asia/Ho_Chi_Minh).
 *
 * ⚠️ VÌ SAO CẦN (2026-11-30):
 *   Nghiệp vụ (DeliveryService.checkDeliveryDateLock) so sánh ngày giao với
 *   `db.getVietnamDateStr()` — tức ngày theo GIỜ VIỆT NAM (UTC+7).
 *
 *   Trong khi đó test tạo dữ liệu bằng `date('now')` của SQLite — đó là ngày
 *   theo GIỜ UTC. Giữa 00:00 và 07:00 giờ VN, hai múi giờ lệch nhau 1 ngày:
 *
 *     UTC 29/11 17:00  →  date('now') = '2026-11-29'
 *     VN  30/11 00:00  →  getVietnamDateStr() = '2026-11-30'
 *     → daysPassed = 1  →  phiếu bị khoá nhầm (EDIT_LOCKED_PAST_DAY)
 *
 *   Hậu quả: test chạy sau nửa đêm (giờ VN) FAIL một cách ngẫu nhiên, dù
 *   logic ứng dụng hoàn toàn đúng. Đã quan sát thực tế: 5 suite fail lúc
 *   00:01 ngày 30/11 trên `main` (trước đó chạy lúc 23:10 ngày 29/11 → PASS).
 *
 *   Cách sửa đúng: dùng ngày VIỆT NAM trong test, khớp với nghiệp vụ.
 */

/**
 * Ngày hôm nay theo giờ Việt Nam (YYYY-MM-DD).
 * Dùng đúng công thức của ứng dụng (`db.getVietnamDateStr()`): UTC + 7 giờ.
 */
function vietnamToday() {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return (
    vn.getUTCFullYear() +
    '-' +
    String(vn.getUTCMonth() + 1).padStart(2, '0') +
    '-' +
    String(vn.getUTCDate()).padStart(2, '0')
  );
}

/**
 * Ngày theo giờ Việt Nam, dịch chuyển `offsetDays` ngày.
 * @param {number} offsetDays số ngày lệch (âm = quá khứ, dương = tương lai)
 */
function vietnamDate(offsetDays = 0) {
  const vn = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000 + 7 * 60 * 60 * 1000);
  return (
    vn.getUTCFullYear() +
    '-' +
    String(vn.getUTCMonth() + 1).padStart(2, '0') +
    '-' +
    String(vn.getUTCDate()).padStart(2, '0')
  );
}

module.exports = { vietnamToday, vietnamDate };
