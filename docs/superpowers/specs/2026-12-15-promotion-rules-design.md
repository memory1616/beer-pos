# Chương trình khuyến mãi theo quy tắc — Design

**Ngày:** 2026-12-15
**Phạm vi:** BeerPOS (`D:\Beer`). Trang cấu hình khuyến mãi, máy tính thưởng, đơn bán, kho, công nợ, báo cáo sản lượng.
**Trạng thái:** chủ quán đã duyệt ngày 2026-12-16. Code nằm trên nhánh `feat/promo-rules`, chưa đẩy lên máy thật.

---

## 1. Ý định

Chủ quán muốn tự thêm và sửa khuyến mãi, không phải nhờ sửa công thức trong code.

Ví dụ đã chốt: nhân viên gõ số **thùng** Bia Lon G8. Mua 20 thùng thì tính tiền 20, tặng thêm 1 thùng cùng loại, giao 21. Mua 40 tặng 2. Mua 19 tặng 0. Mua 45 tặng 2. Quà ra ngay trong đơn đó.

Hai chương trình đang chạy (quán mới, thưởng 300/500 lít) cũng phải nằm trong cùng danh sách này, để sửa hoặc xóa được. Số đang chạy được giữ làm mốc ban đầu.

Người dùng: chủ quán sửa quy tắc trên trang cấu hình; nhân viên bán thấy quà trên đơn; tài xế giao đúng số lượng gồm quà.

## 2. Mục tiêu

- **G1** — Một danh sách chương trình. Mỗi chương trình có các mốc. Mỗi mốc ghi mua gì, tặng gì, và lúc trả: ngay trong đơn, hoặc vào đơn đầu tiên của tháng sau.
- **G2** — Trong một chương trình chỉ lấy mốc cao nhất đã đạt. Hai chương trình khác nhau thì cộng cả hai, trừ tháng mở quán: tháng đó chỉ trả quán mới, không cộng thưởng sản lượng.
- **G3** — Quy tắc lặp: mỗi đủ N thì tặng M, lấy phần nguyên. 20 → 1, 40 → 2, 19 → 0, 45 → 2.
- **G4** — Quy tắc tặng liền cộng thêm số lượng. Khách trả tiền đúng số đã mua. Thùng tặng trừ kho, không tính tiền, không ghi công nợ, không cộng vào sản lượng xét thưởng.
- **G5** — Quán mới và thưởng tháng được đưa vào danh sách làm chương trình ban đầu. Sửa hoặc xóa được. Đơn đã chốt không tính lại.
- **G6** — Màn bán hàng (quầy và tài xế) hiện quà trước khi lưu, và số lưu khớp số đã hiện.

## 3. Không làm

- Không quy đổi lon sang thùng. Số nhân viên gõ chính là số đơn vị bán. Với Bia Lon G8, số đó là số thùng.
- Không đổi cách trả thưởng tháng đang chạy: quà vẫn nằm trong số khách đặt (đặt 100, quyền 20 → tính tiền 80, giao 100; nếu quyền lớn hơn số đặt thì giao bằng quyền và tính tiền 0).
- Không tính lại đơn cũ, không sửa lịch sử thưởng đã ghi.
- Không làm trình sửa giảm giá theo phần trăm hay số tiền. Bảng `promotions` cũ giữ nguyên, không phải nơi chứa chương trình bia.
- Không thêm công tắc riêng từng khách cho từng chương trình mới. Cờ khách hiện có giữ nguyên nghĩa (mục 6).
- Không đụng thông báo vỏ, liên kết nhóm Zalo, công nợ ngoài phần tiền của dòng quà.

## 4. Cách làm đã chọn

**Danh sách chương trình riêng, máy tính thưởng đọc danh sách đó.** Trang cấu hình hiện hai khối khóa cứng được thay bằng danh sách này. `promotionCalc.js` vẫn là công thức thưởng tháng bia bom (vàng/đen), nhưng ngưỡng và số quà lấy từ chương trình đã lưu, không còn hằng số trong code.

Hai hướng đã bỏ:

- Chỉ thêm quy tắc G8, để quán mới và thưởng tháng ở màn hình cũ. Làm nhanh hơn, nhưng hai chương trình kia vẫn không sửa được. Trái với yêu cầu gộp hết.
- Nhét vào bảng `promotions`. Bảng đó một dòng chỉ có một sản phẩm mua và một sản phẩm tặng, kiểu giảm giá, và hàm mua-X-tặng-Y hiện có còn bỏ qua hàng không phải bình. Không chứa được nhiều mốc, mua nhiều món, hay hai cách trả quà.

