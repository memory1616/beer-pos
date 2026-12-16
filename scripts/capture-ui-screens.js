/**
 * Chụp vài màn local bằng Chrome có sẵn.
 * Mật khẩu lấy từ biến môi trường, không ghi vào repo.
 * Dùng database tạm — không chụp production.
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const BASE = process.env.SHOT_BASE || 'http://localhost:3035';
const OUT = path.join(__dirname, '..', 'audit', 'ui-ux', 'screenshots');

function folder(width) {
  if (width >= 1200) return 'desktop';
  if (width >= 700) return 'tablet';
  return 'mobile';
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
    args: ['--hide-scrollbars', '--disable-gpu'],
  });
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (url.startsWith('https://localhost:3035') || url.startsWith('https://127.0.0.1:3035')) {
      req.continue({ url: url.replace('https://', 'http://') });
      return;
    }
    req.continue();
  });
  const problems = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push('console ' + msg.text());
  });
  page.on('pageerror', (err) => problems.push('page ' + err.message));
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (url.includes('socket.io') || url.includes('favicon')) return;
    problems.push('net ' + url + ' ' + (req.failure() && req.failure().errorText));
  });

  async function shot(name, url, width, height, theme) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1200));
    if (theme) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value);
        document.documentElement.classList.remove('light', 'dark');
        document.documentElement.classList.add(value);
      }, theme);
      await new Promise((r) => setTimeout(r, 250));
    }
    const metrics = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
      bg: getComputedStyle(document.body).backgroundColor,
    }));
    const file = path.join(OUT, folder(width), name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await page.screenshot({ path: file });
    console.log(name, JSON.stringify(metrics), page.url());
  }

  await shot('gallery-1440x900-dark.png', BASE + '/design-system/index.html', 1440, 900, 'dark');
  await shot('gallery-390x844-dark.png', BASE + '/design-system/index.html', 390, 844, 'dark');
  await shot('gallery-768x1024-light.png', BASE + '/design-system/index.html', 768, 1024, 'light');

  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
  await page.type('#username', process.env.ADMIN_USER || 'admin');
  await page.type('#password', process.env.ADMIN_PASSWORD || '');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => null),
    page.click('#submitBtn'),
  ]);
  await new Promise((r) => setTimeout(r, 1500));
  console.log('after-login', page.url());

  await shot('dashboard-1440x900.png', BASE + '/dashboard', 1440, 900);
  await shot('dashboard-390x844.png', BASE + '/dashboard', 390, 844);
  await shot('sale-1440x900.png', BASE + '/sale', 1440, 900);
  await shot('sale-390x844.png', BASE + '/sale', 390, 844);
  await shot('kegs-1440x900.png', BASE + '/kegs', 1440, 900);
  await shot('stock-1024x768.png', BASE + '/stock', 1024, 768);

  const unique = [...new Set(problems)].slice(0, 30);
  console.log('problems', unique.length);
  unique.forEach((line) => console.log(line));
  await browser.close();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
