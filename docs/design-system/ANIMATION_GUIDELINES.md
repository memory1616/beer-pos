# Chuyển động

- Không gắn `transition` lên selector `*`. Điều này đã được gỡ khỏi `unified.css` vì làm mọi ô chữ repaint.
- Thời lượng: `--duration-fast` 150ms (nhấn), `--duration-normal` 200ms (menu), `--duration-slow` 320ms (xuất hiện).
- Ease: `--ease-out`.
- Không glow, không pulse trên nút chính.
- Tôn trọng `prefers-reduced-motion`.
