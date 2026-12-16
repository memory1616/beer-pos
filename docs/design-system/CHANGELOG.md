# Changelog

## 1.0.0 — 2026-12-16

- Thêm token thương hiệu navy / vàng lên trên palette v9. Không đổi `--accent`, màu chữ, màu promo (đang bị test khoá).
- `public/css/design-system.css`: nút chính navy, số tabular, trạng thái có chấm, shell 720/1120, focus, reduced motion.
- Gỡ `transition` trên selector `*` trong `unified.css`.
- Đổi vệt vàng `#FCD535` sang vàng token `#F2A93B` / `rgba(242, 169, 59, …)`.
- Trang giao hàng admin bỏ nền `#0f0f1a`, dùng token.
- `npm run lint:ui` và `tests/design_system.test.js`.
- Rule Cursor: `design-system.mdc`, `frontend-engineering.mdc`, `visual-quality.mdc`.

Không có breaking change về API hay schema.
