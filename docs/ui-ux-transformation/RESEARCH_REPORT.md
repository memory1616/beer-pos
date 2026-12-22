# RESEARCH REPORT — UI/UX Transformation

Ngày: 2026-12-22  
Repo: `D:\Beer` (nhánh `feat/ui-ux-glassmorphism`, tách từ `main @ 6bc7ba4`)

## 1. Phương pháp

Tôi đã tìm và đối chiếu các nguồn sơ cấp/cập nhật, sau đó lọc theo tiêu chí: áp dụng được cho Express + HTML/CSS/JS thuần, không bắt thêm framework, không xung đột với Design System 1.1 hiện có, không làm tăng rủi ro nghiệp vụ. Không cài đặt thư viện hay skill bổ sung.

## 2. Nguồn được chọn

| Nguồn | Chất lượng | Cập nhật | Tương thích | Ứng dụng | Hạn chế / rủi ro |
|---|---|---|---|---|---|
| [Anthropic — frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md) | Cao | Đang duy trì; có PR thảo luận riêng cho existing design system | Cao nếu đọc theo hướng "tôn trọng token có sẵn" | Định hướng có tính quyết đoán, tránh giao diện generic | Bản gốc khuyến khích "đổi palette" — phải chặn bằng rule repo |
| [PR #2262 — scope cho existing product](https://github.com/anthropics/skills/pull/2262) | Trung bình (PR mở) | 2026-11 | Cao | Nhắc rằng token/component/copy đã duyệt là "câu trả lời cố định" | Chưa merge; chỉ dùng làm nguyên tắc, không coi là chuẩn |
| [Google Labs DESIGN.md spec](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md) | Cao | Alpha, release 0.5.0 tháng 12/2026 | Trung bình | Tham chiếu cấu trúc mô tả design system cho agent | Alpha; không cài CLI, chỉ mượn ý tưởng tài liệu |
| [W3C DTCG Design Tokens 2025.10](https://www.w3.org/community/design-tokens/2025/10/28/design-tokens-specification-reaches-first-stable-version/) | Rất cao | Ổn định từ 2025 | Cao | Nguyên tắc một nguồn token, alias, theming | Repo dùng CSS vars, không cần chuyển sang JSON ngay |
| [WCAG 2.2](https://www.w3.org/TR/WCAG22/) | Rất cao | W3C Recommendation 2024; hướng dẫn cập nhật 2026 | Rất cao | AA 4.5:1, target 24px AA / 44px AAA | Không thay thế kiểm tra bằng người dùng thật |
| [WAI-ARIA APG Patterns](https://www.w3.org/WAI/ARIA/apg/patterns/) | Rất cao | Đang duy trì | Rất cao | Modal, tabs, dialog, table — đúng pattern bàn phím | Dùng khi sửa component, không áp đặt lên logic cũ |
| [MDN backdrop-filter](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/backdrop-filter) | Rất cao | 2026-11 | Rất cao | Làm glass có chủ đích: cần nền trong suốt, tạo stacking context | GPU tốn kém; glass-trong-glass không blur như mong đợi |
| [css.dev backdrop-filter](https://css.dev/properties/backdrop-filter) | Cao | 2026-12 | Rất cao | `prefers-reduced-transparency`, `@supports`, prefix Safari | Nguồn thứ cấp; đối chiếu với MDN |
| [web.dev — backdrop-filter](https://web.dev/articles/backdrop-filter) | Cao | 2019 nhưng còn đúng | Cao | Fallback `@supports not (...)` | Cũ; dùng bổ trợ, không làm nguồn chính |
| [Playwright Accessibility Testing](https://playwright.dev/docs/accessibility-testing) | Rất cao | Đang duy trì | Rất cao | axe scan + thao tác trước khi scan state | Không thay manual assessment |
| [Playwright Visual Comparisons](https://playwright.dev/docs/test-snapshots) | Rất cao | Đang duy trì | Cao | 390/1440, sáng/tối, baseline riêng theo OS | Screenshot khác nhau giữa máy; không dùng làm test contrat duy nhất |
| [awesome-design-systems](https://github.com/klaufel/awesome-design-systems) | Trung bình | Danh sách tổng hợp | Thấp với repo này | Chỉ tham khảodanh mục component | Không cài headless React library vào repo thuần |

## 3. Nguồn loại / không dùng

- **React Best Practices / React design system list** ([React design systems](https://github.com/jbranchaud/awesome-react-design-systems), [headless components](https://github.com/jxom/awesome-react-headless-components)): repo hiện **không phải React**; chỉ giữ nguyên tắc "semantic HTML, focus management, APG" chứ không kéo thư viện.
- **UI UX Pro Max**: không tìm thấy nguồn chính thức đủ tin cậy để trích dẫn; không dùng.
- **GitHub Skills / Anthropic Skills dạng cài đặt**: không cài thêm; skill hiện có trong workspace đã đủ cho quy trình.
- **Glassmorphism blog/template tổng hợp**: phần lớn là copy pattern ảnh kém tương phản; chỉ giữ các nguyên tắc đã đối chiếu qua MDN/css.dev/web.dev.

## 4. Quyết định thực tế cho Beer POS Pro

1. Giữ `tokens.css` là nguồn sự thật; glass layer mới chỉ dùng `var(--…)` và `color-mix()` theo token.
2. Dùng ba mức cường độ: G1 Ambient (nav/hero/modal), G2 Soft (KPI/card), G3 Solid (POS/bảng/form/delivery).
3. Bắt buộc `@supports`, `prefers-reduced-transparency`, `prefers-reduced-motion`; fallback là nền đặc.
4. Không blur vùng có số tiền, bảng, input; ưu tiên đọc và tốc độ thao tác.
5. Kiểm chứng bằng Jest token/rollout + Playwright 390/1440 + axe khi có thể.

## 5. Hạn chế của lần nghiên cứu này

- Ảnh reference được nhắc trong yêu cầu nhưng **không đính kèm nội dung trong cuộc hội thoại này**. Tôi đã dùng mô tả bắt buộc (xanh trắng, kính mờ, border trong suốt, soft shadow) và trang UX Pilot hiện có để validate định hướng. Khi có file ảnh, bước `VISUAL_REFERENCE_VALIDATION.md` cần được cập nhật đối chiếu trực tiếp.
- UX Pilot chỉ tạo canvas spec (miễn phí, không tiêu credit); không dùng AI design agent vì cần phê duyệt chi phí riêng.

## 6. Bổ sung từ Research UI sources

Một báo cáo nghiên cứu độc lập khác hoàn tất sau phần trên và bổ sung các điểm sau:

- NN/g khuyến cáo không dùng glassmorphism diện rộng cho dữ liệu dày/tài xế ngoài trời do nguy cơ sai tương phản và tăng tải nhận thức. Điều này **không đảo ngược** yêu cầu bắt buộc của người dùng, mà củng cố quyết định dùng G3 Solid cho POS/bảng/form.
- Container queries của MDN nên dùng cho component tái dùng (KPI, bảng); media query vẫn là chuẩn cho shell 500/720/1120.
- Kiến trúc token 3 lớp option → semantic → component (Fowler/Figma) phù hợp để mở rộng mà không đổi primitive.
- Mẫu bảng SaaS: mật độ hàng 36–56px, số căn phải + `tabular-nums`, header cố định, 4 trạng thái empty.
- GitHub Skills không liên quan UI; không cài thêm skill vì quy tự dự án đã đủ.

Checklist bổ sung: axe baseline → sửa contrast/focus/label → density & empty states → container queries → token hoá phần lặp. Giữ như checklist Wave 2+, không thay đổi thiết kế glass đã được yêu cầu.
