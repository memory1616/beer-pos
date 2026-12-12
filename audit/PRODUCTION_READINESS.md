# PRODUCTION READINESS

> Audit 2026-12-12. Không deploy. Mọi mục "cần xác minh" cần truy cập production.

## 1. Checklist

| Hạng mục | Trạng thái | Bằng chứng / ghi chú |
|---|---|---|
| CI: test + lint | CÓ | `.github/workflows/deploy.yml` chạy `npm ci`, `npx eslint .`, `npm test -- --runInBand` trước khi deploy |
| CI: deploy qua SSH | CÓ | workflow "Deploy to VPS" |
| Nginx cấu hình | CÓ file | `deploy/nginx/beerpos.conf`; block public API mới chỉ ở `proposed/` → **chưa áp** |
| TLS | Đánh dấu | domain dùng https; chứng chỉ/auto-renew: NEEDS PRODUCTION EVIDENCE |
| Process manager | PM2 | `deploy/` có ecosystem; graceful shutdown vừa thêm (SIGTERM) |
| Rate limit | CÓ | 3 limiter trong `server.js` |
| Helmet/CSP | CÓ (còn `unsafe-inline`) | `server.js:155` |
| Health check | CÓ | `routes/health.js` |
| Log rotation | CÓ | winston `maxsize: 5MB`, `maxFiles: 3` |
| Backup tự động | CÓ | cron 2AM, `VACUUM INTO` |
| Backup ra ngoài máy chủ | CHƯA XÁC MINH | NEEDS PRODUCTION EVIDENCE |
| Test restore định kỳ | CHƯA XÁC MINH | NEEDS PRODUCTION EVIDENCE |
| Restore qua HTTP | BỊ CHẶN mặc định | `ALLOW_HTTP_RESTORE` OFF → 403 |
| Secrets trong repo | RỦI RO | `deploy/.env.production` tracked (giá trị hiện là placeholder) — SEC-01 |
| Graceful shutdown | ĐÃ THÊM | `src/utils/gracefulShutdown.js` |
| Resource limits (PM2) | CHƯA XÁC MINH | NEEDS PRODUCTION EVIDENCE |
| Restart policy | CHƯA XÁC MINH | NEEDS PRODUCTION EVIDENCE |
| Rollback procedure | CÓ tài liệu deploy | `deploy/DEPLOY.md`, `AUTO_DEPLOY.md` |
| Monitoring / alerting | CHƯA XÁC MINH | chỉ thấy log + health endpoint; không thấy alerting |

## 2. Việc nên làm trước khi coi là "production ready"

1. Áp Nginx public API block (cần approval).
2. Gỡ `deploy/.env.production` khỏi git, xoay vòng secret nếu cần.
3. Xác minh backup ra ngoài máy chủ + diễn tập restore.
4. Thêm alerting cho health check / lỗi 5xx.
5. Xác minh graceful shutdown thật trên PM2 (Linux).
