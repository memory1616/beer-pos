# PROMPT_REVIEW — Ma trận phủ & xung đột DS2

## Ma trận phủ yêu cầu

| Prompt | Phạm vi plan | File production dẫn chứng | Test/evidence | Trạng thái |
|---|---|---|---|---|
| `DS2_MASTER_PROMPT.md` | Baseline, rào chắn, Definition of Done | `public/css/tokens.css`, `public/css/glass-system.css`, `views/*.html` | `tests/design_system.test.js`, `tests/theme_contrast.test.js` | Đã soát |
| `PHASE1_AUDIT_PROMPT.md` | Phase 1 | `routes/`, `views/`, `public/js/layout.js` | `tests/glass_system.test.js`, `tests/glass_rollout.test.js` | Đã soát |
| `PHASE2_TOKENS_PROMPT.md` | Phase 2 | `public/css/tokens.css`, `public/css/glass-system.css`, `docs/design-system/CHANGELOG.md` | `tests/design_system.test.js`, `tests/theme_contrast.test.js`, `tests/glass_system.test.js` | Đã soát |
| `PHASE3_LIBRARY_PROMPT.md` | Phase 3 | `public/css/glass-system.css`, `public/design-system/index.html` | `tests/glass_components.test.js`, `tests/visual/glass.visual.js` | Đã soát |
| `PHASE4_LAYOUT_DASHBOARD_PROMPT.md` | Phase 4 | `public/js/layout.js`, `views/dashboard.html` | `tests/dashboard_glass.test.js`, `tests/glass_rollout.test.js` | Đã soát |
| `PHASE5_POS_INVENTORY_KEG_DEBT_PROMPT.md` | Phase 5 | `views/sales.html`, `views/stock.html`, `views/purchases.html`, `views/kegs.html`, `views/walkin-kegs.html`, `views/debts.html` | `tests/wave3_glass.test.js`, `tests/wave4_glass.test.js` | Đã soát |
| `PHASE6_CUSTOMER_REPORT_PAYMENT_PURCHASE_PROMPT.md` | Phase 6 | `views/customers.html`, `views/report.html`, `views/analytics.html`, `views/expenses.html`, `views/sales-staff.html` | `tests/wave6_glass.test.js`, `tests/theme_contrast.test.js` | Đã soát |
| `PHASE7_DELIVERY_DRIVER_PROMPT.md` | Phase 7 | `views/delivery.html`, `views/driver/*`, `views/login.html` | `tests/wave5_glass.test.js`, `tests/visual/wave5-glass.visual.js` | Đã soát |
| `PHASE8_THEME_RESPONSIVE_PROMPT.md` | Phase 8 | `public/css/glass-system.css`, `public/css/tokens.css`, `public/css/design-system.css` | `tests/visual/*.visual.js` | Đã soát |
| `PHASE9_REGRESSION_VISUAL_PROMPT.md` | Phase 9 | `docs/ui-ux-transformation/FINAL_REPORT.md`, `docs/design-system/CHANGELOG.md` | `tests/*.test.js`, `tests/visual/*.visual.js` | Đã soát |

`PROMPT_REVIEW.md` là prompt thứ 11, đóng vai trò review chéo; 10 prompt kia là lệnh thực thi phase.

## Xung đột đã loại

1. **Đổi `--ds-version` vs giữ token 1.1**: chỉ đổi số version, không đổi `--accent`, `--brand-primary`, text/promo/on-brand. `tests/design_system.test.js` và `tests/theme_contrast.test.js` được cập nhật kỳ vọng version, giữ giá trị màu cũ.
2. **Thêm component DS2 vs trùng `.btn`/`.ds-status`/`.glass-kpi`**: component glass mới chỉ định nghĩa lớp nền/viền/shadow; nút/chữ/status dùng class cũ. Không tạo semantic button mới.
3. **G1 cho mọi thứ vs readability**: bảng/form/ledger/POS dùng G3; KPI/chart dùng G2; chrome/modal dùng G1. Không blur trên dữ liệu nhạy đọc.
4. **Style shell qua `layout.js` vs không đụng JS**: ưu tiên selector CSS hiện hữu trong `glass-system.css`; chỉ sửa markup nếu bắt buộc và phải giữ id/data attribute.
5. **Driver primary màu vàng vs navy admin**: giữ `.ds-btn--primary` nền vàng ở Driver Portal; navy chỉ áp admin `.btn-primary`.
6. **Hash-lock JS vs thêm class trong view**: class được thêm ở wrapper/markup, không đụa file JS bị hash-lock. Nếu test hash đỏ, dừng phase.
7. **`{{DELIVERY_DATA}}` vs visual test mock**: route/JS injection giữ nguyên trong production; Playwright intercept chỉ thay response trong browser test, không sửa view.
8. **8 viewport/2 theme vs thời gian**: dùng shared visual spec + route tiêu biểu; ảnh lưu thẳng `design-system-2.0/`, baseline 1.1 không ghi đè.
9. **Full Jest fixture DB lỗi sẵn vs không sửa logic**: ghi rõ lỗi fixture `delivery_status`/`order_debts` trong report; không đổi schema/migration để ép suite xanh.
10. **Không deploy**: mọi commit chỉ local trên branch glass; final review không kéo theo push/deploy.

## Prompt cần sửa nếu test đỏ

| Triệu chứng | Prompt cần mở lại | Hành động |
|---|---|---|
| Token đổi làm contrast đỏ | `PHASE2_TOKENS_PROMPT.md` | Trả giá trị màu cũ, chỉ giữ alias version |
| Component trùng class cũ | `PHASE3_LIBRARY_PROMPT.md` | Gộp vào `.btn`/`.ds-status`/`.glass-kpi` |
| Dashboard overflow | `PHASE4_LAYOUT_DASHBOARD_PROMPT.md` | Kiểm tra shell 500/720/1120 và bottom nav spacing |
| Hash wave3/4 đỏ | `PHASE5_POS_INVENTORY_KEG_DEBT_PROMPT.md` | Dừng, revert diff JS nghiệp vụ |
| Hash wave6 đỏ | `PHASE6_CUSTOMER_REPORT_PAYMENT_PURCHASE_PROMPT.md` | Dừng, revert diff JS lương/promo |
| `{{DELIVERY_DATA}}` mất | `PHASE7_DELIVERY_DRIVER_PROMPT.md` | Khôi phục placeholder trước khi test tiếp |
| 375/430/1366/1920 tràn ngang | `PHASE8_THEME_RESPONSIVE_PROMPT.md` | Tạo prompt phụ sửa selector cụ thể, lặp RED→GREEN |
| Lint UI hoặc full Jest đỏ không rõ nguyên nhân | `PHASE9_REGRESSION_VISUAL_PROMPT.md` | Ghi evidence, dừng checkpoint, không sửa logic nghiệp vụ |
