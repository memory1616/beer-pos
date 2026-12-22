# DASHBOARD PROMPT

## Mục tiêu

Nâng Dashboard thành bảng điều khiển premium glass mà vẫn giữ nguyên mọi KPI, hub cài đặt, báo cáo thu vỏ/tiền mặt và luồng fetch dữ liệu.

## Phạm vi

- `views/dashboard.html`
- `public/css/glass-system.css` (chỉ dùng class có sẵn)
- `public/js/dashboard.js` (chỉ đọc trừ khi test bắt buộc)
- `tests/dashboard-driver-collection-report.test.js`, `tests/glass_rollout.test.js`

## Tiêu chí

- Nền `glass-page`; nhóm KPI dùng `glass-kpi-grid`/`glass-kpi` G2.
- Hub cài đặt dùng G1/G2; bảng báo cáo tài xế dùng `glass-data-table` G3.
- Giữ nguyên `driverReportBody`, `driverReportCashCard`, `driverCashModal`, `dshSettingsHub`.
- Không làm mờ số tiền; tabular-nums.

## Kỹ thuật & cấm

- Không đổi `/dashboard/data`, filter ngày 19:00, preorder revenue isolation.
- Không đổi inline handler đang được test khoá.
- Không thêm Chart.js; repo đã bỏ chart trên dashboard.

## Test

- Jest glass rollout + dashboard driver collection report.
- Browser 390/1440, sáng/tối; soát KPI, hub, bảng, modal; ảnh fake data/local seed.

## Nghiệm thu & hoàn thành

KPI đọc rõ, không overflow, modal cao đúng safe-area, tests pass, diff không chạm API/logic. Tham chiếu master/design/regression.
