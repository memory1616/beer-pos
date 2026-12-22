# POS INTERFACE PROMPT

## Mục tiêu

Làm POS nhìn premium nhưng thao tác cực nhanh: glass chỉ ở khung, nền dữ liệu đặc.

## Phạm vi

- `views/sales.html`, `views/driver/sale.html`
- `public/css/glass-system.css` (dùng G3)
- `public/js/sales-*.js` (chỉ đọc)
- `tests/glass_rollout.test.js`, tests POS hiện có

## Tiêu chí

- `body` dùng `glass-page`; `#app` dùng `glass-surface--solid`.
- Giỏ hàng, product grid, input số lượng, modal checkout/keg/edit/invoice dùng nền đặc.
- Nút chính navy, vàng là điểm nhấn; target ≥44px.
- Driver sale giữ nền vàng `#ds-btn--primary` theo rule riêng.

## Kỹ thuật & cấm

- Giữ thứ tự nạp 8 module `sales-*.js`, `api-shim.js` cho driver.
- Không đổi id, onclick, fetch, promo cache, keg handling, offline queue.
- Không blur ô nhập hoặc bảng tính tiền.

## Test

- Jest glass rollout + POS suite hiện có.
- Browser 390/1440, sáng/tối; thêm/xoá sản phẩm, checkout modal, vỏ, hoá đơn.
- Không dùng khách thật; dùng local seed.

## Nghiệm thu & hoàn thành

Thao tác không bị chậm, chữ tiền/rượu/vỏ rõ, modal không đè bottom nav, tests pass. Tham chiếu master/responsive/regression.
