# SECURITY AUDIT

> Audit 2026-12-12 · HEAD `f39bad0` · OWASP Top 10 (2021).
> Không thực hiện khai thác phá hoại. Không in giá trị secret.
> Audit cũ: `docs/audit/FULL_SYSTEM_AUDIT_BEERPOS.md` §7 (2026-12-06) + `docs/remediation/DECISION_01_*`.

## 0. Trạng thái các finding P0 cũ

Theo `docs/remediation/DECISION_01_PROGRESS.md` và kiểm tra lại code:

| ID cũ | Mô tả | Trạng thái 2026-12-06 | Kiểm tra lại 2026-12-12 |
|---|---|---|---|
| BP-SEC-01 | API mutation không cần đăng nhập | DONE | `middleware/api-gate.js` tồn tại, `requireApiSession` mount trong `routes/api/index.js` → XÁC NHẬN đã có cổng |
| BP-SEC-02 | Path traversal tải backup | DONE | `routes/api/backup.js` có kiểm tra canonicalization + `requireApiAdmin` → XÁC NHẬN |
| BP-SEC-03 | Restore không xác thực | DONE | `requireApiAdmin` + gate `ALLOW_HTTP_RESTORE` (mặc định OFF → 403) → XÁC NHẬN |
| BP-SEC-04 | SQL injection qua `entity` | DONE | `middleware/sync-guard.js` whitelist `ALLOWED_SYNC_ENTITIES` + `resolveSyncTable` → XÁC NHẬN |
| BP-SEC-05 | `/api/settings` lộ secret | DONE | `middleware/settings-redaction.js` tồn tại → XÁC NHẬN một phần |
| BP-SEC-06 | Nginx public proxy `/api/*` | PROPOSED | `deploy/nginx/proposed/*.proposed.conf` **chưa áp dụng** → CÒN MỞ (cấu hình) |

## 1. Findings mới / chưa đóng

| ID | Mức | Vị trí | Mô tả | Bằng chứng | Trạng thái |
|---|---|---|---|---|---|
| SEC-01 | HIGH | `deploy/.env.production` (tracked) | File env production được commit vào git (mặc dù `.gitignore` có dòng tương ứng). Hiện chứa `ADMIN_PASSWORD=CHANGE_THIS_ON_THE_SERVER` và `SESSION_SECRET`/`JWT_SECRET` là placeholder (cùng độ dài 39, 16 ký tự khác nhau, bị nhận diện là placeholder) → **không phải secret thật**, nhưng là bẫy: nếu ai điền secret thật vào đây rồi commit sẽ lộ. | `git ls-files deploy/.env.production`; kiểm tra placeholder | CONFIRMED (rủi ro), secret thật: KHÔNG có bằng chứng |
| SEC-02 | MEDIUM | `server.js` CORS | Khi origin không nằm trong `allowedOrigins`, header là `Access-Control-Allow-Origin: *`. Vì xác thực bằng cookie `SameSite=Strict`, rủi ro thực tế giảm mạnh, nhưng phản hồi vẫn mở cho mọi origin. | `server.js:141-151` | CONFIRMED |
| SEC-03 | MEDIUM | `server.js` CSP | `scriptSrc` và `styleSrc` cho phép `'unsafe-inline'`; `scriptSrcAttr: 'unsafe-inline'` → giảm hiệu lực CSP chống XSS. | `server.js:155-171` | CONFIRMED |
| SEC-04 | MEDIUM | `server.js` CSP | `connectSrc` chứa IP trần `http://103.195.236.38:3000` và `ws://…` (không TLS) → nội dung trộn. | `server.js:162` | CONFIRMED |
| SEC-05 | MEDIUM | `beerpos-zalo-gateway/` | Repo con lồng với `package-lock`/`node_modules` riêng, không thuộc test/audit pipeline chính → dependency & secret của gateway không được kiểm soát cùng. | `git -C beerpos-zalo-gateway rev-parse` | CONFIRMED |
| SEC-06 | LOW | `beerpos-zalo-gateway/.env` | Có file `.env` trong repo con (không rõ đã track chưa) — cần kiểm tra không commit secret. | tồn tại file | CHƯA XÁC MINH (không đọc nội dung) |
| SEC-07 | LOW | Dependencies | 3 lỗ hổng moderate: `qs` (DoS qua input), `uuid` (bounds check), qua `node-cron`. 0 high/critical. | `npm audit --omit=dev` | CONFIRMED |
| SEC-08 | LOW | `server.js` | Không có `SIGTERM`/`SIGINT` graceful shutdown → khi deploy/restart có thể cắt giữa request ghi. | grep `server.js` | CONFIRMED |
| SEC-09 | INFO | Phiên | Cookie `httpOnly`, `SameSite=Strict`, `secure` khi production; token `crypto.randomBytes(32)` → thiết kế tốt. | `middleware/auth.js:123-129, 205-284` | Đã xác minh AN TOÀN |
| SEC-10 | INFO | Rate limit | 3 limiter (chung `/api`, driver, auth) → có giảm thiểu brute-force. | `server.js:70-128` | Đã xác minh |

## 2. Đã xác minh AN TOÀN

- Không có `console.log` trong backend (`routes/`, `src/`, `middleware/`) → 0.
- Không có TypeScript `any`-escape (không dùng TS).
- SQL hiệu năng cao dùng prepared statement tham số hóa (better-sqlite3), trừ các chỗ ghép tên bảng đã có whitelist.
- Backup download/restore đã gated.
- Không có endpoint nào đọc secret ra ngoài qua settings (nhờ redaction middleware) — xác nhận qua sự tồn tại của middleware, chưa test thủ công toàn bộ field.

## 3. Cần bằng chứng production

- Nginx production có thực sự chặn `/api/*` của public domain? (config `proposed` chưa áp) → NEEDS PRODUCTION EVIDENCE.
- Header TLS/HSTS của Nginx production → NEEDS PRODUCTION EVIDENCE.
- Có secret thật nào từng bị commit trong lịch sử git? → cần chạy secret-scanning trên toàn bộ history (chưa làm trong phiên này).

## 4. Khuyến nghị (không tự ý làm)

1. Gỡ `deploy/.env.production` khỏi git (`git rm --cached`) và thay bằng `.env.production.example`; xoay vòng secret nếu từng có secret thật.
2. Đóng CORS fallback `'*'` → chỉ trả header khi origin hợp lệ.
3. Giảm `'unsafe-inline'` trong CSP nếu có thể (frontend có inline script/handler).
4. Áp Nginx public API block (đề xuất đã có sẵn trong `deploy/nginx/proposed/`).
5. Cập nhật `qs`/`uuid` khi có bản vá tương thích.
