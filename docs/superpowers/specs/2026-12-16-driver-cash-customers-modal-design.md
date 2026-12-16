# Modal khách đã nộp tiền mặt — Design

**Ngày:** 2026-12-16
**Phạm vi:** Dashboard admin, thẻ «Tiền mặt thu» trong khối báo cáo tài xế.
**Trạng thái:** chủ quán chốt nội dung modal ngày 2026-12-16.

## Ý định

Bấm thẻ **Tiền mặt thu** thì mở modal và thấy từng tài xế đã thu tiền của những khách nào. Tổng các dòng trong modal khớp số trên thẻ, theo đúng ngày đang chọn ở ô ngày của khối đó.

## Mục tiêu

- Modal nhóm theo tài xế. Dưới mỗi tài xế là các lần thu: tên khách và số tiền.
- Cùng một khách thu hai lần thì hai dòng, để cộng lại vẫn bằng số trên thẻ.
- Phiếu `status = 'reversed'` không hiện. Ngày khác ngày đang chọn không hiện.
- Không có phiếu thì câu «Chưa thu tiền mặt trong ngày này».
- Tên khách trống hiện «Khách không tên».

## Không làm

- Không đổi sổ công nợ, không ghi phiếu mới, không sửa số trên thẻ.
- Không mở trang khác. Không thêm cột vỏ hay lít vào modal này.
- Không gộp hai lần thu của cùng một khách thành một dòng.

## Cách làm

Đọc `driver_cash_collections` theo `business_date`, cùng điều kiện với tổng «Tiền mặt thu» (`status != 'reversed'`). Gắn vào báo cáo `/api/admin/driver-staff/collection-report` mà dashboard đã tải. Modal dùng class modal sẵn có (`modal-overlay-v2`, `modal-sheet-v2`). Số tiền dùng `tabular-nums`.

Cách liệt kê phẳng một bảng (khách, tiền, tài xế) bị loại vì câu hỏi của chủ quán là tài xế đã thu của ai. Trang riêng bị loại vì yêu cầu là modal.

## Việc để người làm quyết

Thứ tự tài xế: tổng tiền giảm dần, rồi tên. Thứ tự dòng trong một tài xế: `id` phiếu tăng dần. Tài xế không có hồ sơ vẫn hiện, tên lấy username.
