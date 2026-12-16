# Tây Ninh Bia Tươi — Beer POS Design System 1.0.0

Nguồn chuẩn cho giao diện Beer POS Pro. App là HTML + CSS + JS, không phải React.

## Đọc theo thứ tự

1. [Nguyên tắc](DESIGN_PRINCIPLES.md)
2. [Thương hiệu](BRAND_IDENTITY.md)
3. [Token](DESIGN_TOKENS.md)
4. [Màu](COLOR_SYSTEM.md)
5. [Chữ](TYPOGRAPHY.md)
6. [Khoảng cách](SPACING.md)
7. [Component](COMPONENTS.md)
8. [Bố cục](LAYOUT_GUIDELINES.md)
9. [Responsive](RESPONSIVE_GUIDELINES.md)
10. [Trợ năng](ACCESSIBILITY.md)
11. [Chuyển động](ANIMATION_GUIDELINES.md)
12. [Checklist review](UI_REVIEW_CHECKLIST.md)
13. [Kiểm tra hình](VISUAL_TESTING.md)
14. [Skill](SKILL_REGISTRY.md)
15. [Nhật ký](CHANGELOG.md)

## File code

| Việc | File |
|---|---|
| Token | `public/css/tokens.css` |
| Shell và component cũ | `public/css/unified.css` |
| Lớp 1.0 (nút navy, số, shell rộng) | `public/css/design-system.css` |
| Cổng tài xế | `public/css/driver-system.css` |
| Mẫu xem | `public/design-system/index.html` |

`design-system.css` phải được link **sau** `unified.css` hoặc `driver-system.css`.

## Luật cho agent sau này

`.cursor/rules/design-system.mdc` luôn được nạp. Đừng tạo màu, nút, hoặc modal mới khi class trong tài liệu này đã có.
