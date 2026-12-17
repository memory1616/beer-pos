# Beer POS Pro — hướng dẫn cho agent

Hệ thống quản lý phân phối bia tươi **Tây Ninh Bia Tươi** (Beer POS Pro).

## Vận hành

Cách hệ thống đang chạy, đã kiểm trên máy chủ ngày 2026-12-16: `docs/ops/CACH_VAN_HANH.md`. Đọc file đó trước khi đề xuất tối ưu hoặc sửa deploy, backup, Zalo.

## Stack

Express, HTML trong `views/`, CSS/JS trong `public/`, SQLite, Dexie trên trình duyệt, Socket.IO, PWA (`public/sw.v2.js`). Giao diện không phải React.

## Giao diện

Design System 1.0 nằm ở `docs/design-system/` và `public/css/tokens.css`. Mọi màn hình mới phải dùng token và class có sẵn. Quy tắc luôn áp dụng: `.cursor/rules/design-system.mdc`.

Trang xem component (số liệu giả): `/design-system/index.html`.

## Cấm khi chỉ sửa giao diện

Không đổi schema, migration, API đơn hàng, công nợ, kho, vỏ, khuyến mãi, đăng nhập, đồng bộ offline. Không deploy, không sửa secret, không đọc file `.env` ra ngoài.

## Kiểm tra

- `npm run lint:ui` — màu cấm
- `npx jest tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false` — token và tương phản
