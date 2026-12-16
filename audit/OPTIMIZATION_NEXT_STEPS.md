# TỐI ƯU TIẾP THEO — khuyến nghị dựa trên bằng chứng production

> Đo trực tiếp trên VPS `103.195.236.38` ngày 2026-12-12 (sau khi deploy `88cdf7e`).
> Mục A3 (máy local), C1 và việc tách file lớn đã làm ngày 2026-12-16. A1 đã xong từ 2026-12-12: backup ngày đẩy lên Cloudflare R2 (`r2:beerpos-backups`), không còn việc "đẩy ra Google Drive". A2 và B1 vẫn cần máy chủ hoặc quyết định nghiệp vụ.

## Tóm tắt: 3 việc nên làm ngay

| # | Việc | Vì sao (bằng chứng) | Rủi ro | Thời gian |
|---|---|---|---|---|
| 1 | **Backup ngoài máy chủ** | Đã xong 2026-12-12: rclone remote `r2`, bucket `beerpos-backups`. Google Drive không dùng vì service account không có quota. | — | xong |
| 2 | **Sửa auto-deploy webhook (hoặc bỏ hẳn)** | `logs/deploy-webhook.log` dừng ở `2026-11-25`. Push hôm nay (`ad2dd83..88cdf7e`) **không** kích hoạt deploy; phải chạy `deploy.sh` tay. `/deploy/status` vẫn 200 → endpoint sống, nên lỗi ở phía GitHub delivery/secret. | Thấp | ~30 phút |
| 3 | **Dọn backup cũ + thêm xoay vòng** | `backups/` = **435 MB**, trong đó **31 file `db_*.sqlite` × 11 MB = 341 MB** không có cơ chế xoay vòng (chỉ `database_*.sqlite.gz` được giữ 7 bản). | Thấp | ~20 phút |

## A. Vận hành — ưu tiên cao

### A1. Backup off-site (P0) — đã xong bằng Cloudflare R2

Bản ngày nằm ở bucket `beerpos-backups`. Phần dưới là nhật ký lúc còn tính dùng Google Drive (không làm).

**Hiện trạng đo được**
```
crontab -l:
  0 16 * * * /usr/local/bin/server-backup.sh      → chỉ ghi local
  */5 * * * * /usr/local/bin/beerpos-watchdog.sh
  17 * * * * /opt/beerzalohub-staging/.../cp10-shadow-observer.sh
rclone listremotes → gdrive:      (đã cấu hình, lsd chạy OK)
grep rclone crontab → 0 kết quả
backups/ = 435M, Disk: 13G/30G (46%)
```

**Đề xuất:** thêm bước `rclone copy` vào cuối `server-backup.sh`, giữ 30 ngày trên Drive.

```bash
# cuối /usr/local/bin/server-backup.sh
rclone copy "$BACKUP_FILE" gdrive:beerpos-backups/ --no-traverse
rclone delete gdrive:beerpos-backups/ --min-age 30d
```
+ Test restore 1 lần (tải bản mới nhất từ Drive về máy khác, mở bằng sqlite3).

### A2. Auto-deploy webhook (P0)

**Hiện trạng:** deploy hôm nay phải chạy tay. Log webhook dừng 25/11 (trong khi `deploy.log` vẫn có 11/12 → có lần deploy chạy tay trước đó).

**Đề xuất (chọn 1):**
- **a)** Vào GitHub → Settings → Webhooks → Recent deliveries xem lỗi (404/401/timeout) → sửa secret/URL.
- **b)** Bỏ webhook server, dùng **GitHub Actions** (`.github/workflows/deploy.yml` đã có sẵn quality-gate + SSH deploy). Cần set `VPS_HOST/VPS_USER/VPS_SSH_KEY` trong repo secrets.
- **c)** Giữ tay nhưng thêm kiểm tra: sau deploy so `git rev-parse HEAD` với `origin/main` (nếu lệch → cảnh báo).

Khuyến nghị **(b)**: một đường deploy duy nhất, có test gate, không phụ thuộc webhook tự chế.

### A3. Xoay vòng backup (P1)

- Xoá `backups/db_*.sqlite` cũ (giữ 3 bản gần nhất) → giải phóng ~300 MB.
- Thêm vào cron/script: `find backups -name 'db_*.sqlite' -mtime +7 -delete`.
- Rà script nào tạo `db_$(date +%F).sqlite` (không nằm trong `/usr/local/bin` hay repo) — có thể từ cron của panel/hosting.

### A4. Giám sát & cảnh báo (P1)

**Hiện trạng:** không có uptime-kuma/healthchecks; chỉ có watchdog kiểm tra *process* sống. App trả 500 nhưng process online → không ai biết.

**Đề xuất:** cron 5 phút/lần: `curl /health` + kiểm 1 API nghiệp vụ; fail 2 lần liên tiếp → gửi tin qua **Zalo OA đã có sẵn** (gateway `beerpos-zalo-gateway` đang chạy). Không cần dịch vụ ngoài.

## B. Dữ liệu — cần duyệt vì là dữ liệu thật

### B1. Bảng legacy chiếm 2/3 dung lượng DB (P1, cần approval)

