# CUSTOMER DEBT PROMPT

## Mục tiêu

Cải thiện khả năng đọc hồ sơ khách và sổ công nợ bằng glass nền, không chạm bút toán hay giao tiếp Zalo.

## Phạm vi

`views/customers.html`, `views/customer-detail.html`, `views/debts.html`, `public/js/customers.js`, `public/js/debts.js` (chỉ đọc).

## Tiêu chí

- Danh sách khách: thẻ G2, bộ lọc G1.
- Chi tiết khách: tab G2, bảng lịch sử/nợ/vỏ/thưởng G3.
- Công nợ: bút toán, số dư, payment, Sepay, Hub tab dùng G3; badge trạng thái có chữ.
- "Xem vị trí" giữ nguyên một hành động, mở Maps; không tự gửi Zalo.

## Cấm (rất quan trọng)

Không đổi chốt nợ, thu nợ, tính lãi, promotion, keg balance, Sepay webhook, BeerZaloHub job queue, auth.

## Test & nghiệm thu

Jest customer/debt suite + screenshots không chứa tên/số điện thoại/số nợ thật. Hoàn thành khi tests pass và diff không chạm `debts.js` logic.

Tham chiếu: master, accessibility, regression.
