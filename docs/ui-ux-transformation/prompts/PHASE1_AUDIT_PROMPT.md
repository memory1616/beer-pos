# PHASE1_AUDIT_PROMPT — Current state audit

## Nhiệm vụ

Audit hiện trạng trước khi đổi CSS. Chỉ đọc/tổng hợp; không sửa production code. Output `docs/ui-ux-transformation/DS2_AUDIT.md`.

## Nguồn thực tế bắt buộc

- Git history `8c26a79..4b2dcb5` để phân biệt wave 1–8 đã làm và gap DS2.
- `routes/`, `views/*.html`, `views/driver/*`, `public/js/layout.js`: lập bảng route → view → CSS layer → component class → rủi ro nghiệp vụ.
- `public/css/glass-system.css`: kiểm tra `--glass-version`, G1/G2/G3, selector hiện hữu.
- `public/css/tokens.css`, `public/css/design-system.css`: kiểm tra `--ds-version`, token 1.1, shell 500/720/1120.
- Ảnh `audit/ui-ux/screenshots/design-system-1.1/` và `audit/ui-ux/screenshots/wave2-*` đến `wave7-*`: so sánh trực quan.
- `tests/glass_system.test.js`, `tests/glass_rollout.test.js`, `tests/wave3_glass.test.js` … `tests/wave7_glass.test.js`: xác định class đã bị khoá.

## Tiêu chí audit

- Đánh dấu component trùng/lặp, blur quá mức, thiếu hover/focus/disabled, chart, drawer/toast, responsive 375/430/1366/1920.
- Phân loại gap theo ưu tiên P0 (rủi ro readability/logic), P1 (component dùng chung), P2 (polish).
- Mỗi gap có file/selector cụ thể và đề xuất phase xử lý; không viết "cải thiện chung chung".
- Ghi rõ route nào không nên chạm JS vì hash-locked tests.

## Test/Lint mẫu

```powershell
npm run lint:ui
npx jest --config jest.worktree.config.json --runTestsByPath tests/glass_system.test.js tests/glass_rollout.test.js --coverage=false --forceExit --watchman=false
```

## Done

`DS2_AUDIT.md` có bảng route, danh sách gap có priority, và trích lệnh chạy kèm kết quả. Không file JS/CSS production nào thay đổi ở phase này.
