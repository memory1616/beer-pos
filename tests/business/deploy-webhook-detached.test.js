/**
 * Deploy webhook — deploy.sh phải chạy DETACHED.
 *
 * Lý do: deploy.sh kết thúc bằng `pm2 restart beer-pos` → giết chính process
 * Node đang chạy webhook. Nếu deploy.sh là con trực tiếp thì nó nhận
 * SIGINT/SIGTERM và chết giữa chừng (đã xảy ra thật ngày 2026-12-12:
 * "Script interrupted by SIGINT - cleaning up").
 *
 * Bảo vệ chống hồi quy: gọi POST /deploy bằng push event có HMAC hợp lệ →
 * phải gọi spawn với { detached: true } và KHÔNG dùng execFile.
 */
process.env.NODE_ENV = 'test';
process.env.GITHUB_WEBHOOK_SECRET = 'test-webhook-secret-b61';

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

const mockSpawn = jest.fn(() => ({ pid: 4321, unref: jest.fn(), on: jest.fn() }));

jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

function buildApp() {
  // Spy TRƯỚC khi load deployWebhook: module destructure `const { spawn }` ở
  // top-level, nên chỉ spy có tác dụng nếu được cài trước lần require đầu.
  jest.resetModules();
  const cp = require('child_process');
  jest.spyOn(cp, 'spawn').mockImplementation(mockSpawn);

  // eslint-disable-next-line global-require
  const install = require('../../src/deploy/deployWebhook');
  const app = express();
  install(app);
  return app;
}

function signedBody(payload) {
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto
    .createHmac('sha256', process.env.GITHUB_WEBHOOK_SECRET)
    .update(raw)
    .digest('hex');
  return { raw, sig };
}

describe('deploy webhook — detached spawn', () => {
  let app;
  const fs = require('fs');
  const path = require('path');
  const statePath = path.join(__dirname, '..', '..', 'logs', 'deploy-state.json');

  beforeAll(() => { app = buildApp(); });

  beforeEach(() => {
    mockSpawn.mockClear();
    // Rate limit deploy được lưu xuống file state → phải dọn để test độc lập.
    try { fs.unlinkSync(statePath); } catch { /* chưa có file */ }
  });

  test('push lên main → spawn deploy.sh detached (không chết theo PM2 restart)', async () => {
    const payload = {
      ref: 'refs/heads/main',
      deploy_id: `test-${Date.now()}`,
      head_commit: { id: 'abc123', message: 'test push' },
    };
    const { raw, sig } = signedBody(payload);

    const res = await request(app)
      .post('/deploy')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'push')
      .set('X-Hub-Signature-256', sig)
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    // Handler trả response NGAY rồi chạy deploy nền (runDeploySh await ghi
    // state trước khi spawn) → phải đợi spawn được gọi, không assert tức thì.
    for (let i = 0; i < 50 && mockSpawn.mock.calls.length === 0; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 20));
    }
    if (mockSpawn.mock.calls.length === 0) {
      throw new Error('SPAWN_NOT_CALLED body=' + JSON.stringify(res.body));
    }
    expect(mockSpawn).toHaveBeenCalledTimes(1);

    const [cmd, args, opts] = mockSpawn.mock.calls[0];
    expect(['setsid', 'nohup']).toContain(cmd);
    expect(args.join(' ')).toMatch(/deploy[\\/]deploy\.sh/);
    expect(opts.detached).toBe(true);
    expect(typeof opts.stdio).not.toBe('undefined');
  });

  test('HMAC sai → 401, không spawn', async () => {
    const res = await request(app)
      .post('/deploy')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'push')
      .set('X-Hub-Signature-256', 'sha256=deadbeef')
      .send(JSON.stringify({ ref: 'refs/heads/main' }));

    expect(res.status).toBe(401);
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  test('push lên branch khác → bỏ qua, không spawn', async () => {
    const payload = { ref: 'refs/heads/feature/x' };
    const { raw, sig } = signedBody(payload);

    const res = await request(app)
      .post('/deploy')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'push')
      .set('X-Hub-Signature-256', sig)
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.ignored_ref).toBe('refs/heads/feature/x');
    expect(mockSpawn).not.toHaveBeenCalled();
  });
});
