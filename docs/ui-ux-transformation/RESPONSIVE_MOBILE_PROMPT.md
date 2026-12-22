# RESPONSIVE MOBILE PROMPT

## Mục tiêu

Mọi màn giữ đúng shell 500/720/1120, safe-area, bottom nav, không overflow ngang.

## Phạm vi

`public/css/design-system.css`, `public/css/unified.css`, `public/css/bottomnav.css`, mọi view có bottom nav.

## Tiêu chí

- 390px: một cột, KPI 2 cột, nút ≥44px, không chữ bị cắt.
- 1440px: shell 1120, modal không full width.
- `env(safe-area-inset-*)` đúng; header 52px, bottom nav 60px dùng token chung.
- Bảng rộng cuộn ngang trong container, không làm cả trang tràn.

## Cấm

Không tắt service worker để "cho CSS mới hiện"; không đổi breakpoint bằng hardcode mới khi token `--bp-*` có thể dùng.

## Test & nghiệm thu

Playwright 390/1440; `overflowX=false`, `navHit=true`, `mainWidth=1120` desktop. Jest layout reflow. Hoàn thành khi ảnh audit có cả hai cỡ.

Tham chiếu: master, accessibility, regression.
