const { test, expect } = require('@playwright/test');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';

test('glass design system renders on desktop and mobile', async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`${BASE}/design-system/index.html?glass-check=${viewport.width}`);
    await page.waitForFunction(() => {
      const font = getComputedStyle(document.body).fontFamily;
      const radius = document.querySelector('.glass-surface')
        ? getComputedStyle(document.querySelector('.glass-surface')).borderRadius
        : '';
      return font.includes('Be Vietnam Pro') && radius !== '0px';
    }, null, { timeout: 10000 });
    const info = await page.evaluate(() => {
      const glass = document.querySelector('.glass-surface');
      const style = glass ? getComputedStyle(glass) : null;
      return {
        font: getComputedStyle(document.body).fontFamily,
        bg: getComputedStyle(document.body).backgroundColor,
        radius: style ? style.borderRadius : '',
        blur: style ? style.backdropFilter : '',
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      };
    });
    expect(info.font).toContain('Be Vietnam Pro');
    expect(info.radius).not.toBe('0px');
    expect(info.overflowX).toBe(false);
    expect(info.bg).not.toBe('rgba(0, 0, 0, 0)');
  }
});
