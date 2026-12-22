/**
 * BP-SEC-07 — cấu hình origin cho HTTP CORS và Socket.IO.
 *
 * Chỉ đọc biến môi trường `ALLOWED_ORIGINS` (phân tách bằng dấu phẩy).
 * Khi không cấu hình: trả mảng rỗng → fail-closed, không phát `*` và
 * socket từ chối mọi origin lạ. Test local chạy same-origin/loopback vẫn
 * qua vì client không gửi Origin.
 */
function getAllowedOrigins(env = process.env) {
  return String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => String(origin).trim())
    .filter(Boolean);
}

/**
 * Socket.IO chấp nhận:
 *  - origin nằm trong allowlist;
 *  - handshake không có origin (same-origin / script local / test);
 *  - loopback (http://localhost, http://127.0.0.1) khi chưa cấu hình
 *    allowlist, để dev/local không bị khoá.
 *
 * Khi đã có allowlist, loopback KHÔNG tự động được phép — phải khai báo
 * rõ trong `ALLOWED_ORIGINS`.
 */
function isSocketOriginAllowed(origin, allowedOrigins = getAllowedOrigins()) {
  if (!origin) return true;
  const list = Array.isArray(allowedOrigins) ? allowedOrigins : [];
  // Cấu hình cũ dùng '*' (ecosystem.config.js / .env.example). Tiếp tục hiểu
  // đây là wildcard cho Socket.IO để không làm gãy realtime production khi
  // chuyển sang allowlistMatcher.
  if (list.includes('*')) return true;
  if (list.length) return list.includes(origin);

  try {
    const url = new URL(origin);
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch (_) {
    return false;
  }
}

module.exports = { getAllowedOrigins, isSocketOriginAllowed };
