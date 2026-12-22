const { test, expect } = require('@playwright/test');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';

test('DS2 responsive 1920 delivery dark ảnh không blank', async ({ page }) => {
  await page.route('**/api/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [], items: [], orders: [], customers: [] }) })
  );
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto(`${BASE}/delivery?ds2-fix=1920`, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.classList.remove('light');
    document.documentElement.classList.add('dark');
  });
  await page.waitForFunction(() => document.body && document.body.innerText.trim().length > 0);
  const info = await page.evaluate(() => ({
    text: document.body.innerText.length,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(info.text).toBeGreaterThan(0);
  expect(info.scrollWidth).toBeLessThanOrEqual(info.clientWidth + 1);
});
