/**
 * TEST — CustomerGroupCatalogService (BeerPOS <-> BeerZaloHub mapping safety)
 * -----------------------------------------------------------------------------
 * Quyet dinh da duyet:
 *   - C2.8 LINK:   BeerPOS mirror truoc, BeerZaloHub mapping sau.
 *                   Mapping o BeerPOS CHUA duoc phep gui den khi BeerZaloHub
 *                   tao mapping thanh cong VA BeerPOS luu duoc mapping_id.
 *   - C2.8 UNLINK: BeerZaloHub disable DUNG mapping_id truoc, local
 *                   soft-unlink sau. Neu BeerZaloHub loi/timeout -> GIU NGUYEN
 *                   mapping BeerPOS, KHONG tu unlink, KHONG mat dau vet.
 *   - C2.9:        1 nhom phuc vu nhieu khach -> tuyet doi KHONG tu sua hoac
 *                   disable mapping thuoc khach hang khac.
 *   - Timeout/retry: phai tranh tao mapping trung hoac disable nham.
 *
 * * Test chay tren DB rieng (tests/setup.js copy san) — KHONG cham DB van hanh.
 */

const db = require('../../database');
const CustomerGroupCatalogService = require('../../src/services/notify/CustomerGroupCatalogService');

jest.setTimeout(30000);

let seq = 0;

function makeCustomer(nameSuffix) {
  seq += 1;
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, created_at, updated_at)
       VALUES (?, '', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(`__CATALOG_TEST_${nameSuffix}_${Date.now()}_${seq}`);
  return info.lastInsertRowid;
}

function rowOf(customerId) {
  return db
    .prepare(
      `SELECT id, customer_id AS customerId, platform, group_id AS groupId,
        group_name AS groupName, status, mapping_id AS mappingId
       FROM debt_customer_groups WHERE customer_id = ? ORDER BY id ASC LIMIT 1`
    )
    .get(customerId);
}

function rowsOf(customerId) {
  return db
    .prepare(
      `SELECT id, customer_id AS customerId, group_id AS groupId, status,
        mapping_id AS mappingId
       FROM debt_customer_groups WHERE customer_id = ? ORDER BY id ASC`
    )
    .all(customerId);
}

function auditRows() {
  return db
    .prepare(
      `SELECT action, actor_id AS actorId, after_data AS afterData FROM debt_audit_logs
       ORDER BY id ASC`
    )
    .all();
}

/**
 * Mot client gia.
 *
 * @param {object} opts
 * @param {object} [opts.create] ket qua cua createMapping
 * @param {object} [opts.disable] ket qua cua disableMapping
 */
function fakeClient({ create = null, disable = null } = {}) {
  const calls = { create: [], disable: [] };

  const client = {
    calls,
    async createMapping(params) {
      calls.create.push(params);
      if (create) return typeof create === 'function' ? create(params) : create;
      return { ok: true, status: 201, data: { id: 'map-created', status: 'active' }, error: null, code: null };
    },
    async disableMapping(mappingId, params) {
      calls.disable.push({ mappingId, params });
      if (disable) return typeof disable === 'function' ? disable(mappingId, params) : disable;
      return { ok: true, status: 200, data: { id: mappingId, status: 'disabled' }, error: null, code: null };
    }
  };

  return client;
}

/**
 * Mot client that bai "chua cau hinh" (fail-closed).
 */
function unconfiguredClient() {
  return {
    calls: { create: [], disable: [] },
    async createMapping() {
      return {
        ok: false,
        status: 0,
        data: null,
        error: 'Chua cau hinh secret mapping BeerZaloHub',
        code: 'MAPPING_NOT_CONFIGURED',
        networkError: false,
        timeout: false
      };
    },
    async disableMapping() {
      return {
        ok: false,
        status: 0,
        data: null,
        error: 'Chua cau hinh secret mapping BeerZaloHub',
        code: 'MAPPING_NOT_CONFIGURED',
        networkError: false,
        timeout: false
      };
    }
  };
}

