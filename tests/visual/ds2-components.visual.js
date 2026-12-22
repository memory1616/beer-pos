const { test, expect } = require('@playwright/test');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';

test('DS2 component mapping áp dụng trên DOM route thật', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true, bypassCSP: true });
  await context.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [], items: [], orders: [], customers: [], rows: [] }) }));
  const page = await context.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('#username').fill('admin');
  await page.locator('#password').fill('Visual-local-2026!');
  await Promise.all([page.waitForLoadState('domcontentloaded'), page.locator('button[type="submit"]').click()]);
  await expect(page).not.toHaveURL(/\/login/);

  for (const [route, selector, style] of [
    ['/dashboard', '.kpi-card.glass-kpi-card', 'backdropFilter'],
    ['/sale', '.app.glass-table', 'backgroundColor'],
    ['/sale', '.modal-sheet-v2.glass-form', 'backgroundColor'],
    ['/report', '.report-tabs.glass-tabs', 'backgroundColor'],
    ['/report', '.date-range-modal-sheet.glass-modal', 'boxShadow'],
    ['/delivery', '#list.glass-table', 'backgroundColor'],
    ['/auth/driver', '.ds-auth__card.glass-modal', 'borderColor'],
  ]) {
    await page.goto(`${BASE}${route}`, { waitUntil: 'domcontentloaded' });
    const locator = page.locator(selector).first();
    expect(await locator.count(), `${route} ${selector} missing`).toBeGreaterThan(0);
    const value = await locator.evaluate((el, prop) => getComputedStyle(el)[prop], style);
    expect(value, `${route} ${selector} ${style}`).not.toBe('none');
    if (style === 'backgroundColor') expect(value, `${route} ${selector} transparent`).not.toBe('rgba(0, 0, 0, 0)');
  }

  await page.goto(`${BASE}/design-system/index.html`, { waitUntil: 'domcontentloaded' });
  const backgrounds = await page.evaluate(() => {
    const bg = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor;
    return { g1: bg('.glass-surface'), g2: bg('.glass-surface--soft'), g3: bg('.glass-surface--solid'), table: bg('.glass-table'), form: bg('.glass-form'), drawer: bg('.glass-drawer') };
  });
  for (const [name, value] of Object.entries(backgrounds)) {
    expect(value, `layer ${name} transparent`).not.toBe('rgba(0, 0, 0, 0)');
  }
  await context.close();
});