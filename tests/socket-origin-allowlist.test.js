const {
  getAllowedOrigins,
  isSocketOriginAllowed
} = require('../src/socket/allowedOrigins');

describe('socket origin allowlist', () => {
  const OLD_ENV = process.env.ALLOWED_ORIGINS;

  afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = OLD_ENV;
  });

  test('đọc danh sách ALLOWED_ORIGINS, trim và bỏ mục rỗng', () => {
    process.env.ALLOWED_ORIGINS =
      ' https://admin.example.com , , https://driver.example.com ';
    expect(getAllowedOrigins()).toEqual([
      'https://admin.example.com',
      'https://driver.example.com'
    ]);
  });

  test('không cấu hình → mảng rỗng, tuyệt đối không có *', () => {
    delete process.env.ALLOWED_ORIGINS;
    expect(getAllowedOrigins()).toEqual([]);
  });

  test('origin trong allowlist được phép, origin lạ bị từ chối', () => {
    const list = ['https://admin.example.com'];
    expect(isSocketOriginAllowed('https://admin.example.com', list)).toBe(true);
    expect(isSocketOriginAllowed('https://evil.example', list)).toBe(false);
  });

  test('không có allowlist → chỉ loopback/no-origin được phép', () => {
    expect(isSocketOriginAllowed(undefined, [])).toBe(true);
    expect(isSocketOriginAllowed('http://127.0.0.1:3000', [])).toBe(true);
    expect(isSocketOriginAllowed('http://localhost:3000', [])).toBe(true);
    expect(isSocketOriginAllowed('https://evil.example', [])).toBe(false);
    expect(isSocketOriginAllowed('*', [])).toBe(false);
  });

  test('khi đã có allowlist thì loopback không tự động được phép', () => {
    const list = ['https://admin.example.com'];
    expect(isSocketOriginAllowed('http://localhost:3000', list)).toBe(false);
  });

  test('wildcard * vẫn được hiểu là wildcard cho Socket.IO', () => {
    expect(isSocketOriginAllowed('https://anything.example', ['*'])).toBe(true);
    expect(isSocketOriginAllowed(undefined, ['*'])).toBe(true);
  });
});