describe('CustomerGroupCatalogService — LINK (C2.8)', () => {
  test('mirror BeerPOS duoc tao TRUOC, mapping_id NULL, status inactive', async () => {
    const customerId = makeCustomer('LINK');
    const client = fakeClient();

    const order = [];
    const svc = new CustomerGroupCatalogService({ client, now: () => '2026-01-01 00:00:00' });

    // The mock client needs a hook to observe the mirror state at create time.
    const originalCreate = client.createMapping.bind(client);
    client.createMapping = async (params) => {
      const row = rowOf(customerId);
      expect(row).toBeTruthy();
      expect(row.status).toBe('inactive');
      expect(row.mappingId).toBeNull();
      order.push('bzh');
      return originalCreate(params);
    };

    const res = await svc.link({
      customerId,
      groupId: '7001000000001',
      groupName: 'Nhom A',
      conversationId: 'conv-1'
    });

    expect(res.success).toBe(true);
    expect(order).toEqual(['bzh']);
  });

  test('mapping_id duoc luu lai sau khi BeerZaloHub tao mapping thanh cong', async () => {
    const customerId = makeCustomer('LINK2');
    const client = fakeClient({ create: { ok: true, status: 201, data: { id: 'map-xyz' } } });

    const svc = new CustomerGroupCatalogService({ client });
    const res = await svc.link({
      customerId,
      groupId: '7001000000002',
      groupName: 'Nhom B',
      conversationId: 'conv-2'
    });

    expect(res.success).toBe(true);
    const row = rowOf(customerId);
    expect(row.mappingId).toBe('map-xyz');
    expect(row.status).toBe('active');
  });

  test('BeerZaloHub that bai -> mirror van la, NHUNG khong active, mapping_id NULL', async () => {
    const customerId = makeCustomer('LINK3');
    const client = fakeClient({
      create: {
        ok: false,
        status: 409,
        data: null,
        error: 'da co lien ket',
        code: 'MAPPING_ALREADY_EXISTS'
      }
    });

    const svc = new CustomerGroupCatalogService({ client });
    const res = await svc.link({
      customerId,
      groupId: '7001000000003',
      groupName: 'Nhom C',
      conversationId: 'conv-3'
    });

    expect(res.success).toBe(false);
    expect(res.code).toBe('MAPPING_ALREADY_EXISTS');

    const row = rowOf(customerId);
    expect(row).toBeTruthy();
    expect(row.status).toBe('inactive');
    expect(row.mappingId).toBeNull();
  });

  test('link lai cung cap (conversation, customer) -> idempotent, KHONG tao mapping trung', async () => {
    const customerId = makeCustomer('LINK4');
    const client = fakeClient({ create: { ok: true, status: 201, data: { id: 'map-idem' } } });

    const svc = new CustomerGroupCatalogService({ client });
    const first = await svc.link({
      customerId,
      groupId: '7001000000004',
      groupName: 'Nhom D',
      conversationId: 'conv-4'
    });
    expect(first.success).toBe(true);

    const second = await svc.link({
      customerId,
      groupId: '7001000000004',
      groupName: 'Nhom D',
      conversationId: 'conv-4'
    });

    expect(second.success).toBe(true);
    expect(second.alreadyLinked).toBe(true);
    expect(client.calls.create.length).toBe(1);
  });

  test('link lai voi conversation KHAC -> bi tu choi, KHONG tao mapping trung', async () => {
    const customerId = makeCustomer('LINK5');
    const client = fakeClient({ create: { ok: true, status: 201, data: { id: 'map-5' } } });

    const svc = new CustomerGroupCatalogService({ client });
    await svc.link({
      customerId,
      groupId: '7001000000005',
      groupName: 'Nhom E',
      conversationId: 'conv-5a'
    });

    const second = await svc.link({
      customerId,
      groupId: '7001000000006',
      groupName: 'Nhom F',
      conversationId: 'conv-5b'
    });

    expect(second.success).toBe(false);
    expect(second.code).toBe('CUSTOMER_ALREADY_HAS_GROUP');
    expect(client.calls.create.length).toBe(1);
  });

  test('group_id da thuoc khach khac -> bi tu choi', async () => {
    const custA = makeCustomer('LINK6A');
    const custB = makeCustomer('LINK6B');
    const client = fakeClient({ create: { ok: true, status: 201, data: { id: 'map-6' } } });

    const svc = new CustomerGroupCatalogService({ client });
    await svc.link({
      customerId: custA,
      groupId: '7001000000006',
      groupName: 'Nhom G',
      conversationId: 'conv-6'
    });

    const res = await svc.link({
      customerId: custB,
      groupId: '7001000000006',
      groupName: 'Nhom G',
      conversationId: 'conv-6'
    });

    expect(res.success).toBe(false);
    expect(res.code).toBe('GROUP_ID_TAKEN');
    expect(client.calls.create.length).toBe(1);
  });

  test('secret chua cau hinh -> fail-closed, KHONG tao mirror active', async () => {
    const customerId = makeCustomer('LINK7');
    const client = unconfiguredClient();

    const svc = new CustomerGroupCatalogService({ client });
    const res = await svc.link({
      customerId,
      groupId: '7001000000007',
      groupName: 'Nhom H',
      conversationId: 'conv-7'
    });

    expect(res.success).toBe(false);
    expect(res.code).toBe('MAPPING_NOT_CONFIGURED');
    expect(client.calls.create.length).toBe(0);

    const row = rowOf(customerId);
    expect(row).toBeTruthy();
    expect(row.status).toBe('inactive');
  });
});

