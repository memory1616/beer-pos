'use strict';

/**
 * CSP directives — nguồn sự thật duy nhất cho Helmet CSP.
 * Tách ra để màn hình trạng thái bảo mật (/api/health-reports/security-status)
 * đọc được cấu hình hiện tại mà KHÔNG phải require server.js (tránh khởi động
 * vòng lặp / mở port khi chạy test).
 *
 * ⚠️ Giữ NGUYÊN giá trị như trước — không siết unsafe-inline đột ngột (nhiều
 * view đang dùng inline script/style). Finding BP-SEC-08 được báo cáo OPEN.
 */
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
    'http://103.195.236.38:3000',
    'https://103.195.236.38:3000',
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
