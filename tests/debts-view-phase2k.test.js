/**
 * Trang Sổ công nợ — tab Phase 2K (BeerZaloHub Catalog + Mapping)
 * ─────────────────────────────────────────────────────────────────────────────
 * Kiểm tra phần UI mới:
 *   1. Tab "BeerZaloHub" tồn tại và được render.
 *   2. Các hàm inline onclick của Phase 2K được export ra window.
 *   3. Chuỗi chèn vào inline handler phải escape (jsArg).
 *   4. Endpoint gọi đúng đường dẫn `/phase2k/...`.
 */
const fs = require('fs');
const path = require('path');

const { readDebtsSource } = require('./helpers/readSources');
const html = readDebtsSource();

// ── Tab ─────────────────────────────────────────────────────────────────────
describe('views/debts.html — trang Cài đặt Zalo (gộp Phase 2K + Nhóm Zalo + Thông báo)', () => {
  test('có đúng 1 tab "Cài đặt Zalo", không còn 3 tab rời', () => {
    expect(html).toMatch(/\{ id: 'zalohub', label: '[^']*Cài đặt Zalo[^']*' \}/);
    expect(html).not.toMatch(/\{ id: 'phase2k', label:/);
    expect(html).not.toMatch(/\{ id: 'notify', label:/);
    expect(html).not.toMatch(/\{ id: 'groups', label:/);
  });

  test('render() dispatch sang renderZaloHub (kể cả tab cũ groups/phase2k/notify)', () => {
    expect(html).toMatch(/body = renderZaloHub\(\)/);
    expect(html).toMatch(/state\.tab === 'zalohub'/);
  });

  test('loadForTab gọi loadZaloHub cho trang hợp nhất', () => {
    expect(html).toMatch(/tab === 'zalohub'\) return loadZaloHub\(\)/);
    expect(html).toMatch(/function loadZaloHub\(\)/);
  });

  test('nút Liên kết nhóm Zalo nằm ở đầu trang, không còn khối Danh mục nhóm Zalo', () => {
    const fn = html.slice(html.indexOf('function renderZaloHub()'), html.indexOf('function loadZaloHub()'));
    expect(fn).toContain('onclick="openGroupModal()"');
    expect(fn.indexOf('onclick="openGroupModal()"')).toBeLessThan(fn.indexOf('renderGroups()'));
    expect(html).not.toContain('<div class="dbt-section-title" style="margin-top:16px">Danh mục nhóm Zalo</div>');
    expect(html).not.toContain('<th>Native Group ID</th>');
  });

  test('renderZaloHub xếp: Liên kết → Trạng thái đồng bộ → Thông báo', () => {
    const fn = html.slice(html.indexOf('function renderZaloHub()'), html.indexOf('function loadZaloHub()'));
    expect(fn).toContain('1 · Liên kết khách');
    expect(fn).toContain('2 · Trạng thái đồng bộ BeerZaloHub');
    expect(fn).toContain('3 · Thông báo công nợ');
    expect(fn.indexOf('1 · Liên kết')).toBeLessThan(fn.indexOf('2 · Trạng thái'));
    expect(fn.indexOf('2 · Trạng thái')).toBeLessThan(fn.indexOf('3 · Thông báo'));
    expect(fn).toMatch(/renderPhase2K\(\)/);
    expect(fn).toMatch(/renderGroups\(\)/);
    expect(fn).toMatch(/renderNotify\(\)/);
  });

  test('có mô tả tab trong TAB_DESC', () => {
    expect(html).toMatch(/zalohub: '[^']*Liên kết nhóm Zalo[^']*'/);
  });

  test('renderPhase2K không còn bảng danh mục, chỉ còn liên kết hiện tại', () => {
    const fn = html.slice(html.indexOf('function renderPhase2K()'), html.indexOf('function loadPhase2K()'));
    expect(fn).not.toContain('Native Group ID');
    expect(fn).not.toContain('>Danh mục nhóm Zalo<');
    expect(fn).toContain('Liên kết hiện tại');
  });

  test('nút trong modal liên kết tự đồng bộ trước khi tải (không cần qua tab BeerZaloHub)', () => {
    expect(html).toContain('Đồng bộ & tải danh sách nhóm đang hoạt động');
    const fn = html.slice(html.indexOf('function loadOmiGroups(append, opts)'), html.indexOf('function searchOmiGroups('));
    expect(fn).toMatch(/p2kSyncCatalog\(function \(\)/);
    expect(fn).toContain('skipSync');
    expect(html).toMatch(/function isActiveOmiGroup\(/);
    expect(html).toMatch(/filter\(isActiveOmiGroup\)/);
  });
});

// ── Hàm export ra window ───────────────────────────────────────────────────
describe('views/debts.html — hàm Phase 2K phải export ra window', () => {
  const FUNCTIONS = [
    'p2kSearchGroups',
    'p2kSyncCatalog',
    'p2kOpenLink',
    'p2kSubmitLink',
    'p2kUnlink',
  ];

  FUNCTIONS.forEach((fn) => {
    test(`window.${fn} = ${fn}`, () => {
      expect(html).toMatch(new RegExp(`window\\.${fn}\\s*=\\s*${fn}`));
    });
  });

  test('mọi hàm gọi trong inline handler Phase 2K đều tồn tại', () => {
    // Gom hàm được gọi trong các inline handler có chứa "p2k" hoặc "P2K".
    const attrRe = /(?:onclick|onchange|oninput|onkeydown)\s*=\s*"([^"]*)"/g;
    const called = new Set();
    let m;
    while ((m = attrRe.exec(html)) !== null) {
      const code = m[1];
      if (!/p2k/i.test(code)) continue;
      const callRe = /([A-Za-z_$][\w$]*)\s*\(/g;
      let c;
      while ((c = callRe.exec(code)) !== null) called.add(c[1]);
    }

    const allowed = new Set([
      'event', 'preventDefault', 'parseInt', 'clearTimeout', 'setTimeout', 'if',
    ]);
    const exported = new Set();
    const exportRe = /window\.([A-Za-z_$][\w$]*)\s*=/g;
    while ((m = exportRe.exec(html)) !== null) exported.add(m[1]);

    const missing = [...called].filter((n) => !allowed.has(n) && !exported.has(n));
    expect(missing).toEqual([]);
  });
});

// ── Endpoint ───────────────────────────────────────────────────────────────
describe('views/debts.html — endpoint Phase 2K', () => {
  test('base path là /phase2k (mount dưới /api/debt-ledger)', () => {
    expect(html).toMatch(/var P2K_API = API \+ '\/phase2k'/);
  });

  test('gọi đúng các endpoint catalog', () => {
    expect(html).toContain("P2K_API + '/catalog/config'");
    expect(html).toContain("P2K_API + '/catalog/groups'");
    expect(html).toContain("P2K_API + '/catalog/sync'");
  });

  test('gọi đúng các endpoint mapping', () => {
    expect(html).toContain("P2K_API + '/mapping'");
    expect(html).toMatch(/P2K_API \+ '\/mapping\/' \+ g\.customer_id/);
    expect(html).toMatch(/P2K_API \+ '\/mapping\/' \+ customerId/);
  });
});

// ── An toàn chuỗi ──────────────────────────────────────────────────────────
describe('views/debts.html — chuỗi trong inline handler của Phase 2K', () => {
  test('dùng jsArg() cho mọi chuỗi chèn vào onclick Phase 2K', () => {
    // catalogId / nativeGroupId / groupName đều là chuỗi từ DB phía nhận
    // → bắt buộc escape, không chèn thẳng.
    // (Khối Danh mục đã bỏ khỏi UI nên không còn nút gọi p2kOpenLink từ bảng;
    //  hàm vẫn giữ cho tương thích, điểm gọi duy nhất còn lại dùng jsArg.)
    expect(html).toMatch(/p2kSubmitLink\('\s*\+\s*jsArg\(catalogId\)\s*\+\s*','\s*\+\s*jsArg\(/);
  });

  test('không chèn chuỗi thô từ DB vào onclick Phase 2K', () => {
    // Không được truyền thẳng biến chuỗi (catalogId/gid/gname) không escape.
    expect(html).not.toMatch(/p2kOpenLink\('\s*\+\s*catalogId/);
    expect(html).not.toMatch(/p2kOpenLink\('\s*\+\s*gid/);
    expect(html).not.toMatch(/p2kOpenLink\('\s*\+\s*gname/);
    expect(html).not.toMatch(/p2kSubmitLink\('\s*\+\s*catalogId/);
  });
});

// ── Trạng thái đồng bộ ─────────────────────────────────────────────────────
describe('views/debts.html — hiển thị trạng thái đồng bộ', () => {
  test('có badge "Đã đồng bộ" / "Chưa đồng bộ"', () => {
    expect(html).toContain("'Đã đồng bộ'");
    expect(html).toContain("'Chưa đồng bộ'");
  });

  test('có cột "Có thể gửi" theo mapping trên BeerZaloHub', () => {
    expect(html).toContain('<th>Có thể gửi</th>');
    expect(html).toContain("maySend ? (drift ? 'Có (lệch nhóm)' : 'Có')");
    expect(html).toContain("unknown ? 'Chưa rõ' : 'Không'");
  });

  test('nạp trạng thái link state cho từng khách', () => {
    expect(html).toMatch(/function p2kLoadLinkStates\(\)/);
    expect(html).toMatch(/P2K_API \+ '\/mapping\/' \+ g\.customer_id/);
  });
});
