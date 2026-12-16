# Bố cục

- Header cố định, cao `--header-height` (52px) cộng `safe-area-inset-top`.
- Nội dung nằm trong `.app-body` hoặc `.page-content`.
- Bottom nav 5 mục: Home, KH, Bán, Kho, Báo cáo. Không nhét thêm mục thứ 6 vào thanh này; mục phụ để trong header.
- Một cột trên điện thoại. Từ 1024px, vùng nội dung tối đa 1120px, căn giữa.
- Modal và sheet giữ hẹp (tối đa khoảng 500px), không kéo sát hai mép màn desktop.
- Trang giao hàng admin (`views/delivery.html`) là layout riêng (bản đồ). Vẫn dùng token, không copy bộ màu tím cũ.
