/**
 * B6.1-D — Dead-letter visibility, manual retry, dedup contract.
 *
 * M1: SYNC_STRICT_SALE_ITEMS=1 → sale thiếu items bị từ chối.
 * M2: cùng sync_id cho entity khác → conflicts (không ack nhầm).
 * M6: dead-letter hiển thị + thử lại thủ công (mô phỏng Service Worker).
 *
 * Mô phỏng SW bằng VM + IndexedDB giả (không cần dependency mới).
 */
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(30000);

// ─── Server app (sync routes) ────────────────────────────────────────────────
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { role: 'ADMIN', username: 'sync-test' }; next(); });
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

let seq = 0;
function createCustomer() {
  seq += 1;
  const info = db.prepare(
    `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
  ).run('KH B6.1-D', `0904${String(seq).padStart(6, '0')}`, 'Test');
  return Number(info.lastInsertRowid);
}
function createProduct() {
  seq += 1;
  const slug = `b61d_p_${Date.now()}_${seq}`;
  const info = db.prepare(
    `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
     VALUES (?, ?, 'keg', 100, 20000, 10000, datetime('now'))`
  ).run(`Bia D ${seq}`, slug);
  return { id: Number(info.lastInsertRowid), slug };
}
function uniqueSyncId() { return `b61d-${Date.now()}-${Math.floor(Math.random() * 1e9)}`; }
function push(changes) { return request(app).post('/api/sync/push').send({ changes }); }

// ─── Fake IndexedDB store dùng cho VM ────────────────────────────────────────
function makeFakeStore(data) {
  return {
    getAll() {
      const req = {};
      setTimeout(() => { req.result = data.map(d => ({ ...d })); req.onsuccess && req.onsuccess(); }, 0);
      return req;
    },
    openCursor() {
      let i = 0;
      const req = {};
      const step = () => {
        if (i >= data.length) { req.result = null; req.onsuccess && req.onsuccess(); return; }
        const item = data[i];
        req.result = {
          value: item,
          update(newVal) { Object.assign(item, newVal); },
          continue() { i += 1; setTimeout(step, 0); }
        };
        req.onsuccess && req.onsuccess();
      };
      setTimeout(step, 0);
      return req;
    }
  };
}

const SW_SRC = fs.readFileSync(path.join(__dirname, '../../public/sw.v2.js'), 'utf8');
function swCodeRegion() {
  const summaryStart = SW_SRC.indexOf('async function getSyncQueueSummary');
  const summaryEnd = SW_SRC.indexOf('// ─── Batch sync', summaryStart);
  const retryStart = SW_SRC.indexOf('// B6.1-D: thử lại các item đã vào dead-letter');
  const retryEnd = SW_SRC.indexOf('self.retryDeadLetter = retryDeadLetter;') + 'self.retryDeadLetter = retryDeadLetter;'.length;
  return SW_SRC.slice(summaryStart, summaryEnd) + '\n' + SW_SRC.slice(retryStart, retryEnd);
}

/**
 * "Khởi động" Service Worker với cùng dữ liệu IndexedDB (mô phỏng restart).
 * processSyncQueue được stub để kiểm soát retry.
 */
function bootSW(data, { processImpl } = {}) {
  const store = makeFakeStore(data);
  const ctx = {
    console, Math, Date, Promise, setTimeout,
    STORE_SYNC: 'sync_queue',
    _processing: 0,
    self: {},
    openDB: async () => ({ transaction: () => ({ objectStore: () => store }) }),
    processSyncQueue: processImpl || (async () => {})
  };
  vm.createContext(ctx);
  vm.runInContext(swCodeRegion(), ctx);
  return ctx;
}

describe('B6.1-D M1 — SYNC_STRICT_SALE_ITEMS', () => {
  const ORIG = process.env.SYNC_STRICT_SALE_ITEMS;
  afterEach(() => {
    if (ORIG === undefined) delete process.env.SYNC_STRICT_SALE_ITEMS;
    else process.env.SYNC_STRICT_SALE_ITEMS = ORIG;
  });

  test('strict=1: sale thiếu items bị từ chối, không tạo sale', async () => {
    process.env.SYNC_STRICT_SALE_ITEMS = '1';
    const c = createCustomer();
    const saleId = 8_200_001;
    const res = await push([{
      sync_id: uniqueSyncId(), entity: 'sale', entity_id: saleId, action: 'create',
      data: { id: saleId, customer_id: c, date: '2026-12-12', total: 1000, profit: 0 },
      client_updated_at: new Date().toISOString(),
    }]);
    expect(res.body.applied).toHaveLength(0);
    expect(res.body.failed).toHaveLength(1);
    expect(res.body.failed[0].reason).toBe('missing_sale_items');
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeUndefined();
  });

  test('strict=0 (mặc định): sale thiếu items vẫn được xử lý (client cũ)', async () => {
    delete process.env.SYNC_STRICT_SALE_ITEMS;
    const c = createCustomer();
    const saleId = 8_200_002;
    const res = await push([{
      sync_id: uniqueSyncId(), entity: 'sale', entity_id: saleId, action: 'create',
      data: { id: saleId, customer_id: c, date: '2026-12-12', total: 1000, profit: 0 },
      client_updated_at: new Date().toISOString(),
    }]);
    expect(res.body.applied).toHaveLength(1);
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeDefined();
  });
});

describe('B6.1-D M2 — idempotency contract theo sync_id', () => {
  test('cùng sync_id + cùng entity/action/entity_id → duplicate', async () => {
    const c = createCustomer();
    const syncId = uniqueSyncId();
    const change = {
      sync_id: syncId, entity: 'customer', entity_id: c, action: 'update',
      data: { id: c, name: 'KH D' }, client_updated_at: new Date().toISOString(),
    };
    const r1 = await push([change]);
    const r2 = await push([change]);
    expect(r1.body.applied).toHaveLength(1);
    expect(r2.body.duplicates).toHaveLength(1);
    expect(r2.body.conflicts).toHaveLength(0);
  });

  test('cùng sync_id + entity KHÁC → conflict, không ack nhầm', async () => {
    const c = createCustomer();
    const p = createProduct();
    const syncId = uniqueSyncId();
    await push([{
      sync_id: syncId, entity: 'customer', entity_id: c, action: 'update',
      data: { id: c, name: 'KH M2' }, client_updated_at: new Date().toISOString(),
    }]);
    const r2 = await push([{
      sync_id: syncId, entity: 'product', entity_id: p.id, action: 'update',
      data: { id: p.id, name: 'P M2' }, client_updated_at: new Date().toISOString(),
    }]);
    expect(r2.body.applied).toHaveLength(0);
    expect(r2.body.conflicts).toHaveLength(1);
    expect(r2.body.conflicts[0].reason).toBe('sync_id_reused_for_other_operation');
  });

  test('thiếu sync_id → vẫn xử lý, không dedup (tương thích client cũ)', async () => {
    const c = createCustomer();
    const res = await push([{
      entity: 'customer', entity_id: c, action: 'update',
      data: { id: c, name: 'KH no sync id' }, client_updated_at: new Date().toISOString(),
    }]);
    expect(res.body.applied).toHaveLength(1);
  });
});

describe('B6.1-D M6 — dead-letter visibility + manual retry', () => {
  function seedItems() {
    return [
      { id: 1, synced: 0, entity: 'sale', action: 'create', data: { id: 100 }, retry_count: 0 },
      { id: 2, synced: 1, entity: 'customer', action: 'update', data: { id: 5 }, retry_count: 0 },
      { id: 3, synced: 2, entity: 'sale', action: 'create', data: { id: 999346 }, retry_count: 6, last_error: 'item_0_unknown_product:7', dead_letter_at: '2026-12-12T01:00:00.000Z' },
      { id: 4, synced: 2, entity: 'payment', action: 'create', data: { id: 88 }, retry_count: 6, dead_letter_at: '2026-12-12T02:00:00.000Z' },
    ];
  }

  test('summary đếm riêng pending / dead / synced và liệt kê dead item', async () => {
    const sw = bootSW(seedItems());
    const s = await sw.getSyncQueueSummary();
    expect(s.pending).toBe(1);
    expect(s.synced).toBe(1);
    expect(s.dead).toBe(2);
    expect(s.deadItems.map(d => d.saleId)).toEqual([999346, 88]);
    expect(s.deadItems[0].lastError).toBe('item_0_unknown_product:7');
  });

  test('dead-letter sống qua restart Service Worker và browser restart', async () => {
    const data = seedItems();           // dữ liệu IndexedDB "trên đĩa"
    const first = bootSW(data);
    expect((await first.getSyncQueueSummary()).dead).toBe(2);
    // restart: context mới, cùng dữ liệu
    const second = bootSW(data);
    expect((await second.getSyncQueueSummary()).dead).toBe(2);
  });

  test('thử lại thủ công: đưa dead → pending, giữ payload, reset retry', async () => {
    const data = seedItems();
    let processed = false;
    const sw = bootSW(data, { processImpl: async () => { processed = true; } });
    const res = await sw.retryDeadLetter();
    expect(res.ok).toBe(true);
    expect(res.moved).toBe(2);
    expect(processed).toBe(true);
    const after = await sw.getSyncQueueSummary();
    expect(after.dead).toBe(0);
    expect(after.pending).toBe(3);       // 1 cũ + 2 vừa đưa lại
    // payload giữ nguyên
    const saleItem = data.find(d => d.id === 3);
    expect(saleItem.data.id).toBe(999346);
    expect(saleItem.synced).toBe(0);
    expect(saleItem.retry_count).toBe(0);
    expect(saleItem.dead_letter_at).toBeUndefined();
  });

  test('thử lại thất bại (processSyncQueue lỗi) → ok=false, không mất payload', async () => {
    const data = seedItems();
    const sw = bootSW(data, { processImpl: async () => { throw new Error('network_down'); } });
    const res = await sw.retryDeadLetter();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('network_down');
    // item vẫn còn trong queue (đã chuyển pending, không bị xoá)
    expect(data.filter(d => d.synced === 0).length).toBe(3);
    expect(data.some(d => d.data.id === 999346)).toBe(true);
  });

  test('bấm thử lại nhiều lần → không chạy song song', async () => {
    const data = seedItems();
    let resolveProcess;
    const sw = bootSW(data, {
      processImpl: () => new Promise((r) => { resolveProcess = r; })
    });
    const p1 = sw.retryDeadLetter();          // giữ _retrying = true
    // Chờ tới khi processSyncQueue thật sự được gọi (resolveProcess được gán).
    for (let i = 0; i < 100 && !resolveProcess; i++) {
      await new Promise(r => setTimeout(r, 5));
    }
    const p2 = sw.retryDeadLetter();          // phải bị chặn
    const r2 = await p2;
    expect(r2.ok).toBe(false);
    expect(r2.error).toBe('retry_in_progress');
    resolveProcess();
    const r1 = await p1;
    expect(r1.ok).toBe(true);
  });

  test('không có dead-letter → moved=0, không gọi processSyncQueue', async () => {
    let processed = false;
    const sw = bootSW([
      { id: 1, synced: 0, entity: 'sale', action: 'create', data: { id: 1 }, retry_count: 0 }
    ], { processImpl: async () => { processed = true; } });
    const res = await sw.retryDeadLetter();
    expect(res.moved).toBe(0);
    expect(processed).toBe(false);
  });
});
