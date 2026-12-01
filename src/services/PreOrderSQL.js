/**
 * PreOrderSQL — điều kiện SQL dùng chung cho đơn đặt trước
 * ─────────────────────────────────────────────────────────────────────────────
 * Đơn đặt trước (`preorder_status = 'SCHEDULED'`) CHƯA giao → CHƯA ghi nhận
 * doanh thu. Mọi query tính doanh thu / sản lượng / báo cáo PHẢI loại trừ
 * các đơn này, nếu không sẽ tính trước doanh thu (sai nghiệp vụ).
 *
 * CÁCH DÙNG:
 *   const PreOrderSQL = require('../../src/services/PreOrderSQL');
 *
 *   // Doanh thu đã ghi nhận (bỏ qua đơn chờ):
 *   WHERE s.type = 'sale' AND ${PreOrderSQL.COUNTED_FILTER}
 *
 *   // Chỉ đơn đang chờ đẩy:
 *   WHERE s.type = 'sale' AND ${PreOrderSQL.PENDING_FILTER}
 */

/**
 * Điều kiện loại trừ đơn đặt trước chưa release (dùng khi tính doanh thu).
 * Dùng trong mệnh đề WHERE với alias bảng `s` (bảng `sales`).
 */
const COUNTED_FILTER = "COALESCE(s.preorder_status, '') != 'SCHEDULED'";

/**
 * Điều kiện loại trừ đơn đặt trước chưa release — bản không cần alias
 * (dùng khi query không có JOIN, ví dụ `FROM sales WHERE ...`).
 */
const COUNTED_FILTER_NO_ALIAS = "COALESCE(preorder_status, '') != 'SCHEDULED'";

/**
 * Điều kiện chỉ lấy đơn đặt trước chưa release (dùng cho màn "chờ đẩy").
 */
const PENDING_FILTER = "s.preorder_status = 'SCHEDULED'";

/**
 * Điều kiện chỉ lấy đơn đặt trước chưa release — bản không cần alias.
 */
const PENDING_FILTER_NO_ALIAS = "preorder_status = 'SCHEDULED'";

/**
 * Biểu thức "ngày giao" cho Driver Portal / danh sách giao hàng.
 *
 * ⚠️ QUAN TRỌNG (2026-11-23):
 *   Driver Portal lọc đơn theo `COALESCE(DATE(s.created_on), DATE(s.date))`
 *   — ngày LỊCH THỰC tạo đơn (giữ đơn tạo sau 19:00 trong ngày đó).
 *   Nhưng đơn ĐẶT TRƯỚC có ngày giao là `preorder_date` ≠ `created_on`
 *   (đặt hôm nay, giao ngày mai) → đơn đã release KHÔNG xuất hiện trong
 *   danh sách giao hàng của ngày giao.
 *
 *   → Với đơn đặt trước đã RELEASED: dùng `preorder_date` làm ngày giao.
 *   → Với đơn thường: giữ nguyên `COALESCE(DATE(s.created_on), DATE(s.date))`.
 *
 * Dùng trong mệnh đề WHERE với alias bảng `s` (bảng `sales`).
 */
const DELIVERY_DATE_EXPR = `CASE
    WHEN s.preorder_status = 'RELEASED' AND s.preorder_date IS NOT NULL
      THEN DATE(s.preorder_date)
    ELSE COALESCE(DATE(s.created_on), DATE(s.date))
  END`;

/**
 * Biểu thức "ngày giao" — bản không cần alias (dùng khi query không có JOIN).
 */
const DELIVERY_DATE_EXPR_NO_ALIAS = `CASE
    WHEN preorder_status = 'RELEASED' AND preorder_date IS NOT NULL
      THEN DATE(preorder_date)
    ELSE COALESCE(DATE(created_on), DATE(date))
  END`;

/**
 * Điều kiện loại đơn GIAO TƯƠNG LAI khỏi kỳ (ngày/tháng/tuần) hiện tại.
 *
 * ⚠️ VÌ SAO CẦN:
 *   Với đơn ĐẶT TRƯỚC, `sales.date` = NGÀY GIAO (có thể tương lai).
 *   `COUNTED_FILTER` đã loại đơn `SCHEDULED` (chưa release), nhưng đơn
 *   `RELEASED` có `date` = ngày giao cũng có thể vượt sang tháng sau khi
 *   kỳ tính doanh thu đã mở (ví dụ báo cáo tháng 12 lấy từ 01/12 trong khi
 *   đơn giao 05/12 đã release).
 *
 *   → Khi lọc theo KỲ, luôn dùng CẢ HAI điều kiện:
 *       AND <COUNTED_FILTER>              -- đơn chờ không tính doanh thu
 *       AND DATE(s.date) <= DATE(:today)  -- không tính đơn giao tương lai
 *
 * AN TOÀN: đơn thường có `date` = ngày lập ≤ hôm nay; đơn RELEASED có
 * `date` = `preorder_date` (nếu ≤ hôm nay thì `date` cũng ≤ hôm nay).
 */