describe('CustomerGroupCatalogService — UNLINK (C2.8)', () => {
  async function linkOk(customerId, groupId, conversationId, mappingId) {
    const client = fakeClient({ create: { ok: true, status: 201, data: { id: mappingId } } });
    const svc = new CustomerGroupCatalogService({ client });
    const res = await svc.link({ customerId, groupId, groupName: 'G', conversationId });
    expect(res.success).toBe(true);
    return { client, svc };
  }

  test('BeerZaloHub disable DUOC goi TRUOC, roi local unlink', async () => {
    const customerId = makeCustomer('UNLINK1');
    const { client, svc } = await linkOk(customerId, '7001000000010', 'conv-10', 'map-10');

    const order = [];
    const originalDisable = client.disableMapping.bind(client);
    client.disableMapping = async (mappingId, params) => {
      order.push('bzh');
      // Tai thoi diem nay, local van phai ACTIVE.
      expect(rowOf(customerId).status).toBe('active');
      return originalDisable(mappingId, params);
    };

    const res = await svc.unlink({ customerId, reason: 'nguong lien ket' });

    expect(res.success).toBe(true);
    expect(order).toEqual(['bzh']);
    expect(rowOf(customerId).status).toBe('inactive');
  });

  test('disable theo mapping_id, KHONG theo group_id', async () => {
    const customerId = makeCustomer('UNLINK2');
    const { client, svc } = await linkOk(customerId, '7001000000011', 'conv-11', 'map-11');

    await svc.unlink({ customerId });

    expect(client.calls.disable.length).toBe(1);
    expect(client.calls.disable[0].mappingId).toBe('map-11');
    expect(JSON.stringify(client.calls.disable[0])).not.toContain('7001000000011');
  });

  test('BeerZaloHub LOI -> local KHONG unlink, mapping giu nguyen', async () => {
    const customerId = makeCustomer('UNLINK3');
    const { client, svc } = await linkOk(customerId, '7001000000012', 'conv-12', 'map-12');

    client.disableMapping = async () => ({
      ok: false,
      status: 500,
      data: null,
      error: 'loi server',
      code: 'SERVER_ERROR',
      networkError: false,
      timeout: false
    });

    const res = await svc.unlink({ customerId });

    expect(res.success).toBe(false);
    const row = rowOf(customerId);
    expect(row.status).toBe('active');
    expect(row.mappingId).toBe('map-12');
  });

  test('BeerZaloHub TIMEOUT -> local KHONG unlink', async () => {
    const customerId = makeCustomer('UNLINK4');
    const { client, svc } = await linkOk(customerId, '7001000000013', 'conv-13', 'map-13');

    client.disableMapping = async () => ({
      ok: false,
      status: 0,
      data: null,
      error: 'timeout',
      code: 'TIMEOUT',
      networkError: true,
      timeout: true
    });

    const res = await svc.unlink({ customerId });

    expect(res.success).toBe(false);
    expect(res.code).toBe('TIMEOUT');
    expect(rowOf(customerId).status).toBe('active');
  });

  test('BeerZaloHub tra 404 (mapping da bi disable roi) -> van unlink local', async () => {
    const customerId = makeCustomer('UNLINK5');
    const { client, svc } = await linkOk(customerId, '7001000000014', 'conv-14', 'map-14');

    client.disableMapping = async () => ({
      ok: false,
      status: 404,
      data: null,
      error: 'khong tim thay',
      code: 'MAPPING_NOT_FOUND',
      networkError: false,
      timeout: false
    });

    const res = await svc.unlink({ customerId });

    expect(res.success).toBe(true);
    expect(rowOf(customerId).status).toBe('inactive');
  });

  test('mapping_id NULL (dong cold) -> chi unlink local, KHONG goi BeerZaloHub', async () => {
    const customerId = makeCustomer('UNLINK6');
    const client = fakeClient();

    // Tao dong mirror thu cong, khong dong bo voi BeerZaloHub.
    db.prepare(
      `INSERT INTO debt_customer_groups (customer_id, platform, group_id, group_name, status, mapping_id)
       VALUES (?, 'zalo_personal', '7001000000015', 'Cold', 'active', NULL)`
    ).run(customerId);

    const svc = new CustomerGroupCatalogService({ client });
    const res = await svc.unlink({ customerId });

    expect(res.success).toBe(true);
    expect(res.localOnly).toBe(true);
    expect(client.calls.disable.length).toBe(0);
    expect(rowOf(customerId).status).toBe('inactive');
  });

  test('disable mapping_id cua KHACH KHAC -> bi tu choi, khong disable nham', async () => {
    const custA = makeCustomer('UNLINK7A');
    const custB = makeCustomer('UNLINK7B');
    const client = fakeClient();

    // mapping_id "map-shared" gan vao ca hai dong (mo phong du lieu hong).
    db.prepare(
      `INSERT INTO debt_customer_groups (customer_id, platform, group_id, group_name, status, mapping_id)
       VALUES (?, 'zalo_personal', '7001000000016', 'A', 'active', 'map-shared')`
    ).run(custA);
    db.prepare(
      `INSERT INTO debt_customer_groups (customer_id, platform, group_id, group_name, status, mapping_id)
       VALUES (?, 'zalo_personal', '7001000000017', 'B', 'active', 'map-shared')`
    ).run(custB);

    const svc = new CustomerGroupCatalogService({ client });
    const res = await svc.unlink({ customerId: custA });

    expect(res.success).toBe(false);
    expect(res.code).toBe('MAPPING_ID_SHARED');
    expect(client.calls.disable.length).toBe(0);
    expect(rowsOf(custA)[0].status).toBe('active');
    expect(rowsOf(custB)[0].status).toBe('active');
  });
});

