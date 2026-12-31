const { test } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';
const OUT = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'system-health');

const SAMPLES = {
  '/api/health-reports/operations-overview': {
    success: true,
    readOnly: true,
    date: '2026-12-24',
    services: {
      app: { status: 'ok', statusText: 'Đang chạy' },
      beerZaloHub: { status: 'ok', statusText: 'Kết nối được' },
    },
    sales: { salesToday: 24, deliveriesPending: 2, deliveriesUnreconciled: 1 },
    payments: { sepayManual: 1, cashCollected: 3450000 },
    notifications: { failed: 0, pending: 2 },
    sync: { pending: 0 },
    backup: { status: 'ok', statusText: 'Toàn vẹn', name: 'backup-mau.db' },
    attention: [
      { level: 'warn', title: 'Phiếu giao chưa đối soát', detail: '1 phiếu còn mở', tab: 'stock', label: 'Xem chi tiết' },
      { level: 'warn', title: 'Giao dịch Sepay chờ duyệt tay', detail: '1 giao dịch ngày 2026-12-24', tab: 'orphans', label: 'Xem đối soát' },
    ],
  },
  '/api/health-reports/orphans': {
    success: true,
    readOnly: true,
    disposition: 'Chỉ đọc',
    filters: { from: null, to: null, limit: 100, offset: 0 },
    missingSaleItems: {
      total: 60,
      byMonth: [{ month: '2026-11', cnt: 7 }, { month: '2026-10', cnt: 53 }],
      rows: [
        { id: 1042, date: '2026-11-18', total: 0, deliver_kegs: 0, customer_name: 'Khách mẫu A', note: 'Đơn mẫu' },
        { id: 1038, date: '2026-10-30', total: 0, deliver_kegs: 0, customer_name: 'Khách mẫu B', note: '' },
      ],
    },
    orphanDebtNotificationJobs: {
      total: 97,
      byStatus: [{ status: 'sent', cnt: 80 }, { status: 'queued', cnt: 17 }],
      rows: [
        { id: 501, transaction_id: 9001, customer_name: 'Khách mẫu A', status: 'sent', attempts: 1, created_at: '2026-10-12 09:00:00' },
        { id: 502, transaction_id: 9002, customer_name: 'Khách mẫu B', status: 'queued', attempts: 0, created_at: '2026-10-13 09:00:00' },
      ],
    },
  },
  '/api/health-reports/backup-integrity': {
    success: true,
    readOnly: true,
    hasBackup: true,
    totalBackups: 3,
    availableFiles: ['backup-demo.db'],
    latest: {
      name: 'backup-demo.db',
      sizeBytes: 9408512,
      sizeLabel: '8.97 MB',
      modifiedAt: '2026-12-24T02:16:50.000Z',
      tableCount: 96,
      sidecar: 'backup-demo.db.sha256',
      sidecarHashMatch: true,
      actualHash: 'a'.repeat(64),
      sqliteCheck: { ok: true, reason: 'ok' },
      status: 'ok',
      statusText: 'Toàn vẹn',
    },
  },
  '/api/health-reports/security-status': {
    success: true,
    readOnly: true,
    csp: { unsafeInline: true },
    openCount: 2,
    findings: [
      { id: 'BP-SEC-06', title: 'Nginx public proxy /api/*', severity: 'P2', status: 'OPEN', evidence: 'Chưa chặn /api/ trên domain public', nextStep: 'Duyệt cấu hình đề xuất trước khi áp' },
      { id: 'BP-SEC-08', title: 'CSP unsafe-inline', severity: 'P3', status: 'OPEN', evidence: 'Nhiều view dùng inline script/style', nextStep: 'Rà soát từng view' },
      { id: 'BP-SEC-09', title: '?token= trong query', severity: 'P3', status: 'CLOSED', evidence: 'HTTP không còn đọc req.query.token (2026-12-30)', nextStep: 'Không áp lại cho HTTP' },
    ],
  },
  '/api/health-reports/driver-payroll': {
    success: true,
    readOnly: true,
    period: { year: 2026, month: 12, monthStr: '2026-12', date: '2026-12-24' },
    totals: { grossTotal: 12000000, advanceTotal: 2000000, netEstimate: 10000000, cashCollected: 3500000, attendanceCount: 22 },
    rows: [
      { driverId: 1, username: 'tx1', fullName: 'Tài xế mẫu 1', attendanceCount: 22, standardWorkDays: 26, grossTotal: 6000000, advanceTotal: 1000000, netEstimate: 5000000, cashCollected: 2000000, kegsCollected: 30, salaryStatus: 'draft' },
      { driverId: 2, username: 'tx2', fullName: 'Tài xế mẫu 2', attendanceCount: 20, standardWorkDays: 26, grossTotal: 6000000, advanceTotal: 1000000, netEstimate: 5000000, cashCollected: 1500000, kegsCollected: 24, salaryStatus: 'paid' },
    ],
  },
  '/api/health-reports/stock-balance': {
    success: true,
    readOnly: true,
    period: { from: '2026-12-24', to: '2026-12-24' },
    summary: { opening: 100, imported: 50, exported: 30, adjusted: 0, closing: 120 },
    rows: [
      { productId: 1, name: 'Bia Vàng Keg 30L', type: 'keg', opening: 100, imported: 50, exported: 30, adjusted: 0, closing: 120, currentStock: 120 },
    ],
    daily: [],
    keg: { movements: [{ type: 'deliver', qty: 30, cnt: 4 }], currentStats: { inventory: 50, empty_collected: 20, customer_holding: 80 } },
    note: 'Tồn đầu được suy từ tồn hiện tại và nhật ký.',
  },
  '/api/sync/status': {
    pending: 2,
    syncedTotal: 140,
    lastSync: '2026-12-24T02:00:00.000Z',
  },
};

test('system-health: 390/1440 x light/dark, không tràn ngang, đủ 6 tab', async ({ browser }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, bypassCSP: true, serviceWorkers: 'block' });
  await context.route('**/api/**', (route) => {
    const u = new URL(route.request().url());
    const key = u.pathname;
    if (SAMPLES[key]) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SAMPLES[key]) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [], rows: [] }) });
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('#username').fill('admin');
  await page.locator('#password').fill('Visual-local-2026!');
  await Promise.all([page.waitForLoadState('domcontentloaded'), page.locator('button[type="submit"]').click()]);
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));

  const tabs = ['overview', 'orphans', 'deadletter', 'backup', 'security', 'payroll', 'stock'];
  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
      await page.goto(`${BASE}/system-health?ds2-theme=${theme}`, { waitUntil: 'domcontentloaded' });
      await page.evaluate((mode) => {
        localStorage.setItem('theme', mode);
        document.documentElement.setAttribute('data-theme', mode);
        document.documentElement.classList.remove('light', 'dark');
        document.documentElement.classList.add(mode);
      }, theme);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.sh-tabs', { timeout: 10000 });
      for (const tab of tabs) {
        await page.locator(`[data-sh-tab="${tab}"]`).click();
        await page.waitForTimeout(150);
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        if (metrics.scrollWidth > metrics.clientWidth + 1) {
          throw new Error(`overflow system-health/${tab}/${width}/${theme}: ${metrics.scrollWidth} > ${metrics.clientWidth}`);
        }
        if (tab === 'overview' || tab === 'orphans' || (width === 1440 && theme === 'light')) {
          const buffer = await page.screenshot({ fullPage: false, animations: 'disabled', caret: 'hide' });
          fs.writeFileSync(path.join(OUT, `${tab}-${width}-${theme}.png`), buffer);
        }
      }
    }
  }
  await page.close();
  await context.close();
});
