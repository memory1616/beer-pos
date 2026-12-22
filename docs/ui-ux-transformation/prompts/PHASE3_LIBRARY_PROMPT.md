# PHASE3_LIBRARY_PROMPT — Shared Glass Component Library

## Nhiệm vụ

Chuẩn hóa component dùng chung DS2 trong `public/css/glass-system.css` và cập nhật demo `public/design-system/index.html`. Không tạo file CSS màn hình mới, không tạo React component.

## Component bắt buộc

`.glass-card`, `.glass-kpi-card`, `.glass-sidebar`, `.glass-nav`, `.glass-modal`, `.glass-dropdown`, `.glass-table`, `.glass-form`, `.glass-tabs`, `.glass-chart`, `.glass-status`, `.glass-toast`, `.glass-drawer`.

## Quy ước

- G1 cho `.glass-sidebar`, `.glass-nav`, `.glass-modal`; G2 cho `.glass-kpi-card`, `.glass-chart`; G3 cho `.glass-table`, `.glass-form`, `.glass-drawer`.
- Tái dùng `.btn`, `.ds-status`, `.ds-kpi`, `.glass-kpi` thay vì tạo class trùng nghĩa. Mọi màu/radius/shadow/tint dùng `var(--…)` từ `public/css/tokens.css`.
- Demo `public/design-system/index.html` giữ route, thêm sample cho từng component với số giả rõ ràng; không dùng tên khách, SĐT, công nợ thật.
- Test mới `tests/glass_components.test.js` kiểm tra định nghĩa 13 class, thứ tự nạp CSS (`glass-system.css` sau `design-system.css`), và sample demo.

## File liên quan

`public/css/design-system.css`, `public/css/glass-system.css`, `public/design-system/index.html`, `tests/glass_components.test.js`, `tests/design_system.test.js`.

## TDD và verify

```powershell
npx jest --config jest.worktree.config.json --runTestsByPath tests/glass_components.test.js --coverage=false --forceExit --watchman=false
npm run lint:ui
npx playwright test tests/visual/glass.visual.js --config=playwright.reuse.config.js
```

## Done

13 component có rule riêng trong glass layer, demo hiển thị đủ mẫu, test xanh, ảnh demo 390/1440 sáng/tối lưu trong `audit/ui-ux/screenshots/design-system-2.0/`.
