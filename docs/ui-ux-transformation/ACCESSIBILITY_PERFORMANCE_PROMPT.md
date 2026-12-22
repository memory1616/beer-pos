# ACCESSIBILITY PERFORMANCE PROMPT

## Mục tiêu

Glass không được làm chữ khó đọc, focus mất dấu hay máy chậm.

## Phạm vi

`public/css/glass-system.css`, `tokens.css`, `unified.css`, `design-system.css`, CSS component.

## Tiêu chí

- WCAG 2.2 AA: 4.5:1 chữ thường, 3:1 chữ lớn; target tối thiểu 24px AA, dự án chọn 44px.
- `:focus-visible` rõ; không `outline:none` đơn lẻ.
- `prefers-reduced-transparency`, `prefers-reduced-motion`, `@supports not`.
- Giới hạn số panel blur; không blur dữ liệu/bảng/input; test tốc độ thao tác POS.

## Cấm

Không dùng opacity trên toàn panel chữ; không filter chồng; không đổi màu semantic chỉ để "đẹp hơn".

## Test & nghiệm thu

`theme_contrast.test.js`, `glass_system.test.js`, axe qua Playwright khi có state; đo focus bằng Tab. Hoàn thành khi mọi tổ hợp sáng/tối đạt AA và fallback đặc render đúng.

Tham chiếu: master, design system, regression.
