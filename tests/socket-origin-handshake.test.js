process.env.NODE_ENV = 'test';

const http = require('http');
const { io: ioClient } = require('socket.io-client');
const socketServer = require('../src/socket/socketServer');

jest.setTimeout(20000);

const OLD_ENV = process.env.ALLOWED_ORIGINS;

/**
 * Handshake thật bằng WebSocket: browser LUÔN gửi Origin, nên cần test
 * handshake end-to-end chứ không chỉ kiểm tra hàm tiện ích.
 */
function connect(url, origin, extra = {}) {
  return new Promise((resolve) => {
    const socket = ioClient(url, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 2000,
      query: { mode: 'public' },
      extraHeaders: origin ? { Origin: origin } : {},
      ...extra,
    });
    socket.once('connect', () => {
      socket.close();
      resolve(true);
    });
    socket.once('connect_error', () => {
      socket.close();
      resolve(false);
    });
  });
}

describe('Socket.IO handshake — origin allowlist', () => {
  let httpServer;
  let url;

  afterEach(() => {
    try { socketServer.getIO()?.close(); } catch (_) {}
    try { httpServer?.close(); } catch (_) {}
    if (OLD_ENV === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = OLD_ENV;
  });

  async function start() {
    httpServer = http.createServer((_req, res) => res.end('ok'));
    socketServer.init(httpServer);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${httpServer.address().port}`;
  }

  test('origin trong allowlist → handshake đi qua', async () => {
    process.env.ALLOWED_ORIGINS = 'https://admin.example.com';
    await start();
    expect(await connect(url, 'https://admin.example.com')).toBe(true);
  });

  test('origin lạ → handshake bị từ chối', async () => {
    process.env.ALLOWED_ORIGINS = 'https://admin.example.com';
    await start();
    expect(await connect(url, 'https://evil.example')).toBe(false);
  });

  test('ALLOWED_ORIGINS=* → vẫn cho phép mọi origin như cấu hình cũ', async () => {
    process.env.ALLOWED_ORIGINS = '*';
    await start();
    expect(await connect(url, 'https://anything.example')).toBe(true);
  });

  test('không cấu hình allowlist → same-origin/loopback vẫn kết nối được', async () => {
    delete process.env.ALLOWED_ORIGINS;
    await start();
    // Browser same-origin vẫn gửi Origin trên WebSocket; với allowlist rỗng,
    // handshake cùng host (127.0.0.1:<port>) phải đi qua.
    expect(await connect(url, url)).toBe(true);
    expect(await connect(url, 'https://evil.example')).toBe(false);
  });
});
