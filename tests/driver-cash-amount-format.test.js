/**
 * Trang giao hàng — ô "Số tiền mặt nhận" có dấu phân cách hàng nghìn
 * ─────────────────────────────────────────────────────────────────────────────
 * Bối cảnh (2026-12-03):
 *   Tài xế nhập số tiền mặt khách đưa. Với type="number" không có dấu
 *   phân cách, "1500000" dễ bị đọc nhầm. → Đổi sang type="text" + format
 *   dấu CHẤM (1.000.000) — đúng chuẩn Việt Nam, khớp `Drv.num()` đang
 *   dùng ngay trên trang giao hàng.
 *
 * Ràng buộc quan trọng:
 *   - Giá trị gửi API phải parse lại (parseFloat("1.000.000") = 1 → SAI).
 *   - Con trỏ không được nhảy khi gõ tiếp.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const coreJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'driver', 'core.js'), 'utf8');
const deliveryHtml = fs.readFileSync(path.join(ROOT, 'views', 'driver', 'delivery.html'), 'utf8');

describe('Trang giao hàng — định dạng số tiền mặt', () => {
  test('core.js có helper formatAmount / parseAmount và export ra Drv', () => {
    expect(coreJs).toContain('function formatAmount(n)');
    expect(coreJs).toContain('function parseAmount(v)');
    expect(coreJs).toContain('formatAmount: formatAmount');
    expect(coreJs).toContain('parseAmount: parseAmount');
  });

  test('parseAmount bỏ dấu phân cách (1.000.000 → 1000000)', () => {
    // Logic: bỏ mọi ký tự . và , rồi parseFloat
    expect(coreJs).toContain("s = s.replace(/[.,]/g, '');");
    // Dùng Intl 'vi-VN' → dấu CHẤM (không phải dấu phẩy)
    expect(coreJs).toMatch(/formatAmount[\s\S]{0,200}Intl\.NumberFormat\('vi-VN'/);
  });

  test('ô tiền mặt dùng type="text" (type="number" không hiện dấu phân cách)', () => {
    expect(deliveryHtml).toContain('Đếm vỏ nguyên còn trong kho khách trước khi giao.');
    expect(deliveryHtml).not.toContain('>tuỳ chọn<');
    expect(deliveryHtml).toContain('id="dl-cash-amount" type="text"');
    expect(deliveryHtml).not.toContain('id="dl-cash-amount" type="number"');
  });

  test('gửi API phải parse lại giá trị đã format', () => {
    expect(deliveryHtml).toContain('window.Drv.parseAmount(cashEl.value)');
    // KHÔNG được dùng parseFloat trực tiếp trên giá trị đã có dấu chấm
    expect(deliveryHtml).not.toContain('parseFloat(cashEl.value)');
  });

  test('format khi gõ: chỉ giữ chữ số, giữ con trỏ đúng chỗ', () => {
    expect(deliveryHtml).toContain("el.id !== 'dl-cash-amount'");
    expect(deliveryHtml).toContain('el.value.replace(/\\D/g, \'\')');
    expect(deliveryHtml).toContain('window.Drv.formatAmount(digits)');
    expect(deliveryHtml).toContain('el.setSelectionRange(pos, pos)');
  });

  test('listener format chỉ gắn 1 lần (panel cố định, mở lại nhiều lần)', () => {
    expect(deliveryHtml).toContain('panel.__cashAmountBound');
  });
});
