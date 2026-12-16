# Token

File: `public/css/tokens.css`. Đổi giá trị ở đây, không hardcode trong màn hình.

## Bắt buộc dùng

`--brand-primary`, `--brand-primary-hover`, `--on-brand-primary`, `--brand-accent`, `--brand-accent-fill`, `--on-brand-accent`, `--surface-primary`, `--surface-secondary`, `--text-primary`, `--text-secondary`, `--border-default`, `--status-success`, `--status-warning`, `--status-danger`, `--status-info`.

## Giữ nguyên (đã có test tương phản)

`--accent` light `#B45309`, dark `#F2A93B`. `--text-primary`, `--text-secondary`, màu promo. Test: `tests/theme_contrast.test.js`.

## Không thêm

Cỡ chữ ngoài `--text-xs` … `--text-4xl`. Weight ngoài 400 / 500 / 600. Bước spacing ngoài lưới 4px (`--space-1` = 4px … `--space-10` = 64px).

Breakpoint ghi trong token: 375, 480, 768, 1024, 1366, 1440, 1920. Shell thực tế dùng 768 và 1024 trong `design-system.css`.
