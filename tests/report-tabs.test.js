/**
 * Trang Báo cáo — cấu trúc tab + bộ chọn tháng độc lập
 * ─────────────────────────────────────────────────────────────────────────────
 * Vấn đề (2026-12-01): trang Báo cáo là 1 khối dài các section gập/đóng.
 * - Báo cáo trả thưởng bị "nuốt" dưới các section khác.
 * - Bộ chọn tháng của báo cáo thưởng bị chi phối bởi bộ lọc ngày
 *   (đổi filter "Hôm nay" → "Tháng này" làm đổi tháng thưởng đang xem).
 *
 * Yêu cầu:
 *   - Tách 6 tab: Tổng quan / Trả thưởng / Sản phẩm / Khách hàng /
 *     Nhập hàng / Giao hàng.
 *   - Tab "Trả thưởng" có bộ chọn tháng RIÊNG, độc lập với bộ lọc ngày.
 *   - Không hardcode màu (#FFA000, #7c3aed, #424242) — dùng CSS token.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const reportHtml = fs.readFileSync(path.join(ROOT, 'views', 'report.html'), 'utf8');

const TABS = ['overview', 'bonus', 'products', 'customers', 'purchases', 'deliveries'];

describe('Trang Báo cáo — tab', () => {
  test('có tab strip với 6 tab', () => {
    expect(reportHtml).toContain('id="reportTabs"');
    TABS.forEach(function (t) {
      expect(reportHtml).toContain('data-tab="' + t + '"');
    });
  });

  test('có 6 panel nội dung, mặc định chỉ overview hiện', () => {
    TABS.forEach(function (t) {
      expect(reportHtml).toContain('id="tabPanel' + t.charAt(0).toUpperCase() + t.slice(1) + '"');
    });
    expect(reportHtml).toMatch(/id="tabPanelOverview"[^>]*class="[^"]*active/);
  });

  test('tab Trả thưởng có bộ chọn tháng riêng', () => {
    expect(reportHtml).toContain('id="bonusMonthSelect"');
    expect(reportHtml).toContain('id="bonusMonthLabel"');
  });

  test('hàm setTab / setBonusMonth / setBonusSubTab được export', () => {
    expect(reportHtml).toContain('setTab: setTab');
    expect(reportHtml).toContain('setBonusMonth: setBonusMonth');
    expect(reportHtml).toContain('setBonusSubTab: setBonusSubTab');
  });

  test('bộ chọn tháng thưởng độc lập với bộ lọc ngày (_state.bonusMonth)', () => {
    expect(reportHtml).toContain('bonusMonth:');
    expect(reportHtml).toContain('bonusYear:');
  });

  test('không còn màu hardcode của phần thưởng', () => {
    expect(reportHtml).not.toContain('#FFA000');
    expect(reportHtml).not.toContain('#7c3aed');
    expect(reportHtml).not.toContain('#424242');
  });

  test('bỏ cơ chế gập/đóng section (toggleSection) khỏi HTML', () => {
    expect(reportHtml).not.toContain('toggleSection(');
  });
});

describe('Trang Báo cáo — thưởng 3 số lớn', () => {
  test('dùng cấu trúc bonus-figure (Cần trả / Đã trả / Còn phải trả)', () => {
    expect(reportHtml).toContain('bonus-figure-grid');
    expect(reportHtml).toContain('bonus-figure-value');
    expect(reportHtml).toContain('bonus-figure-breakdown');
  });

  test('màu điểm bia vàng/đen dùng token, không hex cứng', () => {
    expect(reportHtml).toContain('dot--gold');
    expect(reportHtml).toContain('dot--black');
  });
});
