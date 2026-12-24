/**
 * BÁO CÁO TRẢ THƯỞNG — 3 SỐ LỚN "CẦN TRẢ / ĐÃ TRẢ / CÒN PHẢI TRẢ" PHẢI TÍNH CẢ QUÁN MỚI
 * ─────────────────────────────────────────────────────────────────────────────
 * Server `/report/bonus-report` đã trả `totalNeedToPay / totalAlreadyPaid /
 * totalRemaining` = thưởng sản lượng + thưởng quán mới, nhưng
 * `renderBonusReport()` ở `views/report.html` lại cho 3 số lớn đầu trang đọc
 * `needToPay / alreadyPaid / remaining` (chỉ sản lượng) → người dùng thấy
 * "Cần trả" thiếu thưởng quán mới dù các khối bên dưới đã có.
 *
 * Yêu cầu: 3 số lớn đầu trang dùng số tổng hợp; giữ nguyên các khối chi tiết
 * riêng (Thưởng sản lượng / Thưởng quán mới / Tổng thưởng phải trả).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const reportHtml = fs.readFileSync(path.join(ROOT, 'views', 'report.html'), 'utf8');

function renderBonusReportBody() {
  const start = reportHtml.indexOf('function renderBonusReport(data)');
  const end = reportHtml.indexOf('function renderBonusDetail(data)');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return reportHtml.slice(start, end);
}

/** Lấy phần render của khối đầu tiên (từ comment "Tổng hợp" đến "Thưởng sản lượng"). */
function firstBlock() {
  const body = renderBonusReportBody();
  const start = body.indexOf('// Tổng hợp (sản lượng + quán mới)');
  const end = body.indexOf('// Thưởng sản lượng (chi tiết riêng)');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return body.slice(start, end);
}

describe('renderBonusReport — 3 số lớn gồm cả thưởng quán mới', () => {
  test('khối đầu tiên dùng tổng hợp total* cho 3 số lớn', () => {
    const block = firstBlock();
    expect(block).toContain('data.totalNeedToPay');
    expect(block).toContain('data.totalAlreadyPaid');
    expect(block).toContain('data.totalRemaining');
  });

  test('vẫn giữ khối chi tiết thưởng sản lượng riêng', () => {
    expect(renderBonusReportBody()).toContain('data.needToPay || 0, data.alreadyPaid || 0, data.remaining || 0');
  });

  test('vẫn giữ khối chi tiết thưởng quán mới', () => {
    const body = renderBonusReportBody();
    expect(body).toContain('nsNeed, nsPaid, nsRemaining,');
    expect(body).toContain('data.newShopNeedToPayYellow || 0');
  });

  test('tổng hợp chỉ hiện 1 lần ở đầu trang (không lặp ở cuối)', () => {
    const body = renderBonusReportBody();
    expect(body).toContain('> Tổng thưởng phải trả tháng ');
    expect(body).not.toContain("'Tổng thưởng phải trả</div>'");
  });

  test('3 số lớn dùng breakdown vàng/đen tổng hợp từ server', () => {
    const block = firstBlock();
    expect(block).toContain('data.totalNeedToPayYellow || 0');
    expect(block).toContain('data.totalAlreadyPaidYellow || 0');
    expect(block).toContain('data.totalRemainingYellow || 0');
    expect(block).toContain('data.totalNeedToPayBlack || 0');
    expect(block).toContain('data.totalAlreadyPaidBlack || 0');
    expect(block).toContain('data.totalRemainingBlack || 0');
  });
});
