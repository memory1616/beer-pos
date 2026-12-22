# Cách vận hành — Tây Ninh Bia Tươi

> Cập nhật trạng thái hiện tại: [TRANG_THAI_PRODUCTION_2026-12-22.md](TRANG_THAI_PRODUCTION_2026-12-22.md). Bài viết này giữ nguyên làm hồ sơ ngày 16/12/2026.

Ngày ghi: 2026-12-16. Phần đánh dấu **đã thấy trên máy chủ** được kiểm bằng SSH `beer-server`, thư mục app `/var/www/beer-pos`. Không ghi secret, không ghi tên khách, không ghi số tiền.

Đọc file này trước khi đề xuất tối ưu, sửa deploy, backup, hoặc Zalo. Các audit cũ (`audit/SYSTEM_OVERVIEW.md`, `audit/OPTIMIZATION_NEXT_STEPS.md`) có mục đã lỗi thời: webhook deploy từng bị ghi là chết, Zalo OA từng bị đề xuất làm kênh cảnh báo, bảng `keg_transactions_log_old` từng bị ghi là còn. Những mục đó không còn đúng.

## Hệ thống là gì

Một app Node (Express, SQLite, Socket.IO) phục vụ ba chỗ:

- Admin trên `admin.biatuoitayninh.store`: bán, kho, vỏ, công nợ, báo cáo. Giao diện là HTML trong `views/`, CSS/JS trong `public/`, không phải React.
- Tài xế trên cổng riêng: giao hàng, thu tiền, vỏ. Nút chính của tài xế nền vàng. Admin dùng navy.
- Điện thoại cài PWA. Service worker `public/sw.v2.js` giữ CSS/JS. Sau mỗi lần deploy phải mở lại app thì máy mới lấy giao diện mới.

Dữ liệu thật nằm ở `database.sqlite` (WAL). Trình duyệt còn Dexie để bán khi mất mạng, rồi đẩy lên `/api/sync`.

## Một ngày làm việc

1. Admin hoặc tài xế tạo đơn bán. Đơn ghi doanh thu, trừ kho, cộng vỏ khách đang giữ, và nếu bán chịu thì ghi sổ công nợ.
2. Sổ công nợ là các bút toán trong sổ cái. Gạch nợ bằng tay hoặc bằng chuyển khoản SePay. Webhook SePay là đường chính. Cron trong app poll SePay thêm một lớp dự phòng, cùng mã giao dịch thì không gạch hai lần.
3. Tin công nợ đi Zalo cá nhân qua BeerZaloHub (`debt_notify_provider=beer_zalo_hub`, đã bật). Mỗi tin gắn một khách và một nhóm của khách đó. Không có nhóm chung cho chủ quán.
4. Nhập kho ở trang Kho: gõ số lượng từng sản phẩm trên cùng một danh sách cuộn với trang, rồi bấm Nhập kho.
5. Đơn đặt trước được nhả vào giao hàng vào giờ cấu hình (mặc định 07:00 giờ Việt Nam).
6. 00:05, phiếu giao của ngày hôm trước bị khóa đối soát. Chỉ quản lý sửa được sau đó.
7. Khuyến mãi thưởng lít reset sổ tháng vào 00:05 ngày 1.

## Zalo

Đang dùng Zalo cá nhân (BeerZaloHub), không dùng Zalo OA.

- Báo cáo cuối ngày qua OA đang tắt (`report_notify_enabled=0`). Đừng bật lại nếu chưa đổi kênh. Cron 03:15 vẫn thử refresh token OA khi trong settings còn refresh token. Token đó không phải đường gửi tin cho khách.
- Gateway `beerpos-zalo-gateway` (cổng 3100) có bảng nhóm riêng, ngày 16/12 bảng đó trống. Mapping khách nằm ở app chính.
- Cảnh báo máy chủ không có chỗ để gửi. Watchdog chỉ ghi log.

## Máy chủ

Hai process PM2: `beer-pos` cổng 3000, `beerpos-zalo-gateway` cổng 3100.

Đưa code lên máy: push nhánh `main` → GitHub gọi `POST /deploy` (HMAC) → `deploy/deploy.sh` chạy `git reset --hard origin/main` rồi restart PM2. **Đã thấy ngày 16/12:** webhook tự deploy, không phải deploy tay. Đừng thêm GitHub Actions song song. Một đường là đủ.

Cron của hệ điều hành:

| Lịch | Việc |
|---|---|
| Mỗi 5 phút | `beerpos-watchdog.sh` gọi `/health` của app và gateway. Chết hoặc health không phải 200 thì restart. Không gửi Zalo. |
| 23:00 giờ Việt Nam | `server-backup.sh`: sqlite backup, nén, giữ 7 ngày, đẩy Cloudflare R2 `beerpos-backups`. |
| 03:00 ngày 2 hàng tháng | Diễn tập khôi phục từ bản R2 mới nhất. Không ghi đè database đang chạy. |
| Mỗi giờ phút 17 | Script shadow của BeerZaloHub staging. Không phải backup app. |

Cron trong app (giờ Việt Nam), ngoài các việc trong ngày ở trên:

- 23:00: thêm một bản `VACUUM INTO` trong thư mục `backup/` của app. Bản off-site đáng tin là bản R2, không phải thư mục này.
- Mỗi 6 giờ: checkpoint WAL.
- 03:30: xóa nhật ký cũ. Sổ vỏ đang dùng (`keg_transactions_log`) giữ theo policy, mặc định 365 ngày.

**Đã thấy ngày 16/12:** diễn tập khôi phục đạt. Bản `database_20261215_160001.sqlite.gz` khớp file trên đĩa, `integrity_check` ok, đơn mới nhất trong bản đó là 15/12. `ALERT_WEBHOOK_URL` chưa đặt.

## Dữ liệu không đụng nữa

`keg_transactions_log_old` đã xóa từ trước và có bản lưu trên R2 trong `archive/`. Bảng tạm `keg_transactions_log_new` trống đã bị bỏ lúc khởi động. Sổ đang dùng còn dữ liệu. Code không tạo lại bảng tạm rỗng. Đừng xuất hay xóa thêm.

## Giao diện điện thoại

Menu đáy kéo xuống vùng home indicator. Trang Kho cuộn cả danh sách nhập hàng cùng trang, không còn ô cuộn lồng 384px. Trang chủ không còn ba khối khách mua trong tháng, doanh thu theo ngày, sản phẩm bán chạy. Những số đó ở trang Báo cáo.

## Việc đáng làm

1. Chọn một nhóm Zalo cá nhân của chủ quán để nhận cảnh báo máy chủ. Watchdog và diễn tập khôi phục sẽ gửi vào nhóm đó khi health lỗi hoặc backup không mở được. Không gửi vào nhóm khách. Không bật Zalo OA.
2. Giữ webhook GitHub là đường deploy duy nhất. Sau khi push, mở lại app trên điện thoại.
3. Để cron diễn tập khôi phục chạy. Chỉ cần làm thêm khi mục 1 có nhóm nhận tin thất bại.

Chưa cần: tách file bán hàng, chặn `/api` thêm ở Nginx (app đã từ chối khi chưa đăng nhập), đổi giới hạn PM2, cache bảng settings.
