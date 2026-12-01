/**
 * Trang Báo cáo — Chart.js style (Task 5)
 * ─────────────────────────────────────────────────────────────────────────────
 * Yêu cầu thiết kế (spec §6): biểu đồ phải là "khoảnh khắc giàu màu" duy
 * nhất của trang → 1 series accent (doanh thu) + 1 series xanh trầm (lợi
 * nhuận), KHÔNG fill gradient, lưới trục mờ hơn, tick nhỏ 10px.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const reportHtml = fs.readFileSync(path.join(ROOT, 'views', 'report.html'), 'utf8');

function chartBody() {
  const idx = reportHtml.indexOf('function renderChart');
  expect(idx).toBeGreaterThan(-1);
  return reportHtml.slice(idx, idx + 3500);
}

describe('Trang Báo cáo — biểu đồ', () => {
  test('không fill gradient (backgroundColor transparent, fill false)', () => {
    const body = chartBody();
    expect(body).not.toContain("backgroundColor: 'rgba(");
    expect(body).not.toContain('fill: true');
    expect(body).toContain('fill: false');
    expect(body).toContain("backgroundColor: 'transparent'");
  });

  test('lưới trục mờ hơn + không vẽ tick', () => {
    const body = chartBody();
    expect(body).toContain('drawTicks: false');
  });

  test('có padding cho chart', () => {
    expect(chartBody()).toContain('layout:');
  });
});
