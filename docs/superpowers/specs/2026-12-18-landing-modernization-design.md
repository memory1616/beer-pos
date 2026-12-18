# Landing biatuoitayninh.store — bản thiết kế đã duyệt

Ngày: 2026-12-18

## Ý định

Làm mới landing `biatuoitayninh.store` từ bố cục dài, lặp nội dung thành một trang bán hàng hiện đại hơn. Khách mục tiêu là chủ quán nhậu/quán bia tại Tây Ninh. Quyết định đã xác nhận với người dùng:

- Khách vào trang sẽ **xem sản phẩm trước**, sau đó mới chốt qua Zalo hoặc hotline.
- Hướng thị giác: **bia thủ công hiện đại**, nền đen/than đậm, điểm nhấn vàng hổ phách, ảnh kho và xe thật, có cảm giác premium nhưng vẫn gần với ngành bia tươi địa phương.
- Triển khai: giữ tài khoản UX Pilot free, tự dựng lại bằng HTML/CSS hiện có của repo. Không nâng cấp UX Pilot.

## Nguồn thiết kế

- UX Pilot page: https://uxpilot.ai/a/ui-design?page=7n9bhnuAvNpFMyfQSOnN
- Màn hình: `Bia Tuoi Tay Ninh - Landing`, designId `1a3ae573-84c2-48f2-9476-fc4309420462`
- Ảnh thiết kế gốc: https://storage.googleapis.com/uxpilot-auth.appspot.com/screenshots/783a4e3eba-724933ba86ba05d48b11.png
- Bản sao local: `audit/ui-ux/screenshots/uxpilot-landing-design.png`
- Kích thước frame: 1440×4404 px
- Chi phí: UX Pilot báo `creditsUsed: 0`, `creditsCharged: 0`.

## Cấu trúc đã duyệt

1. **Navigation dính đầu trang** với logo, liên kết ngắn và nút Zalo nổi bật.
2. **Hero** với thông điệp “Bia tươi Tây Ninh — xem sản phẩm trước, chốt báo giá sau”, ảnh bia vàng/bia đen, ba chip bằng chứng: kho Tây Ninh, giao từ 100 lít, thưởng hàng tháng.
3. **Sản phẩm nổi bật** là khu vực trung tâm: bia vàng, bia đen, bom inox 1L, chai PET 900ml, kèm lời mời nhận báo giá qua Zalo ngay dưới grid.
4. **Vì sao chọn Tây Ninh Bia Tươi**: ba thẻ ngắn — kho và đội xe tại Tây Ninh, giao từ 100 lít, tư vấn/báo giá qua Zalo.
5. **Chính sách**: thưởng sản lượng hàng tháng và hỗ trợ/hàm ý thay mới hộp đèn hàng năm. Không tự bịa mức thưởng hay điều kiện cụ thể.
6. **Quy trình hợp tác 5 bước**.
7. **Khu vực phục vụ**: Tây Ninh, Bình Dương, TP. Hồ Chí Minh, khu vực khác cần liên hệ.
8. **CTA cuối** với Zalo và hotline `0974 012 652`.

## Nguyên tắc nội dung

- Giữ nguyên thông tin kinh doanh đã có: kho tại Tây Ninh, giao từ 100 lít, thưởng sản lượng hàng tháng, hỗ trợ hộp đèn hàng năm, sản phẩm bia vàng/bia đen/bia PET 800ml, hotline và Zalo `0974 012 652`.
- Không tự tạo mức thưởng, phần trăm, giá bia hoặc cam kết “miễn phí”.
- Không kinh doanh chai PET 900ml nữa: bỏ sản phẩm này khỏi card, structured data và mọi nội dung landing; chỉ dùng ảnh `Chai pet 800ml.JPG` cho sản phẩm Bia PET 800ml đang bán.
- Ưu tiên ảnh thật đang có trong `public/landing-assets/`. Ảnh do UX Pilot tạo chỉ là minh họa và không đưa vào sản phẩm. Dùng ảnh có tên mô tả rõ (`Bia Bom Vàng`, `Bia Bom Đen`, `Hộp đèn mẫu mới`, `Móc Kup treo tường`, `Logo.png`); bỏ qua ảnh `IMG_*`/UUID không rõ nội dung. Ảnh mới nén WebP có content-hash qua `scripts/gen-landing-real-images.js`.
- Giữ SEO, structured data, canonical, Open Graph, sitemap và các script hiện có trừ khi kế hoạch triển khai ghi rõ thay đổi.

## Quyết định kỹ thuật được phép

- Tiếp tục dùng Express, HTML tĩnh trong `public/landing.html`, CSS trong `public/css/landing.css`, JS thuần.
- Giữ bộ token màu vàng–đen riêng của landing nếu nó phục vụ nhận diện bia tươi; không áp cơ chế nút navy của app vào landing.
- Không thêm framework, Tailwind CDN hay tài nguyên bên thứ ba.
- Không đổi logic đơn hàng, kho, vỏ, công nợ, đăng nhập, đồng bộ, service worker.

## Kiểm tra bắt buộc trước khi hoàn tất

- `npm run lint:ui`.
- `npx jest tests/landing-optimization.test.js --coverage=false --forceExit --watchman=false` và cập nhật test nếu thứ tự section/neoteric copy thay đổi nhưng vẫn giữ ý nghĩa.
- Mở landing local qua `node scripts/ops/preview-landing.js`, soát ở 390px và 1440px, cả sáng và tối nếu màn có theme.
- Kiểm tra chữ cắt, tràn ngang, nút chồng, số hotline dễ đọc, focus thấy rõ, touch target tối thiểu 44px.
- Lưu ảnh audit vào `audit/ui-ux/screenshots/`, không đưa số điện thoại khách, công nợ hay tên khách thật vào ảnh.
