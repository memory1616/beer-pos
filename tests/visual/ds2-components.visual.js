const { test, expect } = require('@playwright/test');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';

test('DS2 G1/G2/G3 computed style và khớp DOM route thật', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true, bypassCSP: true });
  await context.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [], items: [], orders: [], customers: [], rows: [] }) }));
  const page = await context.newPage();

  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('#username').fill('admin');
  await page.locator('#password').fill('Visual-local-2026!');
  await Promise.all([page.waitForLoadState('domcontentloaded'), page.locator('button[type="submit"]').click()]);
  await expect(page).not.toHaveURL(/\/login/);

  const routes = [
    ['/dashboard', '.kpi-card', '.glass-surface--soft'],
    ['/sale', '.app', '.glass-surface--solid'],
    ['/debts', '.dbt-section', '.glass-page'],
    ['/report', '.report-tabs', '.glass-page'],
    ['/delivery', '.delivery-page', '.glass-page'],
  ];
  for (const [route, baseSelector, glassSelector] of routes) {
    await page.goto(`${BASE}${route}`, { waitUntil: 'domcontentloaded' });
    expect(await page.locator(baseSelector).count(), `${route} ${baseSelector} missing`).toBeGreaterThan(0);
    expect(await page.locator(glassSelector).count(), `${route} ${glassSelector} missing`).toBeGreaterThan(0);
  }

  await page.goto(`${BASE}/design-system/index.html`, { waitUntil: 'domcontentloaded' });
  const layers = await page.evaluate(() => {
    const bg = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor;
    return {
      g1: bg('.glass-surface'), g2: bg('.glass-surface--soft'), g3: bg('.glass-surface--solid'),
      table: bg('.glass-table'), form: bg('.glass-form'), drawer: bg('.glass-drawer'),
    };
  });
  for (const [name, value] of Object.entries(layers)) {
    expect(value, `layer ${name} must not be transparent`).not.toBe('rgba(0, 0, 0, 0)');
  }
  await context.close();
});