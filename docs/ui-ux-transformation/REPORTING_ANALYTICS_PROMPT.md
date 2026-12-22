# REPORTING ANALYTICS PROMPT

## Mục tiêu

Biến Report/Analytics thành premium data view: glass cho khung, dữ liệu và biểu đồ nền đặc/tương phản cao.

## Phạm vi

`views/report.html`, `views/analytics.html`, `views/sales-staff.html`, `public/js/dashboard.js` (chỉ đọc), CSS liên quan.

## Tiêu chí

- Tab và filter G1/G2; bảng, biểu đồ, payslip G3.
- Số tiền, lít, vỏ dùng `ds-num`; legend/status có chữ.
- Không chèn blur lên canvas/chart; giữ grid 1120 desktop.

## Cấm

Không đổi query/report bonus, payslip, promotion calculation, chấm công, export.

## Test & nghiệm thu

Jest report/payslip suite + 390/1440 sáng/tối; số không bị cắt; tests pass. Hoàn thành khi diff chỉ presentation.

Tham chiếu: master, responsive, regression.
