# INVENTORY PROMPT

## Mục tiêu

Chuẩn hoá Stock, Purchases, Kegs, Walk-in Kegs và Devices theo glass có kiểm soát mà không đụng tồn kho/vỏ.

## Phạm vi

`views/stock.html`, `views/purchases.html`, `views/kegs.html`, `views/walkin-kegs.html`, `views/devices.html`, JS tương ứng (chỉ đọc).

## Tiêu chí

- Header/section G1–G2; bảng tồn, phiếu nhập, lịch sử vỏ G3.
- Cảnh báo tồn thấp dùng `ds-status--warn` kèm chữ.
- Số lít/vỏ `tabular-nums`, căn cột phải.

## Cấm

Không đổi nhập kho, điều chỉnh tồn, giao/thu vỏ, reconciliation, device API.

## Test & nghiệm thu

Jest stock/keg suite + 390/1440 sáng/tối; không tràn bảng, không mờ số. Hoàn thành khi diff chỉ markup/class CSS.

Tham chiếu: master, accessibility, regression.
