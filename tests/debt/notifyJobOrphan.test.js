/**
 * REGRESSION TEST — Starvation hang thong bao cong no (migration 072)
 * ---------------------------------------------------------------------------
 * BUG:
 *   DELETE /api/customers/:id xoa cung khach hang nhung KHONG don job thong bao.
 *   Job cua khach da xoa van nam o trang thai 'queued' ma mai mai.
 *   leaseJobs sap xep theo created_at ASC + LIMIT => job mo coi CU chiem het
 *   LIMIT moi vong => worker KHONG BAO GIO lease duoc job hop le.
 *
 * FIX:
 *   - leaseJobs loai job mo coi ngay o buoc quet (fail-safe).
 *   - purgeOrphanJobs() chuyen job mo coi sang 'cancelled' (terminal).
 *   - DELETE /api/customers/:id don job trong cung transaction.
 *   - migration 072 don job mo coi ton tai trong DB hien tai.
 */
process.env.NODE_ENV = 'test';

const db = require('../../database');
const NotificationJobService = require('../../src/services/notify/NotificationJobService');

jest.setTimeout(30000);

const createdCustomers = [];

function makeCustomer(tag) {
  const name = '__ORPHAN_TEST_' + tag + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, created_at, updated_at)
       VALUES (?, '', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(name);
  createdCustomers.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeGroup(customerId, groupId) {
  db.prepare(
    `INSERT INTO debt_customer_groups (customer_id, platform, group_id, group_name, status)
     VALUES (?, 'zalo_personal', ?, ?, 'active')`
  ).run(customerId, groupId, 'Group ' + groupId);
}

/** Tao job 'queued' thu cong cho 1 khach (gia lap tinh huong job cua khach that). */
function insertQueuedJob(customerId, txId, createdAt) {
  const info = db
    .prepare(
      `INSERT INTO debt_notification_jobs
         (customer_id, customer_name, transaction_id, event_type, group_id,
          group_name_snapshot, content_snapshot, amount, provider, status,
          attempts, max_attempts, idempotency_key, created_at, updated_at)
       VALUES (?, 'orphan-test', ?, 'payment', 'GRP_TEST', 'GRP_TEST', 'test', 0,
               'mock', 'queued', 0, 5, ?, ?, CURRENT_TIMESTAMP)`
    )
    .run(customerId, txId, 'orphan_test:' + txId + ':' + customerId, createdAt);
  return info.lastInsertRowid;
}

function cleanup() {
  createdCustomers.forEach((id) => {
    try { db.prepare('DELETE FROM debt_notification_jobs WHERE customer_id = ?').run(id); } catch (_) {}
    try { db.prepare('DELETE FROM debt_customer_groups WHERE customer_id = ?').run(id); } catch (_) {}
    try { db.prepare('DELETE FROM customers WHERE id = ?').run(id); } catch (_) {}
  });
  createdCustomers.length = 0;
}

afterEach(() => cleanup());
afterAll(() => cleanup());

describe('Regression — job thong bao mo coi khong lam nghe hang doi', () => {
  it('leaseJobs BO QUA job cua khach da bi xoa', () => {
    const aliveId = makeCustomer('alive');
    makeGroup(aliveId, 'GRP_ALIVE');

    const deadId = makeCustomer('dead');
    makeGroup(deadId, 'GRP_DEAD');
    // Xoa cung khach -> job cua khach nay thanh mo coi
    db.prepare('DELETE FROM customers WHERE id = ?').run(deadId);

    // Job mo coi co created_at CU HON (nen dung dau thu tu lease)
    const orphanJobId = insertQueuedJob(deadId, 900001, '2020-01-01 00:00:00');
    const aliveJobId = insertQueuedJob(aliveId, 900002, new Date().toISOString());

    const leased = NotificationJobService.leaseJobs({ limit: 50, workerId: 'w-test' });
    const leasedIds = leased.map((j) => j.id);

    // Job hop le PHAI duoc lease
    expect(leasedIds).toContain(aliveJobId);
    // Job mo coi KHONG duoc lease
    expect(leasedIds).not.toContain(orphanJobId);

    // Don trang thai 'processing' cua job vua lease de khong anh huong test khac
    db.prepare("UPDATE debt_notification_jobs SET status='queued', locked_until=NULL, locked_by=NULL WHERE status='processing'").run();
  });

  it('purgeOrphanJobs chuyen job mo coi sang cancelled', () => {
    const deadId = makeCustomer('dead2');
    db.prepare('DELETE FROM customers WHERE id = ?').run(deadId);
    const orphanJobId = insertQueuedJob(deadId, 900010, '2020-01-02 00:00:00');

    const cleaned = NotificationJobService.purgeOrphanJobs();
    expect(cleaned).toBeGreaterThanOrEqual(1);

    const row = db.prepare('SELECT status FROM debt_notification_jobs WHERE id = ?').get(orphanJobId);
    expect(row.status).toBe('cancelled');
  });

  it('purgeOrphanJobs KHONG đụng job cua khach con ton tai', () => {
    const aliveId = makeCustomer('alive2');
    makeGroup(aliveId, 'GRP_ALIVE2');
    const aliveJobId = insertQueuedJob(aliveId, 900020, new Date().toISOString());

    NotificationJobService.purgeOrphanJobs();

    const row = db.prepare('SELECT status FROM debt_notification_jobs WHERE id = ?').get(aliveJobId);
    expect(row.status).toBe('queued');
  });

  it('DELETE /api/customers/:id don job cua khach ngay lap tuc', () => {
    const custId = makeCustomer('del');
    makeGroup(custId, 'GRP_DEL');
    const jobId = insertQueuedJob(custId, 900030, new Date().toISOString());

    const express = require('express');
    const request = require('supertest');
    const app = express();
    app.use(express.json());
    app.use('/api/customers', require('../../routes/api/customers'));

    return request(app)
      .delete('/api/customers/' + custId)
      .then((res) => {
        expect(res.status).toBe(200);
        const row = db.prepare('SELECT status FROM debt_notification_jobs WHERE id = ?').get(jobId);
        expect(row.status).toBe('cancelled');
      });
  });
});
