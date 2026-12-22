# PHASE2_TOKENS_PROMPT — Glass Design Tokens 2.0

## Nhiệm vụ

Bổ sung alias/glass token 2.0 và nâng `public/css/glass-system.css` lên phiên bản 2.0.0. Không đổi giá trị token nghiệp vụ 1.1.

## File thực tế

- `public/css/tokens.css`: giữ nguyên `--accent`, `--brand-primary`, `--brand-accent`, palette, font, spacing. Bổ sung `--ds-version: "2.0.0"`, `--glass-border-strong`, `--glass-highlight-soft`, `--glass-shadow-lifted`, `--glass-bg-page`, `--glass-tint-g3`.
- `public/css/glass-system.css`: đổi `--glass-version` từ `"1.0.0"` sang `"2.0.0"`; giữ G1 `.glass-surface`, G2 `.glass-surface--soft`, G3 `.glass-surface--solid`; giữ fallback `@supports` hiện hữu; dùng token mới cho modal/dropdown/drawer/toast/chart shell.
- `docs/design-system/CHANGELOG.md`: mục `2.0.0` giải thích alias mới và cam kết token cũ không đổi.
- `tests/design_system.test.js`, `tests/theme_contrast.test.js`, `tests/glass_system.test.js`: cập nhật kỳ vọng bản 2.0.0 và khoá token mới.

## Rào chắn

- Chỉ thêm alias; không đổi hex cũ, không đổi text color, promo, on-brand, accent đã bị test khoá.
- Không hardcode hex mới trong CSS/view/JS.
- Không dùng `!important` để đè token cũ.
- Contrast AA light/dark phải giữ nguyên.

## TDD

1. Viết test kỳ vọng `--ds-version: "2.0.0"` và `--glass-version: "2.0.0"`; chạy để thấy fail.
2. Thêm token/glass rules tối thiểu; chạy lại đến xanh.
3. Chạy:

```powershell
npm run lint:ui
npx jest --config jest.worktree.config.json --runTestsByPath tests/design_system.test.js tests/theme_contrast.test.js tests/glass_system.test.js --coverage=false --forceExit --watchman=false
```

## Done

Version 2.0.0 được test khoá; `:root[data-theme="dark"]` và light đều có token mới hợp lệ; `git diff --check` sạch; changelog cập nhật.
