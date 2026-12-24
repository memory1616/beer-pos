/**
 * Kiểm tra thị giác danh sách Phiếu thu vỏ trên Cổng Tài xế (390/1440 × sáng/tối)
 * với dữ liệu mẫu, không dùng số điện thoại / tên khách thật.
 * Trạng thái khoá ngày (đã qua ngày lập) chỉ còn nút Xem, có badge "Đã khoá".
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';
const OUT = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'driver-keg-receipt-lock');
const WORKTREE = path.join(__dirname, '..', '..');

const TODAY = new Date().toISOString().slice(0, 10);
const SAMPLE = {
  success: true,
  receipts: [
    {
      id: 1, receipt_no: 'PT-20261224-0001', customer_id: 1, customer_name: 'Khách mẫu A',
      driver_username: 'driver-demo', kegs: 3, balance_before: 12, balance_after: 9,
      note: '', created_at: `${TODAY} 09:15:00`, editable: true, lock_code: null, lock_reason: '',
    },
    {
      id: 2, receipt_no: 'PT-20261120-0001', customer_id: 2, customer_name: 'Khách mẫu B',
      driver_username: 'driver-demo', kegs: 5, balance_before: 10, balance_after: 5,
      note: '', created_at: '2026-11-20 14:30:00',
      editable: false, lock_code: 'EDIT_LOCKED_PAST_DAY',
      lock_reason: 'Phiếu thu vỏ PT-20261120-0001 ngày 2026-11-20 đã qua 34 ngày — không được sửa hoặc xoá.',
    },
  ],
};

const DRIVER_HTML = fs.readFileSync(path.join(WORKTREE, 'views', 'driver', 'index.html'), 'utf8')
  .replace(/\{\{[^}]+\}\}/g, '');

test('driver phiếu thu vỏ: khoá ngày ở 390/1440 × light/dark, không tràn ngang', async ({ browser }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, bypassCSP: true, serviceWorkers: 'block' });
  await context.addInitScript(() => {
    localStorage.setItem('driver_session_token', 'visual-demo-token');
  });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === '/driver' || p === '/') {
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: DRIVER_HTML });
    }
    if (p === '/api/driver/me') {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ username: 'driver-demo', fullName: 'Tài xế mẫu', role: 'DRIVER' }),
      });
    }
    if (p === '/api/driver/keg-receipts') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SAMPLE) });
    }
    if (p.startsWith('/api/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
    }
    for (const prefix of ['/css/', '/js/', '/icons/', '/fonts/']) {
      if (p.startsWith(prefix)) {
        const file = path.join(WORKTREE, 'public', p.replace(/^\//, ''));
        if (fs.existsSync(file)) {
          const type = prefix === '/css/' ? 'text/css'
            : prefix === '/js/' ? 'application/javascript'
            : prefix === '/fonts/' ? 'font/woff2' : 'image/svg+xml';
          return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
        }
      }
    }
    return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });

  const page = await context.newPage();
  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
      await page.goto(`${BASE}/driver`, { waitUntil: 'domcontentloaded' });
      await page.evaluate((mode) => {
        localStorage.setItem('theme', mode);
        document.documentElement.setAttribute('data-theme', mode);
        document.documentElement.classList.remove('light', 'dark');
        document.documentElement.classList.add(mode);
      }, theme);
      await page.waitForSelector('#home-keg-list .ds-row', { timeout: 10000 });
      const info = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('#home-keg-list .ds-row'));
        return {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          lockedCount: rows.filter((r) => r.textContent.includes('Đã khoá')).length,
          editBtns: document.querySelectorAll('#home-keg-list [data-act="edit"]').length,
          deleteBtns: document.querySelectorAll('#home-keg-list [data-act="delete"]').length,
          viewBtns: document.querySelectorAll('#home-keg-list [data-act="view"]').length,
        };
      });
      expect(info.scrollWidth).toBeLessThanOrEqual(info.clientWidth + 1);
      expect(info.lockedCount).toBe(1);
      expect(info.viewBtns).toBe(2);
      expect(info.editBtns).toBe(1);
      expect(info.deleteBtns).toBe(1);
      await page.screenshot({
        path: path.join(OUT, `keg-receipt-lock-${width}-${theme}.png`),
        fullPage: false,
        animations: 'disabled',
      });
    }
  }
  await page.close();
  await context.close();
});
