'use strict';

/**
 * CSP directives — nguồn sự thật duy nhất cho Helmet CSP.
 * Tách ra để màn hình trạng thái bảo mật (/api/health-reports/security-status)
 * đọc được cấu hình hiện tại mà KHÔNG phải require server.js (tránh khởi động
 * vòng lặp / mở port khi chạy test).
 *
 * ⚠️ Giữ unsafe-inline cho script/style tới khi mọi inline script chuyển
 * sang nonce/hash (nhiều view đang dùng inline script/style). Finding
 * BP-SEC-08 vẫn OPEN có chủ đích. IP trần cũ trong connectSrc đã gỡ —
 * khai báo nguồn kết nối bổ sung qua CSP_EXTRA_CONNECT_SRC (phân tách dấu phẩy).
 */
const extraConnectSrc = String(process.env.CSP_EXTRA_CONNECT_SRC || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

module.exports = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
  scriptSrcAttr: ["'unsafe-inline'"],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
  styleSrcElem: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
  imgSrc: [
    "'self'",
    'data:',
    'https:',
    'https://img.vietqr.io',
    'https://*.basemaps.cartocdn.com',
    'https://server.arcgisonline.com',
    'https://*.arcgisonline.com',
  ],
  connectSrc: [
    "'self'",
    ...extraConnectSrc,
    'https://admin.biatuoitayninh.com',
    'https://biatuoitayninh.com',
    'https://giaohang.biatuoitayninh.com',
    'https://admin.biatuoitayninh.store',
    'https://biatuoitayninh.store',
    'https://giaohang.biatuoitayninh.store',
    'https://img.vietqr.io',
    'https://unpkg.com',
    'https://cdn.jsdelivr.net',
    'https://*.basemaps.cartocdn.com',
    'https://server.arcgisonline.com',
    'https://*.arcgisonline.com',
    'https://tile.openstreetmap.org',
    'wss://admin.biatuoitayninh.com',
    'wss://giaohang.biatuoitayninh.com',
    'ws://admin.biatuoitayninh.com',
    'ws://giaohang.biatuoitayninh.com',
    'wss://admin.biatuoitayninh.store',
    'wss://giaohang.biatuoitayninh.store',
    'ws://admin.biatuoitayninh.store',
    'ws://giaohang.biatuoitayninh.store',
  ],
  fontSrc: ["'self'"],
  objectSrc: ["'none'"],
  mediaSrc: ["'self'"],
  frameSrc: ["'none'"],
};
