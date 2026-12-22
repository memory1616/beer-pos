# DESIGN SYSTEM PROMPT — Glass Layer

## Mục tiêu

Duy trì một nguồn sự thật cho giao diện kính mờ, không làm trùng token và không phá Design System 1.1.

## Phạm vi

- `public/css/glass-system.css` (tạo/sửa)
- `public/css/tokens.css` (chỉ đọc)
- `public/design-system/index.html`
- `tests/glass_system.test.js`

## Tiêu chí

- G1/G2/G3 rõ ràng bằng class, blur/tint có token riêng.
- `@supports` fallback, `prefers-reduced-transparency`, `prefers-reduced-motion`.
- Mọi màu là `var(--…)` hoặc `color-mix` từ token.
- Demo dùng số giả, có công tắc sáng/tối.

## Kỹ thuật & cấm

- Không định nghĩa lại `--brand-*`, `--bg-*`, `--text-*` toàn cục.
- Không thêm `!important` trừ khi sửa lỗi cũ đã có test.
- Không dùng `opacity` trên panel chứa chữ; dùng tint nền.
- Không chồng `backdrop-filter` trên nhiều nested panel.

## Test & nghiệm thu

- Test mới phải RED trước khi tạo class/token.
- `tests/glass_system.test.js` pass.
- Demo render 390/1440, sáng/tối; font Be Vietnam Pro; không overflow.
- `npm run lint:ui` pass.

## Hoàn thành

Token/class được ghi vào `DESIGN_SYSTEM.md`; mọi prompt khác chỉ dùng class có sẵn.

Tham chiếu: `MASTER_UI_UX_PROMPT.md`, `ACCESSIBILITY_PERFORMANCE_PROMPT.md`.
