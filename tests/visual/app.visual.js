const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const env = require('../../scripts/visual/env');
const axePath = require.resolve('axe-core');

const OUT = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'design-system-1.1');

function rewriteLocalHttps(url) {
  return url.replace(/^https:\/\/(localhost|127\.0\.0\.1)/, 'http://$1');
}

async function arm(context, bag) {
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (/^https:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(url)) {
      const httpUrl = rewriteLocalHttps(url);
      try {
        const res = await fetch(httpUrl, {
          method: route.request().method(),
          headers: route.request().headers(),
          body: ['GET', 'HEAD'].includes(route.request().method()) ? undefined : route.request().postDataBuffer(),
        });
        const headers = {};
        res.headers.forEach((value, key) => {
          if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(key)) headers[key] = value;
        });
        await route.fulfill({
          status: res.status,
          headers,
          body: Buffer.from(await res.arrayBuffer()),
        });
      } catch (err) {
        bag.failed.push({ url, status: 0, error: String(err && err.message || err) });
        await route.abort();
      }
      return;
    }
    await route.continue();
  });
  context.on('response', (res) => {
    const url = res.url();
    const status = res.status();
    if (status >= 400) bag.failed.push({ url, status });
    if (/\.(css|woff2?)(\?|$)/.test(url) || /\/css\//.test(url) || /\/fonts\//.test(url)) {
      bag.assets.push({ url, status });
    }
  });
}

async function login(context) {
  const res = await context.request.post('/auth', {
    data: { username: env.ADMIN_USER, password: env.ADMIN_PASSWORD },
  });
  expect(res.ok(), 'đăng nhập seed cục bộ').toBeTruthy();
  const body = await res.json();
  expect(body.token).toBeTruthy();
  await context.addInitScript((token) => {
    localStorage.setItem('beer_session_token', token);
    localStorage.setItem('auth_uid', '1');
  }, body.token);
}

async function probe(page) {
  return page.evaluate(() => {
    const brand = getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim();
    const font = getComputedStyle(document.body).fontFamily;
    const icon = document.querySelector('svg.ico');
    const iconBox = icon ? icon.getBoundingClientRect() : null;
    const productGrid = document.getElementById('productList');
    const gridCols = productGrid ? getComputedStyle(productGrid).gridTemplateColumns : '';
    const nav = document.querySelector('.bottomnav');
    const main = document.querySelector('.page-content');
    const navBox = nav ? nav.getBoundingClientRect() : null;
    const mainBox = main ? main.getBoundingClientRect() : null;
    let navHit = null;
    if (navBox) {
      const el = document.elementFromPoint(navBox.left + navBox.width / 2, navBox.top + 10);
      navHit = !!(el && (el.closest('.bottomnav') || el.classList.contains('bottomnav')));
    }
    return {
      brand,
      font,
      icon: iconBox ? { w: Math.round(iconBox.width), h: Math.round(iconBox.height) } : null,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      gridCols,
      mainWidth: mainBox ? Math.round(mainBox.width) : null,
      mainBottom: mainBox ? Math.round(mainBox.bottom) : null,
      navTop: navBox ? Math.round(navBox.top) : null,
      navHit,
    };
  });
}

