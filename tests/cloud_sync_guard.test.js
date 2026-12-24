/**
 * Khoá hành vi Cloud sync sau đợt ổn định 2026-12-22 / 2026-12-24:
 *  - SW không xếp hàng entity bị guard 22/12 từ chối khi ẩn danh
 *    (tránh dead-letter vô hạn).
 *  - UI tab Cloud chỉ báo "Đã kết nối Cloud" khi /api/ping trả 200.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const swSrc = fs.readFileSync(path.join(ROOT, 'public', 'sw.v2.js'), 'utf8');
const syncSrc = fs.readFileSync(path.join(ROOT, 'public', 'sync.js'), 'utf8');

describe('Cloud sync — chặn dead-letter và kiểm tra kết nối thật', () => {
  test('SW không xếp hàng entity không hỗ trợ offline trước khi ghi IndexedDB', () => {
    expect(swSrc).toContain('OFFLINE_UNSUPPORTED_ENTITIES');
    ['product', 'payment', 'keg', 'purchase', 'device'].forEach((e) => {
      expect(swSrc).toContain(`'${e}'`);
    });
    const decl = swSrc.indexOf('const OFFLINE_UNSUPPORTED_ENTITIES');
    const guard = swSrc.indexOf('OFFLINE_UNSUPPORTED_ENTITIES.has(entity)');
    const queueAdd = swSrc.indexOf('await store.add({');
    expect(decl).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(decl);
    expect(guard).toBeLessThan(queueAdd);
  });

  test('SW trả 503 queued:false khi từ chối xếp hàng, không hứa đồng bộ', () => {
    expect(swSrc).toContain('queued: !!queued');
    expect(swSrc).toContain('status: queued ? 202 : 503');
  });

  test('UI Cloud gọi /api/ping trước khi báo đã kết nối', () => {
    expect(syncSrc).toContain('async function isCloudReachable');
    expect(syncSrc).toContain('fetch(`${cloudUrl}/api/ping`');
    const reachable = syncSrc.indexOf('const reachable = await isCloudReachable(cloudUrl)');
    const green = syncSrc.indexOf("Đã kết nối Cloud");
    const red = syncSrc.indexOf("Không kết nối được Cloud");
    expect(reachable).toBeGreaterThan(-1);
    expect(red).toBeGreaterThan(reachable);
    expect(syncSrc.slice(reachable, red + 120)).toContain('Đã kết nối Cloud');
  });

  test('refreshCloudTab cũng kiểm tra /api/ping', () => {
    expect(syncSrc).toContain('await isCloudReachable(cloudUrl)');
  });
});
