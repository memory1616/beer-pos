# IMPLEMENTATION ROADMAP — Glassmorphism UI

## Trạng thái hiện tại

Đã xong checkpoint `8c26a79 feat: add glassmorphism design layer` trên `feat/ui-ux-glassmorphism`.

## Thứ tự triển khai

| Wave | Phạm vi | Dependencies | Rủi ro | Checkpoint |
|---|---|---|---|---|
| 0 | Research, audit, prompt, design spec | — | Thấp | docs commit |
| 1 | `glass-system.css` + demo design system + dashboard + POS shell | Quyết định G1/G2/G3 | Trung bình | `8c26a79` |
| 2 | Dashboard KPI/hub chi tiết + bảng báo cáo tài xế | Wave 1 | Trung bình | test riêng |
| 3 | Stock/purchases/kegs/devices | Wave 1 | Trung bình | test riêng |
| 4 | Customers/customer-detail/debts | Wave 2 + review bảo mật | **Rất cao** | dừng nếu chạm bút toán |
| 5 | Delivery admin + driver portal | Wave 1, giữ `{{DELIVERY_DATA}}` | **Rất cao** | test driver riêng |
| 6 | Report/analytics/sales-staff | Wave 2 | Cao | test payslip riêng |
| 7 | Settings/report-notify/push/sessions/audit | Wave 1 | Trung bình | test riêng |
| 8 | Full regression + dọn fallback + cập nhật CHANGELOG | Tất cả | — | final commit |

## Component dùng chung trước

`.glass-page`, `.glass-surface`, `.glass-surface--soft`, `.glass-surface--solid`, `.glass-section-title`, `.glass-kpi-grid`, `.glass-kpi`, `.glass-data-table`.

## Màn hình ưu tiên

1. Design-system demo (an toàn để nhìn).
2. Dashboard (giá trị thấy ngay).
3. POS (kiểm chứng readability dưới G3).
4. Stock/kegs.
5. Customers/debts.
6. Delivery/driver.
7. Report/settings.

## Checkpoint & rollback

- Mỗi wave là một commit riêng, message `feat/glass: ...` hoặc `fix/glass: ...`.
- Trước wave rủi ro cao: ghi SHA vào báo cáo; rollback bằng `git revert <sha>` từng wave.
- Không squash các commit rủi ro.
- Nếu test nghiệp vụ đỏ do UI: dừng wave đó, giữ các commit an toàn khác.

## Điểm dừng bắt buộc

- Phát hiện thay đổi logic/schema/API/auth/sync/payment trong diff.
- Screenshot cần dữ liệu khách thật.
- Test đỏ không rõ nguyên nhân.
- Yêu cầu deploy production.

## Cập nhật design-system

Khi đổi token: cập nhật `docs/design-system/CHANGELOG.md` và `tests/design_system.test.js`. Lớp glass hiện **không đổi token gốc**, nên chưa cần.
