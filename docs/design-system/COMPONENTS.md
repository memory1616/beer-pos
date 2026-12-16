# Component

Dùng class có sẵn. Đừng nhân bản.

## Khung

`getHeader` / `getBottomNav` / `getContent` trong `public/js/layout.js`. Class: `.app-header`, `.bottomnav`, `.page-content`, `.app-body`.

## Nút

| Class | Việc |
|---|---|
| `.btn`, `.btn-primary` | Hành động chính, navy, cao ≥ 48px, rộng 100% trong form |
| `.btn-secondary` | Hành động phụ |
| `.btn-danger` | Xoá / huỷ phá huỷ |
| `.btn-accent` | Điểm nhấn vàng (thu vỏ), chữ tối |
| `.ds-btn--primary` | Chỉ cổng tài xế, nền vàng |

## Dữ liệu

`.card`, `.ds-kpi`, `.ds-kpi-grid`, `.tbl`, `.text-money`, `.ds-num`, `.ds-status--ok|warn|danger|info`.

## Form

Ô nhập dùng token `--input-*`, cao 44px. Lỗi hiện bằng chữ, không chỉ viền đỏ.

## Phản hồi

`.modal-sheet-v2`, `.modal-card`, toast trong `public/js/toast.js`. Empty state: nói rõ bước tiếp theo, không để khung trắng.

## POS

Thẻ sản phẩm và giỏ: `.sales-layout`, `.sales-products`, `.sales-cart`. Số lượng và đơn giá nằm ở hai cột khác nhau. Không dùng cùng một cỡ chữ cho cả hai nếu có thể tách bằng `.ds-num`.

Trang mẫu: `/design-system/index.html`.