describe('CustomerGroupCatalogService — giu dau vet', () => {
  test('mo ca link thanh cong va unlink deu ghi audit log', async () => {
    const customerId = makeCustomer('AUDIT');
    const client = fakeClient({ create: { ok: true, status: 201, data: { id: 'map-audit' } } });
    const svc = new CustomerGroupCatalogService({ client, actorId: 'tester' });

    await svc.link({
      customerId,
      groupId: '7001000000020',
      groupName: 'Audit',
      conversationId: 'conv-20'
    });
    await svc.unlink({ customerId, reason: 'het' });

    const actions = auditRows().map((r) => r.action);
    expect(actions).toContain('GROUP_LINK');
    expect(actions).toContain('GROUP_UNLINK');
  });

  test('unlink that bai van ghi audit log (khong mat dau vet)', async () => {
    const customerId = makeCustomer('AUDIT2');
    const client = fakeClient({ create: { ok: true, status: 201, data: { id: 'map-audit2' } } });
    const svc = new CustomerGroupCatalogService({ client });

    await svc.link({
      customerId,
      groupId: '7001000000021',
      groupName: 'Audit2',
      conversationId: 'conv-21'
    });

    client.disableMapping = async () => ({
      ok: false,
      status: 500,
      data: null,
      error: 'loi',
      code: 'SERVER_ERROR',
      networkError: false,
      timeout: false
    });

    await svc.unlink({ customerId });

    const failures = auditRows().filter((r) => r.action === 'GROUP_UNLINK_FAILED');
    expect(failures.length).toBeGreaterThan(0);
  });
});

