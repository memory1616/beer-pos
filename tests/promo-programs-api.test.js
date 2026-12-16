const http = require('http');
const express = require('express');

const app = express();
app.use(express.json());
app.use('/api/promotions', require('../routes/api/promotions'));
const server = http.createServer(app);

function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port: server.address().port,
      path,
      method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : {} }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

beforeAll((done) => { server.listen(0, done); });
afterAll((done) => { server.close(done); });

test('sửa mốc tháng, thêm chương trình, từ chối lặp hai mốc, và quote 20 thùng', async () => {
  const listed = await call('GET', '/api/promotions/programs');
  expect(listed.status).toBe(200);
  const monthly = listed.body.data.find((p) => p.code === 'monthly_volume');
  const updated = await call('PUT', '/api/promotions/programs/' + monthly.id, {
    ...monthly,
    colorThresholds: [
      { threshold: 300, reward: 20, sort_order: 1 },
      { threshold: 500, reward: 25, sort_order: 2 },
    ],
    tiers: [],
  });
  expect(updated.status).toBe(200);
  const again = await call('GET', '/api/promotions/programs');
  expect(again.body.data.find((p) => p.code === 'monthly_volume').colorThresholds[1].reward).toBe(25);

  const created = await call('POST', '/api/promotions/programs', {
    code: 'quote_g8',
    name: 'Quote G8',
    kind: 'repeat',
    pay_timing: 'immediate',
    delivery: 'extra',
    enabled: 1,
    customer_flag: null,
    sort_order: 9,
    tiers: [{
      rank: 1,
      buys: [{ measure: 'product', product_id: 8, quantity: 20 }],
      gifts: [{ product_id: 8, beer_color: null, quantity: 1 }],
    }],
  });
  expect(created.status).toBe(201);

  const bad = await call('POST', '/api/promotions/programs', {
    code: 'bad_repeat',
    name: 'Sai',
    kind: 'repeat',
    pay_timing: 'immediate',
    delivery: 'extra',
    enabled: 1,
    sort_order: 10,
    tiers: [{ rank: 1, buys: [], gifts: [] }, { rank: 2, buys: [], gifts: [] }],
  });
  expect(bad.status).toBe(400);

  const quote = await call('POST', '/api/promotions/quote', {
    items: [{ productId: 8, quantity: 20, price: 10000, type: 'box', productName: 'Bia Lon G8' }],
  });
  expect(quote.status).toBe(200);
  expect(quote.body.immediateGifts[0].quantity).toBe(1);
  const line = quote.body.items.find((item) => item.productId === 8 && !item.isRewardRow);
  expect(line.paidQuantity).toBe(20);
  expect(line.deliveredQuantity).toBe(21);

  const settings = await call('PUT', '/api/promotions/settings', { newShopGoldBuy: 8 });
  expect(settings.status).toBe(200);
  const afterSettings = await call('GET', '/api/promotions/programs');
  const shop = afterSettings.body.data.find((p) => p.code === 'new_shop');
  expect(shop.tiers[0].buys[0].quantity).toBe(8);
  expect(afterSettings.body.data.find((p) => p.code === 'monthly_volume').colorThresholds[1].reward).toBe(25);

  const dated = await call('PUT', '/api/promotions/programs/' + created.body.data.id, {
    ...created.body.data,
    starts_on: '2026-12-01',
    ends_on: '2026-12-31',
  });
  expect(dated.status).toBe(200);
  const inside = await call('POST', '/api/promotions/quote', {
    orderDate: '2026-12-16',
    items: [{ productId: 8, quantity: 20, price: 10000, type: 'box', productName: 'Bia Lon G8' }],
  });
  expect(inside.body.immediateGifts[0].quantity).toBe(1);
  const outside = await call('POST', '/api/promotions/quote', {
    orderDate: '2027-02-01',
    items: [{ productId: 8, quantity: 20, price: 10000, type: 'box', productName: 'Bia Lon G8' }],
  });
  expect(outside.body.immediateGifts).toEqual([]);

  const zero = await call('PUT', '/api/promotions/programs/' + monthly.id, {
    ...monthly,
    colorThresholds: [{ threshold: 0, reward: 20, sort_order: 1 }, { threshold: 500, reward: 40, sort_order: 2 }],
    tiers: [],
  });
  expect(zero.status).toBe(400);

  await call('DELETE', '/api/promotions/programs/' + created.body.data.id);
  const left = await call('GET', '/api/promotions/programs');
  expect(left.body.data.find((p) => p.code === 'quote_g8')).toBeUndefined();
});