Chủ quán chọn danh sách chương trình (2026-12-15).

## 5. Chương trình ban đầu

Ba chương trình được tạo khi nâng cơ sở dữ liệu. Chủ quán sửa, tắt, hoặc xóa sau đó.

### 5.1 Quán mới

- Chỉ tháng dương lịch có `customers.created_at`. Sản lượng tính trong tháng đó. Trả vào đơn bán đầu tiên của tháng sau.
- Đếm lít bia bom đã trả tiền (`products.type = 'keg'`, dòng `price > 0`, đơn `type = 'sale'`, không lưu trữ). Vàng và đen cộng lại. 1 số lượng bình = 1 lít, như hiện tại.
- Lặp: mỗi đủ `new_shop_gold_buy` lít (mặc định 10) tặng `new_shop_gold_free` lít bia vàng (mặc định 1). Không tặng bia đen.
- Cách giao: nằm trong số đã đặt, đúng `rewardDeduction.js`.
- Bia vàng / bia đen vẫn phân loại theo tên như `classifyBeer` (guinness, kilkenny, murphy, black, đen, smithwick = đen; còn lại = vàng).
- Tháng mở quán không cộng thưởng sản lượng. Quán mở tháng 12, mua 300 lít: đơn đầu tháng 1 chỉ tặng 30 lít theo tỷ lệ 10 tặng 1, không thêm 20 lít của mốc 300. Thưởng 300/500 bắt đầu từ sản lượng của tháng kế tiếp. Chủ quán chốt ngày 2026-12-15. Quy tắc G8 tặng liền vẫn áp trong tháng mở quán, vì đó là quà của đơn đang mua, không phải thưởng tháng.

### 5.2 Thưởng sản lượng tháng

- Mọi tháng trong thời gian chương trình còn bật. Trả vào đơn bán đầu tiên của tháng sau. Một tháng chỉ trả một lần, như `reward_history` đang chống trùng bằng ghi chú `tháng M/Y`.
- Đếm cùng cách: lít bình đã trả tiền, tách vàng và đen.
- Các mốc ban đầu, chỉ lấy mốc cao nhất của từng nhánh, không cộng 20 với 40:

  | Sản lượng | Quà |
  |---|---|
  | Chỉ vàng, từ 300 đến dưới 500 | 20 lít vàng |
  | Chỉ vàng, từ 500 | 40 lít vàng |
  | Chỉ đen, từ 300 đến dưới 500 | 20 lít đen |
  | Chỉ đen, từ 500 | 40 lít đen |
  | Cả hai đều từ 300 | mỗi màu lấy mốc của màu đó |
  | Có mua cả hai, chưa đủ điều kiện tách, tổng từ 500 | 40 lít vàng, không tặng đen |
  | Cả hai đều dưới 300, tổng từ 300 đến dưới 500 | 20 lít vàng |
  | Cả hai đều dưới 300, tổng từ 500 | 40 lít vàng |

- Đây là hành vi của `calculatePromotion` hôm nay. Khi chủ quán sửa số 300, 20, 500, 40 thì các ô trên đổi theo số mới. Khi chủ quán xóa chương trình này, nhánh vàng/đen hỗn hợp cũng hết. Không được "làm phẳng" thành hai chương trình vàng và đen riêng, vì các dòng hỗn hợp ở bảng trên sẽ ra số khác đơn đang chạy.
- Cách giao: nằm trong số đã đặt.
- Nếu đơn tháng sau không có dòng bia của màu được tặng, vẫn thêm một dòng chỉ để giao quà, như hiện tại.

### 5.3 Bia Lon G8

- Tặng ngay trong đơn đang mua.
- Mua đúng một sản phẩm. Lúc tạo dữ liệu, tìm sản phẩm đang bán có tên chứa "Bia Lon G8" (không phân biệt hoa thường). Đúng một sản phẩm thì gắn vào. Không có, hoặc nhiều hơn một, thì tạo chương trình ở trạng thái tắt và để chủ quán chọn sản phẩm trên trang cấu hình. Không đoán.
- Mỗi 20 đơn vị đã mua, tặng thêm 1 đơn vị cùng sản phẩm. Đơn vị trên đơn là thùng, vì nhân viên đang gõ số thùng.
- Cách giao: tặng thêm. Mua 20 → tính tiền 20, giao 21. Mua 45 → tính tiền 45, giao 47.
- Thùng tặng không làm tăng số "đã mua" của chính đơn đó, nên không tự sinh thêm quà.
- Hàng loại hộp (`box`) không cộng vào lít bình của quán mới và thưởng tháng. Thùng tặng cũng không cộng.