test('các màn chính — CSS, font, icon, responsive', async ({ browser }) => {
  test.setTimeout(90000);
  fs.mkdirSync(OUT, { recursive: true });
  const bag = { failed: [], assets: [], shots: [] };
  const context = await browser.newContext({
    bypassCSP: true,
    serviceWorkers: 'block',
  });
  context.on('page', (page) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error') bag.failed.push({ console: msg.text() });
    });
  });
  await arm(context, bag);
  await login(context);
  const page = await context.newPage();

  const views = [
    { name: 'dashboard-390', path: '/dashboard', width: 390, height: 844 },
    { name: 'dashboard-1440', path: '/dashboard', width: 1440, height: 900 },
    { name: 'sale-1440', path: '/sale', width: 1440, height: 900 },
    { name: 'sale-390', path: '/sale', width: 390, height: 844 },
    { name: 'stock-390', path: '/stock', width: 390, height: 844 },
    { name: 'stock-1440', path: '/stock', width: 1440, height: 900 },
    { name: 'kegs-390', path: '/kegs', width: 390, height: 844 },
    { name: 'kegs-1440', path: '/kegs', width: 1440, height: 900 },
    { name: 'debts-390', path: '/debts', width: 390, height: 844 },
    { name: 'debts-1440', path: '/debts', width: 1440, height: 900 },
    { name: 'report-390', path: '/report', width: 390, height: 844 },
    { name: 'report-1440', path: '/report', width: 1440, height: 900 },
    { name: 'customers-390', path: '/customers', width: 390, height: 844 },
    { name: 'customers-1440', path: '/customers', width: 1440, height: 900 },
    { name: 'purchases-390', path: '/purchases', width: 390, height: 844 },
    { name: 'purchases-1440', path: '/purchases', width: 1440, height: 900 },
    { name: 'walkin-kegs-390', path: '/walkin-kegs', width: 390, height: 844 },
    { name: 'expenses-390', path: '/expenses', width: 390, height: 844 },
    { name: 'expenses-1440', path: '/expenses', width: 1440, height: 900 },
    { name: 'promo-390', path: '/promo-settings', width: 390, height: 844 },
    { name: 'promo-1440', path: '/promo-settings', width: 1440, height: 900 },
    { name: 'customer-390', path: '/customer/1', width: 390, height: 844 },
    { name: 'customer-1440', path: '/customer/1', width: 1440, height: 900 },
  ];

  for (const view of views) {
    await page.setViewportSize({ width: view.width, height: view.height });
    const before = bag.failed.length;
    try {
      await page.goto(view.path, { waitUntil: 'domcontentloaded', timeout: 12000 });
      await page.waitForFunction(() => !document.getElementById('app-splash'), { timeout: 2500 }).catch(() => {});
    } catch (err) {
      bag.shots.push({
        ...view,
        cssOk: false,
        fontOk: false,
        iconOk: false,
        navOk: false,
        overflowX: false,
        error: String(err && err.message || err),
        newErrors: bag.failed.slice(before),
      });
      continue;
    }
    await page.waitForTimeout(350);
    const info = await probe(page);
    const file = path.join(OUT, view.name + '.png');
    await page.screenshot({ path: file, fullPage: false });
    const cssOk = info.brand.length > 0;
    const fontOk = /Be Vietnam Pro/i.test(info.font);
    const iconOk = !info.icon || (info.icon.w <= 48 && info.icon.h <= 48 && info.icon.w > 0);
    const navOk = info.navTop == null || (info.mainBottom != null && info.mainBottom <= info.navTop + 1 && info.navHit !== false);
    bag.shots.push({
      ...view,
      file,
      cssOk,
      fontOk,
      iconOk,
      navOk,
      overflowX: info.overflowX,
      brand: info.brand,
      font: info.font,
      icon: info.icon,
      gridCols: info.gridCols,
      mainWidth: info.mainWidth,
      mainBottom: info.mainBottom,
      navTop: info.navTop,
      navHit: info.navHit,
      newErrors: bag.failed.slice(before),
    });
  }

  fs.writeFileSync(path.join(OUT, 'capture-results.json'), JSON.stringify({
    shots: bag.shots,
    failed: bag.failed.filter((row) => row.status || row.console),
    assets: bag.assets,
  }, null, 2));

  for (const shot of bag.shots) {
    expect(shot.cssOk, shot.name + ' thiếu token CSS').toBe(true);
    expect(shot.fontOk, shot.name + ' thiếu Be Vietnam Pro').toBe(true);
    expect(shot.iconOk, shot.name + ' icon phình').toBe(true);
    expect(shot.overflowX, shot.name + ' tràn ngang').toBe(false);
    expect(shot.navOk, shot.name + ' nội dung đè bottom nav').toBe(true);
    if (shot.name.endsWith('-1440')) {
      expect(shot.mainWidth == null || shot.mainWidth >= 1000, shot.name + ' cột desktop ' + shot.mainWidth).toBe(true);
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/sale', { waitUntil: 'domcontentloaded', timeout: 12000 });
  await page.evaluate(() => {
    const modal = document.getElementById('invoiceModal');
    if (modal) modal.classList.remove('hidden');
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(OUT, 'invoice-390.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: path.join(OUT, 'invoice-1440.png') });

  const driverViews = [
    { name: 'driver-sale-390', path: '/driver/ban-hang', width: 390, height: 844 },
    { name: 'driver-delivery-390', path: '/driver/giao-hang', width: 390, height: 844 },
    { name: 'driver-customers-390', path: '/driver/khach-hang', width: 390, height: 844 },
  ];
  for (const view of driverViews) {
    await page.setViewportSize({ width: view.width, height: view.height });
    try {
      await page.goto(view.path, { waitUntil: 'domcontentloaded', timeout: 12000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, view.name + '.png') });
    } catch (err) {
      bag.shots.push({ ...view, error: String(err && err.message || err) });
    }
  }

  await context.close();
});

test('axe WCAG A/AA trên các màn chính', async ({ browser }) => {
  test.setTimeout(90000);
  const context = await browser.newContext({ bypassCSP: true, serviceWorkers: 'block' });
  const bag = { failed: [], assets: [] };
  await arm(context, bag);
  await login(context);
  const page = await context.newPage();
  const axePages = ['/dashboard', '/sale', '/stock', '/debts', '/report'];
  const axe = [];
  for (const routePath of axePages) {
    await page.goto(routePath, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    await page.addScriptTag({ path: axePath });
    const violations = await page.evaluate(async () => {
      if (!window.axe) return [{ id: 'axe-missing', impact: 'critical', nodes: 0, help: 'axe không nạp' }];
      const result = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
      });
      return result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
        help: v.help,
        sample: v.nodes.slice(0, 6).map((n) => ({
          target: (n.target || []).join(' '),
          html: String(n.html || '').slice(0, 160),
          message: n.any && n.any[0] ? n.any[0].message : '',
        })),
      }));
    });
    axe.push({ path: routePath, violations });
  }
  fs.writeFileSync(path.join(OUT, 'axe-results.json'), JSON.stringify(axe, null, 2));
  const critical = axe.flatMap((row) => row.violations.filter((v) => v.impact === 'critical').map((v) => row.path + ' ' + v.id));
  expect(critical, 'lỗi axe mức critical').toEqual([]);
  await context.close();
});
