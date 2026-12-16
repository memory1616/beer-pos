# Màu

## Sáng

| Token | Giá trị | Việc |
|---|---|---|
| `--brand-primary` | `#123252` | Nút, chữ trắng |
| `--brand-accent` | `#8A5A10` | Chữ vàng trên nền sáng |
| `--brand-accent-fill` | `#C4922E` | Nền badge, chữ `--on-brand-accent` |
| `--bg-primary` | `#F7F5F2` | Nền trang |
| `--text-primary` | `#1F1D1A` | Chữ chính |

## Tối

| Token | Giá trị | Việc |
|---|---|---|
| `--brand-primary` | `#3D6AAB` | Nút, chữ trắng |
| `--brand-accent` | `#F2A93B` | Chữ vàng trên nền tối |
| `--brand-accent-fill` | `#E2A33A` | Nền badge |
| `--bg-primary` | `#141413` | Nền trang |
| `--text-primary` | `#EDEAE4` | Chữ chính |

`--accent` vẫn là hổ phách (link, focus, nav đang chọn). Nút `.btn` dùng `--brand-primary`, không dùng `--accent`.

Ngưỡng: chữ thường ≥ 4.5:1, thành phần UI ≥ 3:1. Khóa bằng `tests/design_system.test.js` và `tests/theme_contrast.test.js`.