describe('CustomerGroupCatalogService — chan gui khi mapping chua dong bo', () => {
  test('dong khong co mapping_id -> KHONG duoc coi la san sang gui', async () => {
    const customerId = makeCustomer('SEND1');
    const client = fakeClient();
    const svc = new CustomerGroupCatalogService({ client });

    // Mirror tao nhung BeerZaloHub that bai.
    client.createMapping = async () => ({
      ok: false,
      status: 500,
      data: null,
      error: 'loi',
      code: 'SERVER_ERROR',
      networkError: false,
      timeout: false
    });
    await svc.link({
      customerId,
      groupId: '7001000000030',
      groupName: 'X',
      conversationId: 'conv-30'
    });

    const state = svc.getLinkState(customerId);
    expect(state.synced).toBe(false);
    expect(state.maySend).toBe(false);
  });

  test('mapping_id co + status active -> san sang gui', async () => {
    const customerId = makeCustomer('SEND2');
    const client = fakeClient({ create: { ok: true, status: 201, data: { id: 'map-send2' } } });
    const svc = new CustomerGroupCatalogService({ client });

    await svc.link({
      customerId,
      groupId: '7001000000031',
      groupName: 'Y',
      conversationId: 'conv-31'
    });

    const state = svc.getLinkState(customerId);
    expect(state.synced).toBe(true);
    expect(state.maySend).toBe(true);
  });
});

