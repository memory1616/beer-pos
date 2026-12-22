# DESIGN SYSTEM — Glassmorphism Beer POS Pro 1.0

## 1. Định hướng

Glassmorphism là **ngôn ngữ thị giác chính** của toàn bộ hệ sinh thái Beer POS Pro, nhưng cường độ thay đổi theo nhiệm vụ:

- Dashboard, cài đặt, báo cáo tổng quan: glass rõ hơn.
- POS, đơn hàng, tồn kho, bảng, form, delivery: glass nền/khung, dữ liệu để nền đặc.
- Driver Portal ngoài trời: giữ nền vàng/navy đặc, chỉ dùng glass ở header/modal.

Không thay thế bằng flat SaaS generic hay Bootstrap. Không đổi font, token gốc, logic, schema, API.

## 2. Token và nguyên tắc

`public/css/glass-system.css` là lớp mới, nạp **sau** `design-system.css`. Mọi giá trị màu lấy từ `var(--…)` của `tokens.css`; lớp này không khai báo lại token toàn cục.

| Mức | Class | Blur | Tint | Dùng cho |
|---|---|---:|---:|---|
| G1 Ambient | `.glass-surface` | 16px | 62% | header, hero, modal scrim |
| G2 Soft | `.glass-surface--soft` | 8px | 90% | KPI, card thông tin |
| G3 Solid | `.glass-surface--solid` | 0 | 100% | POS, bảng, input, delivery |

Biến cường độ: `--glass-blur-ambient`, `--glass-blur-soft`, `--glass-tint-g1`, `--glass-tint-g2`.

## 3. Nền và chiều sâu

- Nền trang: `radial-gradient` xanh dương rất nhạt (`--info-dim`) + hổ phách rất nhạt (`--accent-dim`) trên `--bg-primary`.
- Viền: `1px solid var(--border)`, bo góc `var(--radius-xl)`.
- Đổ bóng: `var(--shadow-md)` + inner highlight `var(--bg-hover)`.
- Chữ: `--text-primary`, `--text-secondary` — không đổi màu để "cho glass".
- Số tiền/số lít: `tabular-nums`.

## 4. Tương phản và khả năng đọc

- Mọi chữ thường ≥ 4.5:1; chữ lớn ≥ 3:1 (WCAG 2.2 SC 1.4.3).
- G2 dùng tint 90% để ngay cả khi nền gradient phía sau thay đổi, chữ vẫn AA.
- G3 dùng `var(--bg-card)` đặc cho bảng/form/POS. Không blur nội dung có số tiền, số lít, vỏ, công nợ.
- Trạng thái luôn có chữ hoặc class `ds-status`, không chỉ màu.
- Nút và ô nhập ≥ 44px; `:focus-visible` luôn nhìn thấy.

## 5. Fallback và hiệu năng

```css
@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) { ... }
@supports not (...) { .glass-surface { background: var(--bg-card); } }
@media (prefers-reduced-transparency: reduce) { ... bỏ blur, nền đặc ... }
@media (prefers-reduced-motion: reduce) { ... transition none ... }
```

- Không xếp chồng nhiều lớp blur; `backdrop-filter` tạo backdrop root, glass trong glass không blur như mong đợi.
- Tối đa vài panel glass lớn trên một màn; không dùng blur trên hàng bảng hoặc input.

## 6. Component dùng chung

- `.glass-page`: nền trang.
- `.glass-surface`, `--soft`, `--solid`: panel.
- `.glass-section-title`: tiêu đề section.
- `.glass-kpi-grid`, `.glass-kpi`, `.glass-kpi-label`, `.glass-kpi-value`: KPI.
- `.glass-data-table`: bảng dữ liệu nền đặc.

## 7. Phạm vi triển khai hiện tại

Đã áp dụng: `views/dashboard.html`, `views/sales.html`, `public/design-system/index.html`.

Chưa áp dụng trong đợt này (để tránh rủi ro): `customer-detail.html`, `debts.html`, `driver/delivery.html`, `sales-staff.html`, `delivery.html`, landing/public. Chúng sẽ đi theo roadmap sau khi có test riêng từng màn.

## 8. Kiểm chứng

- `tests/glass_system.test.js`: token, mức glass, fallback, AA tint, không hex mới.
- `tests/glass_rollout.test.js`: thứ tự nạp CSS, POS dùng G3, demo có mẫu glass và số liệu giả.
- `tests/visual/glass.visual.js`: render 1440/390, font Be Vietnam Pro, không overflow ngang.
- Ảnh: `audit/ui-ux/screenshots/glassmorphism/`.
