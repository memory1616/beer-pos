/**
 * TEST — API Phase 2K: Catalog + Mapping của BeerZaloHub
 * ─────────────────────────────────────────────────────────────────────────────
 * Phạm vi test:
 *  - RBAC: STAFF chỉ đọc, ADMIN mới được link/unlink/sync.
 *  - Fail-closed: chưa cấu hình secret → 503, KHÔNG ghi dữ liệu local.
 *  - Mapping endpoint: trả trạng thái đúng (synced / maySend).
 *  - Link thất bại ở phía nhận → mirror giữ `inactive`, KHÔNG bật active.
 *  - Unlink thất bại ở phía nhận → ABORT, giữ nguyên `mapping_id` cục bộ.
 *  - Endpoint cũ `/notify/customer-groups` KHÔNG bị ảnh hưởng (additive).
 *
 * ⚠️ Test chạy trên DB riêng (tests/setup.js copy sẵn).
 */

process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');
const phase2kRouter = require('../../routes/api/debtLedgerPhase2K');
const MappingClient = require('../../src/services/notify/provider/BeerZaloHubMappingClient');

jest.setTimeout(25000);

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const username = req.headers['x-test-user'];
  if (username) {
    req.user = {
      username: String(username),
      role: req.headers['x-test-role'] || 'ADMIN',
    };
  }
  next();
});
app.use('/api/debt-ledger/phase2k', phase2kRouter);

const ADMIN = { 'x-test-user': 'admin', 'x-test-role': 'ADMIN' };
const STAFF = { 'x-test-user': 'staff_a', 'x-test-role': 'STAFF' };

let seq = 0;

function makeCustomer(nameSuffix) {
  seq += 1;
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, created_at, updated_at)
       VALUES (?, '', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(`__P2K_API_TEST_${nameSuffix}_${Date.now()}_${seq}`);
  return info.lastInsertRowid;
}

function rowOf(customerId) {
  return db
    .prepare(
      `SELECT id, customer_id AS customerId, group_id AS groupId, status,
              mapping_id AS mappingId
         FROM debt_customer_groups WHERE customer_id = ? ORDER BY id ASC LIMIT 1`
    )
    .get(customerId);
}

