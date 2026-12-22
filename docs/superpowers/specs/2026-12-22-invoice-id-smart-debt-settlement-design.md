# Thiết kế ngắn: Gạch nợ theo ID hóa đơn trong nội dung chuyển khoản

Ngày: 2026-12-22

## Intent
Khi khách chuyển khoản và ghi ID hóa đơn vào nội dung, BeerPOS cần dùng ID đó để xác định đúng hóa đơn và gạch đúng đơn đó, thay vì phân bổ tiền theo thứ tự cũ nhất. Mã khách `KHxxxx` vẫn được giữ làm lớp kiểm tra chéo.

## Goals
- Trích mã hóa đơn dạng `HD<id>` từ nội dung/mô tả giao dịch Sepay.
- Ưu tiên đối chiếu `HD<id>` với `sales.id` và `order_debts.sale_id`.
- Gạch thẳng hóa đơn được chỉ định; chỉ dùng FIFO cho phần tiền vượt hoặc khi không có mã hóa đơn hợp lệ.
- Giữ khớp `KHxxxx` như hiện tại và kiểm tra nó phải trùng khách của hóa đơn.
- Ghi rõ `match_method`, `match_confidence` và lý do nếu chuyển về duyệt tay.

## Non-goals
- Không tự đọc tin nhắn hoặc ảnh chứng từ trên Zalo; luồng này chỉ xử lý nội dung mà Sepay gửi qua webhook/API.
- Không bỏ mã khách `KHxxxx`, không đổi số tài khoản, QR ngân hàng hoặc cấu hình thanh toán hiện có.
- Không đổi schema/base thanh toán tay, sổ cái công nợ, API bán hàng hay logic service worker.
- Không tự gạch thêm vào hóa đơn đã trả xong; nếu khách vẫn chuyển lần 2, tiền được ghi CREDIT cho khách (số dư âm) như quy tắc hiện tại của Sepay, nhưng `order_debts` và `sales.payment_status` của hóa đơn đó không đổi.
- Không tự gạch khi mã hóa đơn không tồn tại, thuộc khách khác hoặc mâu thuẫn với mã khách.

## Constraints
- ID hóa đơn là `sales.id`, liên kết khách qua `sales.customer_id`; nợ theo đơn nằm ở `order_debts` với `sale_id` và `remaining_amount`.
- Hiện `public/js/sales-invoice.js` chèn cả `{invoice_id}` và `KHxxxx` vào QR; `public/js/debts.js` lại chèn `customerId` vào `{invoice_id}`.
- `DebtSepayService.smartMatchCustomer` đang ưu tiên `KHxxxx`, rồi số tài khoản, tên, số tiền; `allocateToOrders` đang phân bổ FIFO.
- Mọi bút toán vẫn phải đi qua transaction/service hiện có và giữ idempotent theo giao dịch Sepay.
- Không đọc secret hay `.env`; không deploy trong phạm vi này.

## Approaches considered
1. **Giữ `KHxxxx`, thêm `HD<id>` và gạch đúng đơn (chosen).** Dùng ID hóa đơn làm khóa chỉ định đơn, mã khách làm kiểm tra chéo. Sửa ít nhất, tương thích QR cũ và giảm rủi ro gạch nhầm.
2. **Chỉ dùng ID hóa đơn, bỏ `KHxxxx`.** Nội dung ngắn hơn nhưng mất dự phòng, làm hỏng QR/cấu hình cũ và không kiểm tra được chéo khách.
3. **Đọc ID từ Zalo/ảnh chuyển khoản.** Cần connector/OCR hoặc xác nhận thủ công; lớn hơn nhiều và nằm ngoài khả năng đọc tin hiện tại của hệ thống.

## Chosen design
- Chuẩn hóa nội dung QR: `{invoice_id}` luôn là `sales.id` ở cả màn bán hàng và màn công nợ; thêm/tiếp tục nối `KHxxxx` ở cuối.
- Trích `HD<id>` từ nội dung giao dịch Sepay. ID phải là số nguyên dương, tồn tại trong `sales` và có bản ghi `order_debts` chưa đóng.
- Khi có `HD<id>`, xác định `customer_id` từ hóa đơn. Nếu nội dung cũng có `KHxxxx` thì phải trùng khách đó; nếu mâu thuẫn, chuyển giao dịch về `manual` với `match_method: 'invoice_conflict'`.
- Khi có hóa đơn hợp lệ, gạch tối đa phần nợ còn lại của hóa đơn đó bằng transaction hiện có. Phần thừa (nếu có) mới phân bổ FIFO vào các đơn chưa xong của cùng khách.
- Khi không có `HD<id>` hợp lệ, giữ nguyên luồng khớp khách và phân bổ FIFO hiện tại.
- Lưu `HD<id>` và kết quả đối chiếu vào `sepay_transactions` qua các cột/cấu trúc hiện có nếu đủ; nếu cần cột mới thì dùng migration additive, không xóa dữ liệu.
- Test các trường hợp: đúng khách/đúng đơn, mâu thuẫn `KH`, đơn không tồn tại, đơn đã trả nhưng vẫn ghi CREDIT, thanh toán một phần, thừa tiền, trùng webhook và nội dung không có `HD`.

## Builder freedoms
- Chọn regex trích mã `HD` an toàn (tránh nhầm `HD` nằm trong tên/từ khác) và cách lưu giá trị đã trích miễn vẫn có đủ thông tin auditing.
- Chọn cột mới hoặc mở rộng `match_candidates` nếu không đủ chỗ lưu ID hóa đơn, ưu tiên migration additive nhỏ nhất.
- Giữ hàm/service hiện có; tách helper trích và gạch đơn riêng nếu giúp test rõ hơn, không viết lại toàn bộ `DebtSepayService`.

## Verification
- `npx jest tests/debt/sepaySmartMatch.test.js tests/debt/sepay.test.js tests/debt/api.test.js --coverage=false --forceExit --watchman=false`
- `npm run lint:ui` nếu có đổi JS/CSS liên quan QR.
- `git diff --check`.

## Approval
Thiết kế này theo lựa chọn “Giữ KH + HD, gạch đúng hóa đơn” của người dùng ngày 2026-12-22. Chưa thay đổi code cho tới khi thiết kế được duyệt.
