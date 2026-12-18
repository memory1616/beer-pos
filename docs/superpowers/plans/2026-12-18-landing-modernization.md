# Landing Modernization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Làm mới landing `biatuoitayninh.store` theo bản thiết kế đã duyệt, ưu tiên sản phẩm trước và giữ nguyên thông tin kinh doanh, SEO, hạ tầng Express/CSS/JS thuần.

**Architecture:** Chỉ sửa hai file chính của landing là `public/landing.html` và `public/css/landing.css`, tận dụng ảnh thật và script hiện có trong `public/landing-assets/`. Tổ chức lại thứ tự section, rút gọn nội dung lặp và tinh chỉnh hệ thống thị giác vàng–đen hiện có thay vì đổi stack hay đưa component của app admin vào landing.

**Tech Stack:** Express static HTML, CSS thuần mobile-first, JavaScript thuần, Jest regression tests, UX Pilot làm tài liệu tham khảo thiết kế.

**Spec:** `docs/superpowers/specs/2026-12-18-landing-modernization-design.md`

## Global Constraints

- Không đổi stack, không thêm React, framework, Tailwind CDN hay tài nguyên bên thứ ba.
- Không đổi logic đơn hàng, kho, vỏ, công nợ, đăng nhập, đồng bộ, service worker.
- Giữ hotline/Zalo `0974 012 652`, canonical, Open Graph, Twitter Card, JSON-LD, sitemap, robots.
- Không tự tạo mức thưởng, giá, phần trăm hoặc cam kết miễn phí.
- Không dùng tên thương hiệu bị cấm theo `tests/landing-optimization.test.js`.
- Touch target tối thiểu 44px, `:focus-visible` rõ, responsive 390px và 1440px.
- Chạy `npm run lint:ui` sau khi sửa UI.

## Review Focus

- Thứ tự ưu tiên sản phẩm: sản phẩm phải xuất hiện ngay sau hero và trước các section chính sách; test bằng cạnh `id`.
- Thông tin kinh doanh: 100 lít, kho Tây Ninh, thưởng tháng, hộp đèn, bốn sản phẩm, hotline/Zalo phải còn sau khi rút gọn copy; test bằng text assertions.
- Không bịa thêm điều kiện ưu đãi: test cấm mức thưởng mới và từ “miễn phí”.
- Liên kết nội bộ: mọi `href="#..."` phải trỏ tới id tồn tại; test hiện có phải tiếp tục đ_PASS.
- Ảnh và hiệu năng: ảnh dưới màn đầu vẫn `loading="lazy"`, hero vẫn preload/fetchpriority, mọi ảnh có `alt`; test hiện có phải tiếp tục đ_pass.
- Responsive và tương phản: kiểm tra trực quan 390px/1440px, sáng/tối, `npm run lint:ui` và Jest.

---

### Task 1: Cập nhật regression test cho bố cục products-first

**Files:**
- Modify: `tests/landing-optimization.test.js`

**Interfaces:**
- Consumes: cấu trúc HTML hiện tại trong `public/landing.html`, assertions cũ trong test.
- Produces: bộ test xác nhận thứ tự section mới và nội dung bắt buộc còn nguyên sau khi rút gọn.

- [ ] **Step 1: Thêm test thứ tự ưu tiên sản phẩm**

Trong describe `Homepage — 10 section theo Master Prompt`, thêm assertion: vị trí `id="san-pham"` nhỏ hơn vị trí `id="loi-the"`, `id="khuyen-mai"`, `id="hop-den"`, `id="quy-trinh"`, `id="hinh-anh"`.

- [ ] **Step 2: Thêm test giữ nội dung thiết kế đã duyệt**

Assertion bắt buộc: hero chứa cụm `xem sản phẩm trước` và `chốt báo giá sau`; khu vực sản phẩm chứa đúng bốn tên sản phẩm; phần chính sách vẫn có `Thưởng sản lượng hàng tháng` và `hộp đèn`; CTA cuối vẫn có Zalo và hotline.

- [ ] **Step 3: Chạy test để xác nhận trạng thái fail trước khi sửa HTML**