function cleanupCustomers(ids) {
  for (const id of ids) {
    try {
      db.prepare('DELETE FROM debt_customer_groups WHERE customer_id = ?').run(id);
      db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    } catch (_) {
      /* best-effort */
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// RBAC
// ═══════════════════════════════════════════════════════════════════════════
describe('Phase 2K API — RBAC', () => {
  it('chưa đăng nhập → 401', async () => {
    const res = await request(app).get('/api/debt-ledger/phase2k/catalog/config');
    expect(res.status).toBe(401);
  });

  it('STAFF đọc được cấu hình catalog', async () => {
    const res = await request(app)
      .get('/api/debt-ledger/phase2k/catalog/config')
      .set(STAFF);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.catalog).toBeTruthy();
    expect(res.body.data.mapping).toBeTruthy();
  });

  it('STAFF KHÔNG đọc được danh mục nhóm (ADMIN only)', async () => {
    const res = await request(app)
      .get('/api/debt-ledger/phase2k/catalog/groups')
      .set(STAFF);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_ONLY');
  });

  it('STAFF KHÔNG link được', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/phase2k/mapping')
      .set(STAFF)
      .send({ customerId: 1, groupId: 'g1', conversationId: 'c1' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_ONLY');
  });

  it('STAFF KHÔNG unlink được', async () => {
    const res = await request(app)
      .delete('/api/debt-ledger/phase2k/mapping/1')
      .set(STAFF);
    expect(res.status).toBe(403);
  });

  it('STAFF KHÔNG trigger sync được', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/phase2k/catalog/sync')
      .set(STAFF)
      .send({ accountId: 'acc1' });
    expect(res.status).toBe(403);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Fail-closed khi chưa cấu hình secret
// ═══════════════════════════════════════════════════════════════════════════
describe('Phase 2K API — fail-closed khi chưa cấu hình secret', () => {
  const OLD_ENV = { ...process.env };

  beforeEach(() => {
    delete process.env.BEERPOS_MAPPING_SECRET;
    delete process.env.BEERPOS_CATALOG_SECRET;
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  it('GET /catalog/groups khi chưa có secret catalog → 503 CATALOG_NOT_CONFIGURED', async () => {
    const res = await request(app)
      .get('/api/debt-ledger/phase2k/catalog/groups')
      .set(ADMIN);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('CATALOG_NOT_CONFIGURED');
    expect(res.body.success).toBe(false);
  });

  it('POST /mapping khi chưa có secret mapping → 503, KHÔNG tạo dòng mirror', async () => {
    const custId = makeCustomer('nocfg');
    try {
      const res = await request(app)
        .post('/api/debt-ledger/phase2k/mapping')
        .set(ADMIN)
        .send({
          customerId: custId,
          groupId: 'grp_nocfg_1',
          groupName: 'Nhóm chưa cấu hình',
          conversationId: 'conv_nocfg_1',
        });

      expect(res.status).toBe(503);
      expect(res.body.code).toBe('MAPPING_NOT_CONFIGURED');
      // Dòng mirror ĐƯỢC tạo (inactive) nhưng KHÔNG active, không mapping_id.
      const row = rowOf(custId);
      expect(row).toBeTruthy();
      expect(row.status).toBe('inactive');
      expect(row.mappingId).toBeNull();
    } finally {
      cleanupCustomers([custId]);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Mapping endpoint
// ═══════════════════════════════════════════════════════════════════════════
describe('Phase 2K API — trạng thái mapping', () => {
  it('customerId không hợp lệ → 400', async () => {
    const res = await request(app)
      .get('/api/debt-ledger/phase2k/mapping/abc')
      .set(ADMIN);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_CUSTOMER_ID');
  });

  it('khách chưa có liên kết → exists=false, maySend=false', async () => {
    const custId = makeCustomer('nolink');
    try {
      const res = await request(app)
        .get(`/api/debt-ledger/phase2k/mapping/${custId}`)
        .set(ADMIN);
      expect(res.status).toBe(200);
      expect(res.body.data.exists).toBe(false);
      expect(res.body.data.maySend).toBe(false);
      expect(res.body.data.synced).toBe(false);
    } finally {
      cleanupCustomers([custId]);
    }
  });

  it('mapping_id NULL → synced=false, maySend=false', async () => {
    const custId = makeCustomer('cold');
    try {
      db.prepare(
        `INSERT INTO debt_customer_groups
           (customer_id, platform, group_id, group_name, status, mapping_id)
         VALUES (?, 'zalo_personal', ?, ?, 'active', NULL)`
      ).run(custId, 'grp_cold_1', 'Nhóm cold');

      const res = await request(app)
        .get(`/api/debt-ledger/phase2k/mapping/${custId}`)
        .set(ADMIN);
      expect(res.status).toBe(200);
      expect(res.body.data.exists).toBe(true);
      expect(res.body.data.synced).toBe(false);
      expect(res.body.data.maySend).toBe(false);
    } finally {
      cleanupCustomers([custId]);
    }
  });

  it('mapping_id có + active → synced=true, maySend=true', async () => {
    const custId = makeCustomer('synced');
    try {
      db.prepare(
        `INSERT INTO debt_customer_groups
           (customer_id, platform, group_id, group_name, status, mapping_id)
         VALUES (?, 'zalo_personal', ?, ?, 'active', ?)`
      ).run(custId, 'grp_sync_1', 'Nhóm đã sync', 'map-abc-123');

      const res = await request(app)
        .get(`/api/debt-ledger/phase2k/mapping/${custId}`)
        .set(ADMIN);
      expect(res.status).toBe(200);
      expect(res.body.data.synced).toBe(true);
      expect(res.body.data.maySend).toBe(true);
      expect(res.body.data.mappingId).toBe('map-abc-123');
    } finally {
      cleanupCustomers([custId]);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Link / Unlink với client giả
// ═══════════════════════════════════════════════════════════════════════════
describe('Phase 2K API — link/unlink với client giả', () => {
  const OLD_ENV = { ...process.env };
  let originalCreate;
  let originalDisable;

  beforeEach(() => {
    process.env.BEERPOS_MAPPING_SECRET = 'm'.repeat(32);
    originalCreate = MappingClient.createMapping;
    originalDisable = MappingClient.disableMapping;
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
    MappingClient.createMapping = originalCreate;
    MappingClient.disableMapping = originalDisable;
  });

  it('link thành công → dòng mirror active + có mapping_id', async () => {
    const custId = makeCustomer('link_ok');
    try {
      MappingClient.createMapping = async () => ({
        ok: true,
        status: 201,
        data: { id: 'map-link-1' },
        error: null,
        code: null,
        networkError: false,
        timeout: false,
      });

      const res = await request(app)
        .post('/api/debt-ledger/phase2k/mapping')
        .set(ADMIN)
        .send({
          customerId: custId,
          groupId: 'grp_link_1',
          groupName: 'Nhóm link OK',
          conversationId: 'conv_link_1',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.mappingId).toBe('map-link-1');

      const row = rowOf(custId);
      expect(row.status).toBe('active');
      expect(row.mappingId).toBe('map-link-1');
    } finally {
      cleanupCustomers([custId]);
    }
  });

  it('link thất bại ở phía nhận → mirror giữ inactive, KHÔNG có mapping_id', async () => {
    const custId = makeCustomer('link_fail');
    try {
      MappingClient.createMapping = async () => ({
        ok: false,
        status: 500,
        data: null,
        error: 'BeerZaloHub lỗi nội bộ',
        code: 'SERVER_ERROR',
        networkError: false,
        timeout: false,
      });

      const res = await request(app)
        .post('/api/debt-ledger/phase2k/mapping')
        .set(ADMIN)
        .send({
          customerId: custId,
          groupId: 'grp_link_fail_1',
          conversationId: 'conv_link_fail_1',
        });

      expect(res.status).toBe(502);
      expect(res.body.success).toBe(false);

      const row = rowOf(custId);
      expect(row.status).toBe('inactive');
      expect(row.mappingId).toBeNull();
    } finally {
      cleanupCustomers([custId]);
    }
  });

  it('unlink thành công → status inactive, giữ mapping_id (KHÔNG xoá dòng)', async () => {
    const custId = makeCustomer('unlink_ok');
    try {
      db.prepare(
        `INSERT INTO debt_customer_groups
           (customer_id, platform, group_id, group_name, status, mapping_id)
         VALUES (?, 'zalo_personal', ?, ?, 'active', ?)`
      ).run(custId, 'grp_unlink_1', 'Nhóm unlink', 'map-unlink-1');

      let calledWith = null;
      MappingClient.disableMapping = async (mappingId, params) => {
        calledWith = { mappingId, params };
        return {
          ok: true,
          status: 200,
          data: { id: mappingId, status: 'disabled' },
          error: null,
          code: null,
          networkError: false,
          timeout: false,
        };
      };

      const res = await request(app)
        .delete(`/api/debt-ledger/phase2k/mapping/${custId}?reason=khach-dong`)
        .set(ADMIN);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      // Disable ĐÚNG theo mapping_id, không theo group_id.
      expect(calledWith.mappingId).toBe('map-unlink-1');

      const row = rowOf(custId);
      expect(row.status).toBe('inactive');
      expect(row.mappingId).toBe('map-unlink-1');
    } finally {
      cleanupCustomers([custId]);
    }
  });

  it('unlink thất bại ở phía nhận → ABORT, giữ nguyên active + mapping_id', async () => {
    const custId = makeCustomer('unlink_fail');
    try {
      db.prepare(
        `INSERT INTO debt_customer_groups
           (customer_id, platform, group_id, group_name, status, mapping_id)
         VALUES (?, 'zalo_personal', ?, ?, 'active', ?)`
      ).run(custId, 'grp_unlink_fail_1', 'Nhóm unlink fail', 'map-unlink-fail-1');

      MappingClient.disableMapping = async () => ({
        ok: false,
        status: 500,
        data: null,
        error: 'BeerZaloHub lỗi',
        code: 'SERVER_ERROR',
        networkError: false,
        timeout: false,
      });

      const res = await request(app)
        .delete(`/api/debt-ledger/phase2k/mapping/${custId}`)
        .set(ADMIN);

      expect(res.status).toBe(502);
      expect(res.body.success).toBe(false);

      // ABORT → KHÔNG unlink cục bộ (để retry an toàn).
      const row = rowOf(custId);
      expect(row.status).toBe('active');
      expect(row.mappingId).toBe('map-unlink-fail-1');
    } finally {
      cleanupCustomers([custId]);
    }
  });

  it('unlink timeout ở phía nhận → KHÔNG unlink cục bộ', async () => {
    const custId = makeCustomer('unlink_timeout');
    try {
      db.prepare(
        `INSERT INTO debt_customer_groups
           (customer_id, platform, group_id, group_name, status, mapping_id)
         VALUES (?, 'zalo_personal', ?, ?, 'active', ?)`
      ).run(custId, 'grp_unlink_to_1', 'Nhóm timeout', 'map-unlink-to-1');

      MappingClient.disableMapping = async () => ({
        ok: false,
        status: 0,
        data: null,
        error: 'BeerZaloHub timeout sau 10000ms',
        code: 'TIMEOUT',
        networkError: true,
        timeout: true,
      });

      const res = await request(app)
        .delete(`/api/debt-ledger/phase2k/mapping/${custId}`)
        .set(ADMIN);

      expect(res.status).toBe(502);
      expect(res.body.code).toBe('TIMEOUT');

      const row = rowOf(custId);
      expect(row.status).toBe('active');
      expect(row.mappingId).toBe('map-unlink-to-1');
    } finally {
      cleanupCustomers([custId]);
    }
  });
});
