/**
 * CORS cho `/api` (BP-SEC-07).
 *
 * Trước đây: origin KHÔNG nằm trong allowlist vẫn nhận
 * `Access-Control-Allow-Origin: *` → mọi trang web đọc được phản hồi.
 * Nay: chỉ origin trong allowlist mới được echo lại; origin lạ KHÔNG nhận
 * header CORS → trình duyệt chặn.
 *
 * `*` chỉ được xử lý khi người vận hành KHAI BÁO RÕ trong allowlist.
 * Giá trị mặc định của ứng dụng KHÔNG phải `*` (xem `src/http/allowedOrigins.js`).
 */

/**
 * @param {string[]} allowedOrigins  danh sách origin (có thể chứa `'*'`)
 * @returns {import('express').RequestHandler}
 */
function createCorsMiddleware(allowedOrigins) {
  const list = Array.isArray(allowedOrigins)
    ? allowedOrigins.map((o) => String(o).trim()).filter(Boolean)
    : ['*'];
  const allowAll = list.includes('*');

  return function apiCors(req, res, next) {
    const origin = req.headers.origin;

    if (origin && (allowAll || list.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      // Phản hồi phụ thuộc Origin → cache phải tách theo Origin.
      res.setHeader('Vary', 'Origin');
    }
    // Origin không hợp lệ → KHÔNG đặt Access-Control-Allow-Origin.
    // (Không đặt `*`: đó chính là lỗi BP-SEC-07.)

    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Version');

    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  };
}

module.exports = { createCorsMiddleware };