describe('CustomerGroupCatalogService — mirror mat mapping_id nhung hub van gui', () => {
  function insertActiveMirror(customerId, groupId) {
    db.prepare(
      `INSERT INTO debt_customer_groups
         (customer_id, platform, group_id, group_name, status, mapping_id)
       VALUES (?, 'zalo_personal', ?, 'Nhóm cũ', 'active', NULL)`
    ).run(customerId, groupId);
  }

  test('nhóm khớp → gắn lại mapping_id và maySend thành true', async () => {
    const customerId = makeCustomer('REPAIR1');
    insertActiveMirror(customerId, '5266799748602391176');
    const client = fakeClient();
    client.getCurrentMapping = async () => ({
      ok: true,
      data: {
        mappingId: 'map-repair-1',
        status: 'active',
        nativeGroupId: '5266799748602391176',
        hasCurrentMapping: true,
        sendable: true
      }
    });
    const svc = new CustomerGroupCatalogService({ client });

    const state = await svc.reconcileLink(customerId);
    expect(state.repaired).toBe(true);
    expect(state.synced).toBe(true);
    expect(state.maySend).toBe(true);
    expect(rowOf(customerId).mappingId).toBe('map-repair-1');
  });

  test('nhóm lệch → không gắn id, nhưng báo hub vẫn gửi', async () => {
    const customerId = makeCustomer('REPAIR2');
    insertActiveMirror(customerId, '111');
    const client = fakeClient();
    client.getCurrentMapping = async () => ({
      ok: true,
      data: {
        mappingId: 'map-other',
        status: 'active',
        nativeGroupId: '999',
        hasCurrentMapping: true,
        sendable: true
      }
    });
    const svc = new CustomerGroupCatalogService({ client });

    const state = await svc.reconcileLink(customerId);
    expect(state.repaired).toBe(false);
    expect(state.drift).toBe(true);
    expect(state.hubSendable).toBe(true);
    expect(state.synced).toBe(false);
    expect(rowOf(customerId).mappingId).toBeNull();
  });

  test('gỡ liên kết khi thiếu mapping_id vẫn disable đúng mapping trên hub', async () => {
    const customerId = makeCustomer('REPAIR3');
    insertActiveMirror(customerId, '5987945822057660038');
    const client = fakeClient({
      disable: { ok: true, status: 200, data: { id: 'map-repair-3', status: 'disabled' } }
    });
    client.getCurrentMapping = async () => ({
      ok: true,
      data: {
        mappingId: 'map-repair-3',
        status: 'active',
        nativeGroupId: '5987945822057660038',
        hasCurrentMapping: true,
        sendable: true
      }
    });
    const svc = new CustomerGroupCatalogService({ client });

    const res = await svc.unlink({ customerId, reason: 'thu-ngon-dung' });
    expect(res.success).toBe(true);
    expect(res.localOnly).toBeUndefined();
    expect(client.calls.disable[0].mappingId).toBe('map-repair-3');
    expect(rowOf(customerId).status).toBe('inactive');
  });

  test('dòng cũ đã gỡ không che liên kết đang active', async () => {
    const customerId = makeCustomer('REPAIR4');
    db.exec('DROP INDEX IF EXISTS idx_debt_groups_platform_customer');
    db.prepare(
      `INSERT INTO debt_customer_groups
         (customer_id, platform, group_id, group_name, status, mapping_id)
       VALUES (?, 'zalo_personal', 'old-group-repair4', 'Nhóm cũ', 'inactive', NULL)`
    ).run(customerId);
    db.prepare(
      `INSERT INTO debt_customer_groups
         (customer_id, platform, group_id, group_name, status, mapping_id)
       VALUES (?, 'zalo_personal', 'active-group-repair4', 'A Công - Gò Chai', 'active', 'map-repair-4')`
    ).run(customerId);
    let asked = false;
    const client = fakeClient();
    client.getCurrentMapping = async () => {
      asked = true;
      return { ok: true, data: {} };
    };
    const svc = new CustomerGroupCatalogService({ client });

    const state = await svc.reconcileLink(customerId);
    expect(asked).toBe(false);
    expect(state.synced).toBe(true);
    expect(state.maySend).toBe(true);
    expect(state.drift).toBe(false);
    expect(state.groupId).toBe('active-group-repair4');
  });

  test('hub chưa có mapping nhưng catalog có đúng nhóm → tạo mapping và ghi id', async () => {
    const customerId = makeCustomer('REPAIR5');
    insertActiveMirror(customerId, 'group-repair5');
    const client = fakeClient();
    client.getCurrentMapping = async () => ({
      ok: true,
      data: { hasCurrentMapping: false, mappingId: null, nativeGroupId: null, sendable: false }
    });
    const catalog = {
      async findGroupByNativeId(nativeGroupId) {
        return {
          ok: true,
          group: { catalogId: 'conv-repair5', nativeGroupId, isActive: true }
        };
      }
    };
    const svc = new CustomerGroupCatalogService({ client, catalog });

    const state = await svc.reconcileLink(customerId);
    expect(state.repaired).toBe(true);
    expect(state.synced).toBe(true);
    expect(state.maySend).toBe(true);
    expect(state.mappingId).toBe('map-created');
    expect(client.calls.create[0].conversationId).toBe('conv-repair5');
    expect(client.calls.create[0].customerId).toBe(String(customerId));
    expect(rowOf(customerId).status).toBe('active');
    expect(rowOf(customerId).mappingId).toBe('map-created');
  });

  test('catalog không có nhóm hoặc nhóm đã tắt → không tạo mapping', async () => {
    const customerId = makeCustomer('REPAIR6');
    insertActiveMirror(customerId, 'group-repair6');
    const client = fakeClient();
    client.getCurrentMapping = async () => ({
      ok: true,
      data: { hasCurrentMapping: false, mappingId: null, sendable: false }
    });
    const catalog = {
      async findGroupByNativeId() {
        return { ok: true, group: { catalogId: 'conv-off', nativeGroupId: 'group-repair6', isActive: false } };
      }
    };
    const svc = new CustomerGroupCatalogService({ client, catalog });

    const state = await svc.reconcileLink(customerId);
    expect(state.repaired).toBe(false);
    expect(state.synced).toBe(false);
    expect(client.calls.create).toHaveLength(0);
    expect(rowOf(customerId).status).toBe('active');
    expect(rowOf(customerId).mappingId).toBeNull();
  });
});
