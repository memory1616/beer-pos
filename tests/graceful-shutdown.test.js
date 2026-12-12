/**
 * Graceful shutdown — unit test (không khởi động server thật).
 */
process.env.NODE_ENV = 'test';

const { createShutdownHandler } = require('../src/utils/gracefulShutdown');

function makeDeps(overrides = {}) {
  const calls = [];
  const logger = {
    info: (m) => calls.push(['info', m]),
    warn: (m) => calls.push(['warn', m]),
    error: (m) => calls.push(['error', m]),
  };
  const deps = {
    server: { close: (cb) => { calls.push(['server.close']); cb(); } },
    socketServer: { getIO: () => ({ close: () => calls.push(['io.close']) }) },
    db: { close: () => calls.push(['db.close']) },
    logger,
    exit: (code) => calls.push(['exit', code]),
    ...overrides,
  };
  return { deps, calls };
}

describe('createShutdownHandler', () => {
  test('đóng theo thứ tự server → socket → DB → exit(0)', () => {
    const { deps, calls } = makeDeps();
    const shutdown = createShutdownHandler(deps);
    shutdown('SIGTERM');

    const order = calls.map((c) => c[0] || c[1]);
    expect(calls).toContainEqual(['server.close']);
    expect(order.indexOf('server.close')).toBeLessThan(order.indexOf('io.close'));
    expect(order.indexOf('io.close')).toBeLessThan(order.indexOf('db.close'));
    expect(calls).toContainEqual(['exit', 0]);
  });

  test('idempotent: gọi 2 lần chỉ đóng 1 lần', () => {
    const { deps, calls } = makeDeps();
    const shutdown = createShutdownHandler(deps);
    shutdown('SIGTERM');
    shutdown('SIGINT');
    expect(calls.filter((c) => c[0] === 'server.close')).toHaveLength(1);
    expect(calls.filter((c) => c[0] === 'exit')).toHaveLength(1);
  });

  test('vẫn đóng DB và thoát dù socket.io lỗi', () => {
    const { deps, calls } = makeDeps({
      socketServer: { getIO: () => { throw new Error('boom'); } },
    });
    const shutdown = createShutdownHandler(deps);
    shutdown('SIGTERM');
    expect(calls).toContainEqual(['db.close']);
    expect(calls).toContainEqual(['exit', 0]);
  });

  test('vẫn thoát dù DB đóng lỗi', () => {
    const { deps, calls } = makeDeps({
      db: { close: () => { throw new Error('db gone'); } },
    });
    const shutdown = createShutdownHandler(deps);
    shutdown('SIGTERM');
    expect(calls).toContainEqual(['exit', 0]);
  });
});