const NOT_FUTURE_FILTER = 'DATE(s.date) <= DATE(?)';

/** Bản không cần alias (dùng khi query không có JOIN, ví dụ `FROM sales`). */
const NOT_FUTURE_FILTER_NO_ALIAS = 'DATE(date) <= DATE(?)';

/**
 * NGÀY GIAO của 1 đơn — nguồn sự thật duy nhất ở tầng JS.
 *
 * - Đơn đặt trước đã RELEASED → `preorder_date` (ngày giao mong muốn).
 * - Đơn đặt trước còn SCHEDULED → `created_on`, trừ khi `includeScheduled`
 *   (dùng bởi `DuplicateSaleCheck` để chặn trùng sớm theo ngày giao dự kiến).
 * - Đơn thường → `created_on` (ngày lập), fallback `date`.
 *
 * ⚠️ Hành vi cũ được bảo toàn:
 *   `DeliveryService.getScheduledDateForSale`  → `includeScheduled = false`
 *   `DuplicateSaleCheck.getSaleDeliveryDate`   → `includeScheduled = true`
 *
 * @param {object} sale - row `sales`
 * @param {{includeScheduled?: boolean}} [opts]
 * @returns {string|null} YYYY-MM-DD
 */
function getDeliveryDate(sale, opts = {}) {
  if (!sale) return null;

  const take = (v) => {
    if (!v) return null;
    const m = String(v).trim().match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
  };

  const status = sale.preorder_status;

  if (status === 'RELEASED') {
    const preorderDate = take(sale.preorder_date);
    if (preorderDate) return preorderDate;
  } else if (status && opts.includeScheduled) {
    // `includeScheduled` = dùng `preorder_date` cho MỌI đơn đặt trước còn
    // chờ (kể cả trạng thái lạ) — giữ đúng hành vi cũ của
    // `DuplicateSaleCheck` (cũ: BẤT KỲ `preorder_status` khác null).
    const preorderDate = take(sale.preorder_date);
    if (preorderDate) return preorderDate;
  }

  return take(sale.created_on) || take(sale.date);
}

/**
 * Bo khoi canh bao doanh so khach MO QUAN trong ky danh gia.
 *
 * Ly do: khach moi mo quan trong ky danh gia (hoac sau do) CHUA co don nao
 * trong ky do -> so luong = 0 -> luon "thieu hut" so voi ky vong.
 * Day la canh bao SAI (khach moi chua co co hoi mua).
 *
 * QUY TAC (2026-11-23):
 *   - Chi canh bao khach da TON TAI TRUOC ngay dau ky danh gia.
 *   - "Quan moi" = THANG MO QUAN = thang co `created_at` (khop voi
 *     PromotionService.isNewShopEligible).
 *   - Thang MO QUAN thuoc ky danh gia: thang do chi moi co 1 phan -> cung
 *     khong fair so voi ky vong ca thang -> cung loai.
 *
 * Vi du:
 *   - KPI alerts danh gia thang 10/2026 -> loai khach tao tu 01/10/2026.
 *   - Customers alerts danh gia thang 11/2026 -> loai khach tao tu 01/11/2026.
 *
 * @param {string} alias - alias bang khach (vi du 'c'), rong neu khong dung
 * @param {string} periodStart - ngay dau ky danh gia (YYYY-MM-DD)
 * @returns {string} dieu kien SQL (dung cho WHERE)
 */
function newShopExcludeFilter(alias) {
  const p = alias ? alias + '.' : '';
  // Khach khong co created_at -> coi nhu khach cu -> van canh bao.
  return `(${p}created_at IS NULL OR date(${p}created_at) < date(?))`;
}

module.exports = {
  COUNTED_FILTER,
  COUNTED_FILTER_NO_ALIAS,
  PENDING_FILTER,
  PENDING_FILTER_NO_ALIAS,
  DELIVERY_DATE_EXPR,
  DELIVERY_DATE_EXPR_NO_ALIAS,
  NOT_FUTURE_FILTER,
  NOT_FUTURE_FILTER_NO_ALIAS,
  getDeliveryDate,
  newShopExcludeFilter,
  // Alias cũ — giữ để không phá code đang gọi.
  REVENUE_FILTER: COUNTED_FILTER,
  REVENUE_FILTER_NO_ALIAS: COUNTED_FILTER_NO_ALIAS,
};
