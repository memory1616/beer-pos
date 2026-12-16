/**
 * Tài khoản và database chỉ dùng cho browser test cục bộ.
 * Không phải mật khẩu production. serve.js đặt các biến này
 * trước khi nạp server, nên file .env không ghi đè.
 */
const path = require('path');

module.exports = {
  PORT: '3037',
  HOST: '127.0.0.1',
  ADMIN_USER: 'admin',
  ADMIN_PASSWORD: 'Visual-local-2026!',
  DB_PATH: path.join(__dirname, '..', '..', '.tmp-inspect', 'ds11-visual.sqlite'),
};