Run: `npx jest tests/landing-optimization.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL ở các assertion mới vì HTML chưa có copy/thứ tự mới.

- [ ] **Step 4: Commit test**

```powershell
git add tests/landing-optimization.test.js
git commit -m "test: define products-first landing layout"
```

### Task 2: Sắp xếp lại nội dung landing.html

**Files:**
- Modify: `public/landing.html`

**Interfaces:**
- Consumes: các section hiện có và tài sản trong `public/landing-assets/`.
- Produces: HTML với thứ tự nav → hero → sản phẩm → lợi thế → thưởng/hộp đèn → quy trình → khu vực → CTA → footer, kèm script cũ còn hoạt động.

- [ ] **Step 1: Cập nhật hero theo thông điệp đã duyệt**

Thay headline/hero-sub bằng cụm `Bia tươi Tây Ninh — xem sản phẩm trước, chốt báo giá sau`, giữ ba chip bằng chứng và hai CTA Zalo/gọi. Giữ ảnh kho/xe thật có preload và fetchpriority.

- [ ] **Step 2: Di chuyển section sản phẩm lên ngay sau hero**

Giữ nguyên bốn article sản phẩm, ảnh thật, video thực tế và bảng so sánh nếu nằm trong cùng khối; đảm bảo `id="san-pham"` đứng trước các id kia. Cập nhật liên kết nav/footer nếu cần.

- [ ] **Step 3: Rút gọn các section bị lặp**

Gộp thông điệp “kho Tây Ninh”, “giao từ 100L” và “đội xe” thành một section ba thẻ ngắn. Giữ section thưởng sản lượng và hộp đèn nhưng bỏ phần giải thích lặp; không thêm mức thưởng hay điều kiện mới. Giữ quy trình 5 bước, khu vực và CTA cuối.

- [ ] **Step 4: Giữ nguyên SEO và script**

Không sửa head SEO/JSON-LD trừ title/description nếu cần phản ánh thông điệp mới. Giữ nguyên script navbar, menu, reveal, counter 100L, video, chatbot; cập nhật id neo trong nav/footer cho khớp thứ tự mới.

- [ ] **Step 5: Chạy regression test**

Run: `npx jest tests/landing-optimization.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 6: Commit HTML**

```powershell
git add public/landing.html
git commit -m "feat: reorder landing around products"
```

### Task 3: Tinh chỉnh landing.css theo hướng premium craft beer

**Files:**
- Modify: `public/css/landing.css`

**Interfaces:**
- Consumes: class mới/giữ lại từ `public/landing.html`.
- Produces: giao diện dark charcoal + vàng hổ phách, grid sản phẩm nổi bật, thẻ bằng chứng gọn, responsive mobile-first.

- [ ] **Step 1: Tạo hệ thống thị giác thống nhất**

Giữ token vàng–đen hiện có; chuẩn hóa màu nền, viền, bo góc, khoảng cách và bóng thông qua token sẵn trong file. Không thêm hex mới trong view/JS.

- [ ] **Step 2: Nhấn mạnh khu sản phẩm**

Tăng nhịp grid sản phẩm trên desktop, đồng nhất thẻ sản phẩm, badge, chips và CTA “Nhận báo giá” ngay dưới grid. Đảm bảo ảnh sản phẩm dùng `object-fit: contain` để không cắt sai chủ thể.

- [ ] **Step 3: Đơn giản hóa hero và thẻ lợi thế**

Giảm tải trọng thị giác của badge xoay, dùng chip bằng chứng thẳng hàng; giữ phân cấp H1 rõ và CTA dễ thấy. Không làm mất responsive breakpoint hiện có.

- [ ] **Step 4: Chạy lint và Jest**

Run: `npm run lint:ui`
Expected: PASS, không có màu cấm.

Run: `npx jest tests/landing-optimization.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Commit CSS**

```powershell
git add public/css/landing.css
git commit -m "feat: refine landing visual system"
```

### Task 4: Kiểm tra trực quan và hoàn tất

**Files:**
- Create: `audit/ui-ux/screenshots/landing-modern-390.png`
- Create: `audit/ui-ux/screenshots/landing-modern-390-theme-lock.png` (proof: localStorage light bị override về dark)
- Create: `audit/ui-ux/screenshots/landing-modern-1440.png`
- Create: `audit/ui-ux/screenshots/landing-modern-1440-theme-lock.png` (proof: localStorage light bị override về dark)

**Interfaces:**
- Consumes: landing local qua `node scripts/ops/preview-landing.js`.
- Produces: ảnh audit và xác nhận không có lỗi cắt chữ/tràn ngang/chồng nút.

- [ ] **Step 1: Chạy preview server**

Run: `node scripts/ops/preview-landing.js 3998`
Expected: `Landing preview: http://127.0.0.1:3998/`.

- [ ] **Step 2: Soát 390px và 1440px, sáng và tối**

Mở `http://127.0.0.1:3998/` ở 390px và 1440px. Với theme có hỗ trợ sáng/tối, đổi `localStorage.theme` hoặc dùng UI chuyển theme nếu có. Lưu bốn ảnh vào thư mục audit theo tên ở trên.

- [ ] **Step 3: Kiểm tra danh mục lỗi thị giác**

Xác nhận: không chữ bị cắt, không tràn ngang, nút không chồng, số hotline dễ đọc, focus thấy rõ, touch target ≥44px, sản phẩm là nội dung chính sau hero.

- [ ] **Step 4: Chạy kiểm tra cuối**

Run: `npm run lint:ui`
Expected: PASS.

Run: `npx jest tests/landing-optimization.test.js tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Commit ảnh audit**

```powershell
git add audit/ui-ux/screenshots/landing-modern-390.png audit/ui-ux/screenshots/landing-modern-390-theme-lock.png audit/ui-ux/screenshots/landing-modern-1440.png audit/ui-ux/screenshots/landing-modern-1440-theme-lock.png
git commit -m "chore: add landing visual audit screenshots"
```