## 6. Luật tính

### 6.1 Hai kiểu chương trình

Mỗi chương trình chỉ một kiểu:

- **Mốc.** Nhiều bậc. Bậc nào cũng thỏa thì lấy bậc cao nhất. Không nhân đôi. Thưởng tháng thuộc kiểu này.
- **Lặp.** Một tỷ lệ mua/tặng. Số lần = phần nguyên của số đã mua chia số cần mua. Quán mới và G8 thuộc kiểu này.

### 6.2 Mua một món hoặc mua cả bộ

Một bậc có một hoặc nhiều dòng mua. Dòng mua trỏ tới một sản phẩm, hoặc tới một rổ đếm:

- một sản phẩm cụ thể, đếm số lượng đã trả tiền của sản phẩm đó;
- rổ "lít bình vàng", "lít bình đen", hoặc "tổng lít bình" (vàng + đen), cùng quy tắc đếm ở mục 5.1.

Nhiều dòng mua thì phải đủ tất cả. Với kiểu lặp, số lần là số nhỏ nhất trong các `floor(đã có / cần)` của từng dòng. Tất cả dòng tặng nhân với số lần đó. Ví dụ mua 10 A và 5 B, quy tắc "10 A + 5 B tặng 1 D": mua 20 A và 5 B thì tặng 1 D.

Một bậc có một hoặc nhiều dòng tặng. Dòng tặng trỏ tới một sản phẩm cụ thể và một số lượng. Thưởng tháng tặng "bia vàng" hoặc "bia đen": sản phẩm cụ thể do chương trình chỉ định; nếu đơn không có sẵn dòng đó thì thêm dòng quà, như hiện tại. Sản phẩm vàng/đen mặc định khi seed: để trống và lần trả đầu tiên dùng đúng sản phẩm mà code hiện tại đang chọn cho dòng quà không có hàng đặt. Ghi lại lựa chọn đó vào chương trình để lần sau không đổi.

### 6.3 Hai cách giao

- **Tặng thêm** (quy tắc trả ngay): số tính tiền = số khách mua; số giao = số mua + số tặng; số sản lượng = số tính tiền. Dòng cùng sản phẩm giữ một `sale_items`: `quantity` là số mua, `paid_quantity` là số tính tiền, `reward_quantity` là số tặng, `delivered_quantity` là số giao. Quà khác sản phẩm thì thêm một dòng `is_reward`, giá 0, số giao bằng số tặng.
- **Nằm trong số đặt** (quy tắc trả tháng sau): giữ nguyên `computeRewardDeduction`. Không áp công thức tặng thêm vào hai chương trình ban đầu.

Một đơn có thể vừa trả thưởng tháng trước vừa tặng G8, trừ đơn đầu tháng sau tháng mở quán: đơn đó trả quán mới và có thể tặng G8, không trả mốc 300/500 cho chính tháng mở quán. Thưởng tháng không đọc hàng hộp. Quà G8 không tăng lít bình.

### 6.4 Ai được hưởng

- `customers.promotion_enabled = 0`: không chương trình nào áp vào khách đó.
- `customers.new_shop_enabled = 0`: bỏ qua chương trình quán mới.
- `customers.reward_enabled = 0`: bỏ qua chương trình thưởng sản lượng.
- Chương trình do chủ quán thêm sau này chỉ nhìn `promotion_enabled`.
- Cờ bật/tắt của chính chương trình phải đang bật tại lúc tính quà.
- Ngày bắt đầu/kết thúc, nếu có, xét tháng phát sinh sản lượng với chương trình trả tháng sau, và xét ngày của đơn với chương trình tặng liền. Để trống là không giới hạn. Chương trình thưởng tháng hết hạn 31/12 thì sản lượng tháng 12 vẫn được trả ở đơn đầu tháng 1, miễn là cờ chương trình còn bật lúc tạo đơn đó. Tắt cờ trước đơn trả thì không trả. Đây là cách `_isMonthInPromotionPeriod` đang làm, ghi lại thành quyết định của người viết tài liệu.

### 6.5 Lúc nào chốt số quà tháng sau

Tính theo quy tắc đang lưu tại lúc tạo đơn trả thưởng, không khóa bộ số của tháng phát sinh sản lượng. Sửa 20 thành 25 trong tháng 12 thì đơn đầu tháng 1 dùng 25 cho sản lượng tháng 12. Đơn đã ghi nhận thưởng thì không tính lại.

