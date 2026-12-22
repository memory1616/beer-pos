# VISUAL REFERENCE VALIDATION

Ngày: 2026-12-22

## Trạng thái reference

Yêu cầu gốc nói "dùng ảnh reference đã tải lên làm cảm hứng chính". Trong cuộc hội thoại hiện tại, **không có nội dung file ảnh nào được đính kèm** để tôi truy cập trực tiếp. Tôi đã tìm trong workspace:

- Không có file tên `*reference*` liên quan đến glassmorphism (chỉ có `scripts/audit/reference-scan.js`, `docs/audit/js-reference-map.json` — không phải ảnh thiết kế).
- Không có file tên `*glass*`.

Do đó, bước validate này dùng **mô tả bắt buộc trong prompt** làm tiêu chí thay thế, và đánh dấu rõ hạn chế.

## Tiêu chí đối chiếu từ mô tả

| Đặc điểm yêu cầu | Trạng thái trongimplementation | Bằng chứng |
|---|---|---|
| Frosted glass surfaces | Đạt | `.glass-surface` dùng `backdrop-filter: blur(16px) saturate(140%)` |
| Semi-transparent backgrounds | Đạt | `color-mix(... var(--bg-card) 62% ..., transparent)` |
| Subtle backdrop blur | Đạt | G1 16px, G2 8px, G3 0 |
| Soft translucent borders | Đạt | `1px solid var(--border)` + inner highlight |
| Layered depth and lighting | Đạt | `var(--shadow-md)` + inner border light |
| Light blue and white gradient backgrounds | Đạt | `.glass-page` radial gradient `--info-dim` + `--accent-dim` trên `--bg-primary` |
| Soft shadows | Đạt | shadow token |
| Rounded cards/panels | Đạt | `var(--radius-xl)` |
| Modern typography | Đạt | Be Vietnam Pro (đã xác minh computed font trong Playwright) |
| Premium SaaS visual language | Đạt mức nền tảng | Dashboard/POS shell + demo component |
| POS/table/data entry ít blur, contrast cao | Đạt | G3 solid cho POS, `glass-data-table` nền `var(--bg-card)` |

## Canvas UX Pilot

- Page: [Beer POS Pro design page](https://uxpilot.ai/a/ui-design?page=7n9bhnuAvNpFMyfQSOnN)
- Spec 1440: `Beer POS — Glass Dashboard Specification`
- Validation 390: `Beer POS — Glass Dashboard UI 390`
- `read kind=checks`: 0 issue ở cả hai (renderer static, nên chỉ chạy check không cần browser).

## Browser validation thực tế

- Design system demo: 1440px + 390px, dark/light (đã click công tắc theme).
- Playwright glass check pass; computed font Be Vietnam Pro, radius khác 0, không overflow ngang.
- Ảnh lưu tại `audit/ui-ux/screenshots/glassmorphism/glass-design-system-1440-dark.png`.

## Hạn chế

Chưa thể khẳng định "khớp ảnh reference" theo nghĩa pixel-by-pixel. Khi用户提供 ảnh, cần:

1. Đặt ảnh vào workspace (ví dụ `audit/ui-ux/reference/glass-reference.png`).
2. Cập nhật bảng đối chiếu này với nhận xét cụ thể về bố cục, độ mờ, gradient, bo góc.
3. Chỉnh `--glass-tint-*`, blur, gradient nếu reference yêu cầu mức khác, nhưng không phá AA/G3.
