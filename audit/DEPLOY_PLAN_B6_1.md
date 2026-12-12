# Kế hoạch deploy B6.1 (E + F) lên production

> **Chưa deploy.** Tài liệu này chỉ là kế hoạch; mỗi bước cần approval riêng.
> Phạm vi: B6.1-E (`8eec8f5`, `d96dde7`) và B6.1-F (`6bf4117`, `c58330e`).

## 0. Tóm tắt

- Thay đổi đã xong trên `main` (local): sync server-authoritative thưởng/sản lượng,
  áp delta số vỏ, đồng bộ `keg_stats.customer_holding`, tự cấp id đơn offline,
  không ghi đè `keg_balance` khi sync customer.
- Full suite local: **142 suite / 2315 test pass**.
- Production: VPS `103.195.236.38`, app `/var/www/beer-pos`, PM2 `beer-pos`,
  health `http://127.0.0.1:3000/health`.
- ⚠️ **Push lên `main` = deploy production tự động** (webhook `/deploy` hoặc
  GitHub Action `.github/workflows/deploy.yml`). Không có môi trường staging riêng.

## 1. Tiền kiểm (trước khi push)

| # | Việc | Lệnh / cách kiểm | Tiêu chí |
|---|---|---|---|
| 1 | Test + lint local | `npx jest --silent` · `npx eslint .` | 0 fail |
| 2 | Syntax | `node --check routes/api/sync.js` | OK |
| 3 | Đối soát số vỏ (read-only) | `node scripts/audit/check-keg-balance.js` | `✓ ĐỒNG NHẤT` |
| 4 | Diff phạm vi | `git diff 8532de1..HEAD --stat` | Chỉ file dự kiến |
| 5 | Xác nhận migration mới | Không có migration schema mới cho B6.1 | Không cần bước DB |

## 2. Sao lưu trước deploy

Deploy.sh đã tự làm (không cần thao tác tay, nhưng nên chủ động chạy thêm):

```bash
# Trên server
cd /var/www/beer-pos
sqlite3 database.sqlite ".backup '/root/backup-before-b61-$(date +%F-%H%M).sqlite'"
ls -la /root/backup-before-b61-*.sqlite
```

- `deploy.sh` cũng tạo `VACUUM/.backup` vào `/tmp/beerpos-db-safety-<timestamp>` và
  backup ~23 file critical vào `.backup/` (giữ 50 bản gần nhất).
- Có thể chạy `scripts/ops/backup-prod-db.sh` nếu hạ tầng backup đang dùng.

## 3. Cửa sổ triển khai

- Chọn giờ ít giao dịch (vd 11:00–13:00 hoặc sau 21:00).
- Thông báo trước cho người dùng đang nhập đơn trên thiết bị di động.
- Không deploy khi có đợt nhập đơn offline chưa sync xong.

## 4. Deploy

**Cách A (khuyến nghị) — push `main` → webhook:**

```powershell
git push origin main
```

Theo dõi:

```bash
curl https://admin.biatuoitayninh.store/deploy/status
curl "https://admin.biatuoitayninh.store/deploy/log?lines=100"
```

**Cách B — GitHub Action:** Actions → Deploy to VPS → Run workflow
(mặc định vẫn chạy quality-gate lint + test trước).

**Cách C — deploy nóng không qua git (chỉ khi cần):**

```powershell
.\deploy\deploy_local.ps1 -Path ".\routes\api\sync.js"
.\deploy\deploy_local.ps1 -Path ".\src\sync\kegBalance.js"
```

> ⚠️ Cách C bỏ qua quality-gate CI; chỉ dùng khi A/B không khả dụng.

## 5. Kiểm chứng sau deploy

Trên server:

```bash
cd /var/www/beer-pos
pm2 status beer-pos
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/health   # 200
bash scripts/ops/verify-prod-deploy.sh
bash scripts/ops/smoke-prod.sh
node scripts/audit/check-keg-balance.js   # ✓ ĐỒNG NHẤT
```

Kiểm tra nghiệp vụ (thủ công trên UI):

1. Tạo 1 đơn có thưởng → kiểm tra `sale_items.reward_quantity`, `paid_quantity`.
2. Tạo 1 đơn giao vỏ → `customers.keg_balance` tăng đúng delta.
3. Thu vỏ qua phiếu tài xế → số vỏ giảm đúng; trang kho `customer_holding` khớp.
4. Kiểm tra `sales` count không giảm (deploy.sh đã tự abort nếu giảm).

## 6. Rollback

**Nếu code lỗi:** revert commit rồi push lại (deploy lại tự động):

```bash
git revert --no-edit <sha>
git push origin main
```

**Nếu cần phục hồi nhanh file cũ:**

```bash
cd /var/www/beer-pos
ls -t .backup/*.bak.* | head -10
cp .backup/<file>.bak.<timestamp> <đường-dẫn-gốc>
pm2 restart beer-pos --update-env
curl http://127.0.0.1:3000/health
```

**Nếu dữ liệu DB có vấn đề:**

- Deploy.sh **không bao giờ** ghi đè DB, nên rollback code là đủ cho hầu hết trường hợp.
- Nếu cần phục hồi DB: **DỪNG PM2 trước**, rồi restore bản `.backup` đã tạo ở mục 2:

```bash
pm2 stop beer-pos
sqlite3 /root/backup-before-b61-<timestamp>.sqlite ".backup '/var/www/beer-pos/database.sqlite'"
pm2 start beer-pos
```

## 7. Rủi ro & giảm thiểu

| Rủi ro | Mức | Giảm thiểu |
|---|---|---|
| Client cũ không gửi thưởng → server tự tính | Thấp | Đã test (không tin client) |
| Id đơn offline trùng id online | Thấp | Server tự cấp id; test B6.1-E #9 |
| Số vỏ lệch do dữ liệu cũ | Thấp | Script đối soát read-only; không tự sửa |
| Đơn đang nhập dở trên thiết bị khi deploy | Trung bình | Cửa sổ ít giao dịch; queue offline tự retry |
| package.json không đổi → không npm install | — | `kegBalance.js` là file mới, không cần dependency mới |

## 8. Điều kiện GO

- [ ] Test + lint local xanh
- [ ] `check-keg-balance.js` báo đồng nhất
- [ ] Đã backup DB thủ công
- [ ] Approval của người phụ trách production
- [ ] Có người theo dõi deploy + 30 phút sau deploy

## 9. Điều kiện NO-GO / hoãn

- Có đợt nhập đơn lớn chưa sync
- `check-keg-balance.js` báo lệch chưa giải thích
- Health production đang không 200 trước khi deploy
- Chưa có approval
