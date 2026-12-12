# B6.1 DEPLOY REPORT

> 2026-12-12 · Production VPS `103.195.236.38` (`/var/www/beer-pos`)

## Kết quả

**DEPLOY THÀNH CÔNG** — `504299d` → `88cdf7e` (19 commit: B6.1-A → F).

| Mục | Trước | Sau |
|---|---|---|
| HEAD production | `504299d` | `88cdf7e` |
| Health `/health` | 200 | 200 |
| Sales | 1145 | 1145 |
| Customer holding vs SUM(keg_balance) | 4147 = 4147 | 4147 = 4147 (0 âm) |
| Integrity | ok | ok |

## Các bước đã chạy

1. **Tiền kiểm (local):** 142 suite / 2315 test pass; ESLint 0 lỗi; syntax OK;
   đối soát vỏ ✓ ĐỒNG NHẤT; không có migration schema mới.
2. **Kết nối server:** SSH qua alias `beer-server` (key `beer_prod_ed25519`).
3. **Backup DB:** `/root/backup-before-b61-2026-12-12-042033.sqlite`
   (11.5 MB, 1145 đơn — khớp DB live).
4. **Push:** `git push origin main` (`ad2dd83..88cdf7e`).
5. **Deploy:** webhook GitHub không kích hoạt (log webhook dừng 25/11);
   server fetch được `origin/main` → chạy trực tiếp
   `VPS_PATH_OVERRIDE=/var/www/beer-pos bash deploy/deploy.sh`.
   Kết quả: syntax OK, `npm install` (up to date), PM2 restart, health 200,
   gateway Zalo online, `deploy-state.json` = success.
6. **Kiểm chứng:** `/`, `/dashboard`, `/sale`, `/kegs`, `/api/sync/status`,
   `/sw.v2.js` → 200; `src/sync/kegBalance.js`,
   `src/sync/saleRewardNormalizer.js`, `scripts/audit/check-keg-balance.js`
   có mặt trên server; số vỏ khớp; số đơn không giảm.

## Ghi chú

- `smoke-prod.sh` báo 11 FAIL do script kỳ vọng 200 cho các API cần đăng nhập
  (401 đúng thiết kế) và asset yêu cầu session (302 là redirect login, đúng).
  Không phải lỗi hồi quy; các trang/asset công khai đều 200.
- Auto-deploy webhook không chạy với push này → deploy thủ công bằng chính
  `deploy.sh` production (cùng quy trình, có backup + syntax + health check).

## Rollback (nếu cần)

```bash
# Trên server
cd /var/www/beer-pos
git revert --no-edit 88cdf7e   # hoặc checkout 504299d
pm2 restart beer-pos --update-env
# DB (chỉ khi cần, phải DỪNG PM2 trước):
pm2 stop beer-pos
sqlite3 /root/backup-before-b61-2026-12-12-042033.sqlite ".backup '/var/www/beer-pos/database.sqlite'"
pm2 start beer-pos
```
