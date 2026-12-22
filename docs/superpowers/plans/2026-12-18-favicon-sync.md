# Favicon Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Đồng bộ mọi khai báo favicon của admin, giao hàng, Driver Portal, landing và HTML do server sinh về `/icons/icon-192.png`.

**Architecture:** Giữ nguyên stack Express + HTML thuần. Sửa trực tiếp các thẻ `rel="icon"` và route `/favicon.ico`; thêm một test quét nguồn để ngăn tái diễn ba đường dẫn favicon. Không tạo helper runtime vì đây là thay đổi tài sản tĩnh, và HTML template string không dùng chung partial.

**Tech Stack:** Node.js, Express, Jest, HTML thuần.

**Spec:** `docs/superpowers/specs/2026-12-18-favicon-sync-design.md`

## Global Constraints

- Không thêm framework, Tailwind CDN hay chuyển màn hình sang React.
- Không đổi nội dung file PNG, manifest, service worker, API, schema, auth hay đồng bộ offline.
- Không deploy, không đọc `.env`, không dùng dữ liệu khách thật.
- Favicon nguồn duy nhất: `/icons/icon-192.png`.
- Giữ `apple-touch-icon`, PWA icon và file icon cũ vì service worker/tham chiếu khác còn dùng.

## Review Focus

- View HTML admin/giao hàng/driver còn sót `href="/icon-192.png"` hoặc `href="/icons/favicon-32.png"` → test quét mọi file `views/**/*.html`.
- HTML sinh động trong `routes/` và `middleware/` còn favicon cũ → test quét template string.
- Landing page và `install.html` là entrypoint công khai nhưng nằm ngoài `views/` thông thường → test quét đúng đường dẫn.
- `/favicon.ico` vẫn trỏ asset root cũ → test đọc route và kiểm tra `sendFile`.
- Test chỉ kiểm tra "có tồn tại thẻ icon", không kiểm tra "chỉ có một giá trị" → test phải assert tập giá trị bằng đúng một phần tử.

---

### Task 1: Regression test cho favicon nguồn duy nhất

**Files:**
- Create: `tests/favicon_sync.test.js`
- Test: `tests/favicon_sync.test.js`

**Interfaces:**
- Consumes: Cây nguồn hiện có; không cần API mới.
- Produces: Hàm kiểm tra nguồn dùng bởi bước verify của Task 2; không export sang sản phẩm.

- [ ] **Step 1: Write the failing test**

Tạo `tests/favicon_sync.test.js` với các assertion:
- Liệt kê đệ quy `views/**/*.html`; với mỗi file, lấy tất cả `href` của `<link rel="icon"...>` bằng regex chấp nhận thuộc tính đó ở bất kỳ vị trí nào; assert mảng href bằng `['/icons/icon-192.png']`.
- Đọc `routes/products.js`, `routes/expenses.js`, `middleware/permissions.js`, `public/landing.html`; lấy mọi href `rel="icon"` (kể cả template string có escape `\'`); assert mảng href tương ứng bằng `['/icons/icon-192.png']` với các file có thẻ icon, và không có thẻ icon nào khác.
- Đọc `src/http/appMiddleware.js`; assert đoạn route `app.get('/favicon.ico'` chứa `res.sendFile(path.join(PUBLIC, 'icons', 'icon-192.png'))`.
- Assert file `public/icons/icon-192.png` tồn tại.

- [ ] **Step 2: Run test to verify it fails**

Chạy `npx jest tests/favicon_sync.test.js --coverage=false --forceExit --watchman=false`. Kỳ vọng FAIL do các href cũ `/icon-192.png`, `/icons/favicon-32.png` và route `/favicon.ico` trỏ root icon.

- [ ] **Step 3: Implement minimal source changes to make the test pass**

Thay mọi href `rel="icon"` trong `views/**/*.html`, `routes/products.js`, `routes/expenses.js`, `middleware/permissions.js` (nếu có), và `public/landing.html` thành `/icons/icon-192.png`. Trong `src/http/appMiddleware.js`, đổi route `/favicon.ico` thành `path.join(PUBLIC, 'icons', 'icon-192.png')`. Giữ nguyên các nội dung khác.

- [ ] **Step 4: Run test to verify it passes**

Chạy `npx jest tests/favicon_sync.test.js tests/pwa-ios.test.js tests/brand_logo.test.js --coverage=false --forceExit --watchman=false`. Kỳ vọng PASS, với thông báo `Force exiting Jest` được phép.

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/specs/2026-12-18-favicon-sync-design.md tests/favicon_sync.test.js views routes middleware public/landing.html src/http/appMiddleware.js
git commit -m "feat(ui): dong bo favicon tat ca trang"
```

### Task 2: Kiểm tra chất lượng và giao tiếp kết quả

**Files:**
- Modify: không có
- Test: lệnh kiểm tra

**Interfaces:**
- Consumes: Cam kết từ Task 1.
- Produces: Báo cáo kết quả kiểm tra trong câu trả lời cuối.

- [ ] **Step 1: Verify repo UI lint and diff**

Chạy `npm run lint:ui` và `git diff --check`. Kỳ vọng cả hai exit code 0. Nếu lint báo lỗi cũ không liên quan, ghi rõ và không tự ý sửa ngoài phạm vi.

- [ ] **Step 2: Run focused and adjacent tests**

Chạy `npx jest tests/favicon_sync.test.js tests/pwa-ios.test.js tests/brand_logo.test.js --coverage=false --forceExit --watchman=false`. Kỳ vọng PASS.

- [ ] **Step 3: Report**

Báo cáo số file/view đã chuyển sang nguồn favicon mới, kết quả test/lint, và nêu rõ không đổi nội dung ảnh hay PWA icons.
