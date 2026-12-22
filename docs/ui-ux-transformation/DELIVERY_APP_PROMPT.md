# DELIVERY APP PROMPT

## Mục tiêu

Đồng nhất trải nghiệm điều phối admin và Cổng tài xế, giữ khả năng đọc ngoài trời và tốc độ thao tác.

## Phạm vi

`views/delivery.html`, `views/delivery-recon.html`, `views/regions.html`, `views/driver/*.html`, `public/css/driver-system.css`, `public/css/bottomnav.css`.

## Tiêu chí

- Admin map shell G1; panel danh sách G2; bảng đối soát G3.
- Driver: giữ `.ds-btn--primary` nền vàng; glass chỉ header/card tổng quan, nền đặc cho biểu mẫu và phiếu thu vỏ.
- `ds-status--<ok|warn|danger|info>` kèm chữ; không dùng class viết hoa không tồn tại.
- Touch target ≥44px; readable dưới nắng.

## Cấm

Không xoá `{{DELIVERY_DATA}}`; không đổi route giao hàng, driver auth, scope khu vực, api-shim, sync queue.

## Test & nghiệm thu

Jest driver/cash/delivery suite + browser 390/1440 sáng/tối; không chụp khách/GPS thật. Hoàn thành khi placeholder còn và tests pass.

Tham chiếu: master, accessibility, regression.
