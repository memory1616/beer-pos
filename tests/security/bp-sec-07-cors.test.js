/**
 * BP-SEC-07 (B2): CORS không được trả `*` cho origin lạ.
 */
const { createCorsMiddleware } = require('../../middleware/cors');
const { resolveAllowedOrigins } = require('../../src/http/allowedOrigins');

function mockRes() {
  const headers = {};
  let status = null;
  return {
    headers,
    setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
    sendStatus: (s) => { status = s; return s; },
    get status() { return status; },
  };
}

function run(mw, req) {
  const res = mockRes();
  let nextCalled = false;
  mw(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
}

describe('CORS /api (BP-SEC-07)', () => {
  const ALLOWED = ['https://admin.example.com', 'https://public.example.com'];

  test('origin hợp lệ → echo origin + Vary', () => {
    const mw = createCorsMiddleware(ALLOWED);
    const { res, nextCalled } = run(mw, { method: 'GET', headers: { origin: 'https://admin.example.com' } });
    expect(res.headers['access-control-allow-origin']).toBe('https://admin.example.com');
    expect(res.headers.vary).toBe('Origin');
    expect(nextCalled).toBe(true);
  });

  test('origin lạ → KHÔNG có header CORS (không phải *)', () => {
    const mw = createCorsMiddleware(ALLOWED);
    const { res } = run(mw, { method: 'GET', headers: { origin: 'https://evil.example.net' } });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('không có origin header → KHÔNG đặt *', () => {
    const mw = createCorsMiddleware(ALLOWED);
    const { res } = run(mw, { method: 'GET', headers: {} });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('KHÔNG cấu hình ALLOWED_ORIGINS → không có origin nào được phép', () => {
    expect(resolveAllowedOrigins({})).toEqual([]);
    const mw = createCorsMiddleware(resolveAllowedOrigins({}));
    const { res } = run(mw, { method: 'GET', headers: { origin: 'https://anything.example' } });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('cấu hình nhiều origin → tách dấu phẩy và trim', () => {
    expect(resolveAllowedOrigins({
      ALLOWED_ORIGINS: ' https://admin.example.com , https://public.example.com ',
    })).toEqual(['https://admin.example.com', 'https://public.example.com']);
  });

  test('preflight OPTIONS trả 204 và vẫn set method/header', () => {
    const mw = createCorsMiddleware(ALLOWED);
    const { res } = run(mw, { method: 'OPTIONS', headers: { origin: 'https://admin.example.com' } });
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-methods']).toContain('POST');
    expect(res.headers['access-control-allow-headers']).toContain('Authorization');
  });
});