Chương trình trả ngay tính trên các dòng của chính đơn, trước khi lưu.

### 6.6 Kho, tiền, nợ, sản lượng

- Kho trừ theo số giao, gồm quà. Xóa hoặc sửa đơn trả kho theo số đã trừ, cùng đường `saleDelete` đang dùng `delivered_quantity`.
- Tiền hàng và công nợ chỉ trên số tính tiền. Dòng quà giá 0 hoặc `paid_quantity = 0`.
- Sản lượng xét thưởng và báo cáo lít chỉ lấy số đã trả tiền của bình. Thùng G8 mua hay tặng đều không vào lít bình.
- Sửa đơn đã gắn thưởng tháng vẫn bị chặn như hiện tại (`MONTHLY_BONUS_PROTECTED`). Đơn chỉ có quà tặng liền, còn sửa được, thì tính lại quà theo số mới và chỉnh kho cho khớp.

## 7. Những gì chủ quán thấy

Trang cấu hình khuyến mãi thành một danh sách:

- Quán mới — tháng mở quán — mỗi 10 lít bình tặng 1 lít vàng — đơn đầu tháng sau — đang bật
- Thưởng tháng — mốc 300 tặng 20, mốc 500 tặng 40, theo bảng vàng/đen ở mục 5.2 — đơn đầu tháng sau — đang bật
- Bia Lon G8 — mỗi 20 thùng tặng thêm 1 thùng — ngay trong đơn — bật nếu đã gắn đúng một sản phẩm

Bấm một dòng để sửa tên, bật/tắt, ngày, kiểu mốc hay lặp, lúc trả, các dòng mua, các dòng tặng. Xóa được. Thêm được.

Trên đơn bán, trước khi lưu, với 20 thùng G8:

- Bia Lon G8 — 20 thùng — tính tiền
- Tặng — 1 thùng — không tính tiền
- Giao 21 thùng

Nhãn đơn vị lấy từ loại hàng đang có: bình (`keg`) hiện "vỏ" ở phiếu giao tài xế và đếm lít trên thưởng; hộp (`box`) hiện "thùng"; chai (`pet`) hiện "chai". Không thêm cột đơn vị mới trên sản phẩm.

## 8. Ràng buộc đã kiểm trong code

- Công thức "quà nằm trong số đặt" nằm ở `src/services/rewardDeduction.js`. `RewardEngine.applyToOrderItems` là chỗ đơn gọi nó. PET (`type = pet`) không nhận thưởng tháng.
- Ngưỡng 300/20 và 500/40 đang khóa trong `promotionCalc.js` và bị `PUT /api/promotions/settings` ghi đè bằng `FIXED_TIERS`, dù client có gửi số khác.
- Đếm lít dùng số đã trả tiền, `p.type = 'keg'`, dòng giá > 0. Phân loại vàng/đen theo tên, không theo cột riêng.
- `public/js/sales.js` dùng chung cho quầy và tài xế. Phần hiện quà phải chạy ở cả hai.
- Migration đã áp dụng thì không sửa. Bảng mới đi bằng migration mới. Dòng `promotion_settings` giữ lại để đọc số quán mới lúc seed; sau seed, trang cấu hình đọc chương trình mới.
- Đẩy nhánh `main` của BeerPOS là đưa lên máy thật. Phần này chỉ là tài liệu, chưa thuộc một lần đẩy code.

## 9. Phần để người làm quyết

- Tên bảng và tên cột, miễn là diễn được chương trình, bậc, dòng mua, dòng tặng, kiểu mốc/lặp, lúc trả, cách giao, sản phẩm hoặc rổ đếm.
- Cách chọn sản phẩm bia vàng/bia đen khi seed dòng quà không có hàng đặt, theo mục 6.2.
- Bộ test: lặp 0/1/2, mốc cao nhất không cộng dồn, hai chương trình cộng, tặng thêm khác với nằm trong số đặt, thùng tặng không tăng lít, seed G8 khi thiếu sản phẩm thì tắt, đơn vừa có thưởng tháng vừa có G8.
- Chữ trên nút và thứ tự ô trong form, miễn là danh sách ở mục 7 đọc được và sửa được từng ý đã liệt kê.

## 10. Việc của chủ quán khi duyệt

Duyệt tài liệu này là cho phép viết kế hoạch làm, rồi mới viết code. Chưa có code khuyến mãi mới trong lần này.
