/**
 * HTML page routes (landing, install, driver portal, admin app pages).
 *
 * Tách khỏi `server.js` để server.js chỉ còn bootstrap + middleware.
 * Gọi từ server.js: `require('./routes/pages')(app, { optionalAuth, adminPageGuard })`.
 *
 * Thứ tự quan trọng: guard trang quản trị phải mount TRƯỚC mọi route HTML
 * quản trị (xem chú thích ở installAdminPageGuard).
 */
const path = require('path');

const { getAppMode } = require('../src/utils/appMode');

const VIEWS = path.join(__dirname, '..', 'views');

function noCache(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
}

function sendPageNoCache(res, viewName) {
  noCache(res);
  res.sendFile(path.join(VIEWS, viewName));
}

module.exports = function installPages(app, { optionalAuth, adminPageGuard }) {
  // Landing page — public domain
  app.get('/', (req, res) => {
    const mode = getAppMode(req);
    if (mode === 'admin') {
      // Admin subdomain: serve admin dashboard
      return res.sendFile(path.join(VIEWS, 'dashboard.html'));
    }
    if (mode === 'driver') {
      // Driver subdomain: serve Driver Portal
      return res.redirect('/driver');
    }
    // Public domain: serve landing page
    res.sendFile(path.join(__dirname, '..', 'public', 'landing.html'));
  });

  // Hướng dẫn cài app lên iPhone (Add to Home Screen) — public, không cần login.
  // Đăng ký TRƯỚC guard để tài xế / khách cũng xem được.
  app.get('/install', (req, res) => {
    noCache(res);
    res.sendFile(path.join(VIEWS, 'install.html'));
  });

  // ==================== DRIVER PORTAL PAGES ====================
  // Guard trang HTML quản trị: tài xế (role DRIVER) bị chặn ở BACKEND.
  // Phải mount TRƯỚC mọi route trả HTML quản trị.
  //
  // KHÔNG dựa vào header `Accept` để quyết định có guard hay không —
  // attacker có thể bỏ Accept để lách guard. Thay vào đó:
  //   - /api/*            → bỏ qua (đã có apiGuard riêng)
  //   - đường dẫn có ĐUÔI FILE (static asset: .js/.css/.png…) → bỏ qua
  //   - mọi request còn lại → guard (đây là đường dẫn HTML/trang)
  app.use((req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    // Static asset: có phần mở rộng file ở cuối (không tính query string)
    const cleanPath = req.path.split('?')[0];
    if (/\.[a-zA-Z0-9]{2,5}$/.test(cleanPath)) return next();
    return optionalAuth(req, res, () => adminPageGuard(req, res, next));
  });

  // Trang riêng cho tài xế: /driver, /driver/ban-hang, /driver/giao-hang, /driver/khach-hang
  app.get('/driver', (req, res) => {
    if (getAppMode(req) !== 'driver') {
      // Domain admin/public không mở Driver Portal → chuyển hướng admin
      return res.redirect('/');
    }
    sendPageNoCache(res, path.join('driver', 'index.html'));
  });

  app.get('/driver/ban-hang', (req, res) => sendPageNoCache(res, path.join('driver', 'sale.html')));
  app.get('/driver/giao-hang', (req, res) =>
    sendPageNoCache(res, path.join('driver', 'delivery.html'))
  );
  app.get('/driver/khach-hang', (req, res) =>
    sendPageNoCache(res, path.join('driver', 'customers.html'))
  );
  // Trang PHIẾU THU VỎ dạng hoá đơn — tài xế chụp màn hình gửi khách
  app.get('/driver/phieu-thu-vo', (req, res) =>
    sendPageNoCache(res, path.join('driver', 'receipt.html'))
  );

  // Admin app pages — all at root for admin subdomain
  app.get('/login', (req, res) => {
    res.sendFile(path.join(VIEWS, 'login.html'));
  });

  // ── HTML page routes — no-cache to prevent stale views (PWA SW caches too aggressively) ──
  app.get('/dashboard', (req, res) => sendPageNoCache(res, 'dashboard.html'));
  app.get('/customers', (req, res) => sendPageNoCache(res, 'customers.html'));
  app.get('/customer/:id', (req, res) => sendPageNoCache(res, 'customer-detail.html'));
  app.get('/stock', (req, res) => sendPageNoCache(res, 'stock.html'));
  app.get('/promo-settings', (req, res) => sendPageNoCache(res, 'promo-settings.html'));
  // Đặt hàng trước — quản lý đơn chờ 07:00 ngày giao
  app.get('/preorders', (req, res) => sendPageNoCache(res, 'preorders.html'));
  app.get('/qr-settings', (req, res) => sendPageNoCache(res, 'qr-settings.html'));
  app.get('/report-notify', (req, res) => sendPageNoCache(res, 'report-notify.html'));
  // A4 — Quản lý phiên đăng nhập (xem / huỷ phiên từ xa)
  app.get('/sessions', (req, res) => sendPageNoCache(res, 'sessions.html'));
  // A3 — Nhật ký hệ thống (ai làm gì, lúc nào)
  app.get('/audit-log', (req, res) => sendPageNoCache(res, 'audit-log.html'));
  // Đối soát & sức khoẻ hệ thống (chỉ đọc): đơn treo, backup, bảo mật,
  // lương tài xế, cân đối tồn kho, dead-letter đồng bộ
  app.get('/system-health', (req, res) => sendPageNoCache(res, 'system-health.html'));
  // Web Push cho tài xế — cấu hình + theo dõi trạng thái thiết bị
  app.get('/push-notify', (req, res) => sendPageNoCache(res, 'push-notify.html'));
  app.get('/landing-leads', (req, res) => sendPageNoCache(res, 'landing-leads.html'));
  app.get('/ops-alerts', (req, res) => sendPageNoCache(res, 'ops-alerts.html'));
  // Sổ Công nợ Gia Huy — module quản lý công nợ khách hàng
  app.get('/debts', (req, res) => sendPageNoCache(res, 'debts.html'));
  app.get('/so-cong-no', (req, res) => res.redirect('/debts'));
  app.get('/purchases', (req, res) => sendPageNoCache(res, 'purchases.html'));
  app.get('/kegs', (req, res) => sendPageNoCache(res, 'kegs.html'));
  // A3 — Đối soát phiếu giao (khoá số liệu 1 lần, có audit log)
  app.get('/delivery-recon', (req, res) => sendPageNoCache(res, 'delivery-recon.html'));
  // /report is handled by routes/report.js (serves full HTML page)
  // Lưu ý: KHÔNG có route /backup — views/backup.html đã bị gỡ bỏ (dead code).
  // API backup vẫn hoạt động tại /api/backup/* (quản lý backup qua API).
  // analytics, delivery, products, devices, expenses: HTML do routes/*.js (không dùng views/*.html)

  // Redirect legacy /admin/* paths to clean paths
  app.use('/admin', (req, res) => res.redirect(req.path === '/admin' ? '/' : req.path));
};