**Đo được**
```
keg_transactions_log_old = 54.829 dòng, 3,6 MB
  + idx_keg_tx_log_type_date      1,9 MB
  + idx_keg_tx_log_customer_date  1,6 MB
  → ~7,1 MB trong DB 11 MB
keg_transactions_log_new = 0 dòng (bảng rỗng còn sót)
Trigger/View tham chiếu tới _old: KHÔNG có
Code dùng: chỉ scripts/audit/orphan-tables.js (liệt kê là orphan)
```
**Đề xuất:** export `_old` ra file `.sqlite`/`.json.gz` lưu trữ → `DROP TABLE keg_transactions_log_old` + `DROP TABLE keg_transactions_log_new` → `VACUUM`.
**Kỳ vọng:** DB 11 MB → ~4 MB; backup nhanh hơn, query nhanh hơn.

⚠️ Cần chủ dự án xác nhận: `_old` có còn giá trị đối soát lịch sử không. Không xoá trước khi export + kiểm tra file export mở được.

### B2. Ba câu hỏi nghiệp vụ đang chặn (P2)

| ID | Đo được | Cần bạn quyết |
|---|---|---|
| BP-DB-03 | `Box 23 lít` đã lưu trữ, không còn trong danh sách | Đã đóng 2026-12-16. Không cảnh báo, không sửa số tồn. |
| BP-DB-02 | 59 đơn `type='sale'` không có `sale_items` | Chấp nhận là dữ liệu lịch sử, hay cần truy vết? |
| DB-02 | 85 cặp `(sale_id, product_id)` trùng | Đã kết luận KHÔNG phải lỗi (dòng bán + dòng thưởng). Chỉ cần xác nhận lần cuối. |

### B3. `sale_time` — KHÔNG phải lỗi (đã kiểm chứng)

748 dòng `sale_time` chỉ có giờ (`08:26:46`), 397 dòng NULL. Nhưng `date` luôn có (`2026-12-12`) và code ghép `date + ' ' + COALESCE(sale_time,'00:00:00')` (`src/services/index.js:796`). **Đây là thiết kế, không sửa.**

## C. Bảo mật

### C1. Gỡ `deploy/.env.production` khỏi git (P1, nhanh)

Vẫn tracked: `git ls-files deploy/.env.production`. Giá trị hiện là placeholder, nhưng file trong repo là bẫy để người sau điền secret thật rồi commit. Gỡ khỏi git + thêm `.gitignore` + xoay secret nếu từng chứa giá trị thật.

### C2. Nginx public API block — hạ ưu tiên từ P0 xuống P3 ⬇️

**Bằng chứng mới:** gọi `http://127.0.0.1:3000/api/sales` với `Host: biatuoitayninh.store` → **401**. Tức `middleware/api-gate.js` (BP-SEC-01) đã chặn ở tầng app. Nginx vẫn proxy `/api/*` sang Node nhưng app từ chối. Block ở nginx giờ chỉ còn là phòng thủ nhiều lớp, **không còn là lỗ hổng P0** như roadmap cũ ghi.

## D. Kiến trúc / hiệu năng — trung hạn

| Mục | Đo được | Nhận định |
|---|---|---|
| TD-01 god file | `public/js/sales.js` 3.839 dòng · `routes/api/sales.js` 2.733 · `src/services/index.js` 2.657 · `database.js` 2.157 | Nên tách tiếp theo pattern đã thành công (`src/sync/`). Ưu tiên `routes/api/sales.js`. Rủi ro trung bình, cần test bao phủ trước. |
| BP-PERF-01 `/api/state/full` | Không `LIMIT`, nhưng query `sales` **đã giới hạn theo hôm nay** (`routes/api/state.js:61`). Volume hiện 243 đơn/30 ngày. | Không cấp bách. Chỉ cần để ý khi số khách/sản phẩm tăng mạnh. |
| PM2 | `max_memory_restart: 500M`, RAM thực 124 MB | Ổn, đừng đổi. |
| Node | v20.20.2 | Ổn (Node 20 LTS). |
| BP-PERF-08 `/api/settings` | Đọc toàn bảng mỗi lần | Cache 60s là đủ; lợi ích nhỏ. |
| BP-TEST-01 | 142 suite / 2.315 test, **không có E2E**, frontend không build/type-check | Thiếu test cho UI là điểm yếu thật. E2E tối thiểu: tạo đơn, thu vỏ, sửa đơn, sync offline. |

## Thứ tự thực hiện đề xuất

**Tuần này (rủi ro thấp, giá trị cao)**
1. A1 — backup off-site lên Drive
2. A2 — chốt một đường deploy (khuyến nghị GitHub Actions)
3. A3 — dọn 341 MB backup cũ + xoay vòng
4. C1 — gỡ `.env.production` khỏi git

**Tuần sau**
5. A4 — giám sát + cảnh báo qua Zalo OA
6. B1 — archive + drop `keg_transactions_log_old` (sau khi bạn duyệt)
7. B2 — trả lời 3 câu hỏi nghiệp vụ

**Trung hạn**
8. Tách `routes/api/sales.js` (có test trước)
9. E2E tối thiểu cho 4 luồng chính

**Không cần làm ngay:** nginx public API block (đã được app chặn), cache settings, PM2 limits.
