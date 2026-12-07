# DECISION-01 — KẾ HOẠCH KHẮC PHỤC (PHASE 1 — P0 SECURITY)

> Ngày: 2026-12-06
> Phạm vi: `D:\Beer` (BeerPOS) + `D:\BeerZaloHub` (BeerZaloHub)
> Nguồn: `docs/audit/FULL_SYSTEM_AUDIT_BEERPOS.md`, `docs/audit/FULL_SYSTEM_AUDIT_BEERZALOHUB.md`,
> `docs/audit/FULL_SYSTEM_AUDIT_CROSS_SYSTEM.md`

---

## 1. Quyết định kiến trúc được giữ nguyên

| # | Quyết định | Ảnh hưởng lên Phase 1 |
|---|---|---|
| B1 | BeerPOS là SSOT nghiệp vụ + sổ công nợ (`debt_transactions`) | Không đụng công thức ledger. Chỉ chặn truy cập API. |
| B2 | BeerZaloHub là bộ điều phối thông báo Zalo duy nhất | Không thêm kênh gửi mới. |
| B3 | OmniCall đã bị loại bỏ | Không khôi phục. |
| B4 | Zalo Personal Connector (`zca-js`) là kênh tự động hiện tại, rủi ro không chính thức | Ghi nhận rủi ro; HZ-SEC-03 chặn log trực tiếp. |
| B5 | Manual Group Relay là fallback | Không thay đổi. |
| B6 | BeerZaloHub là SSOT customer-group mapping; BeerPOS là mirror | HZ-SEC-01 dùng mapping SSOT làm chuẩn quyết định đích gửi. |
| B7 | `mapping_id` là mapping identity | Job dùng `conversation_id`; HZ-SEC-01 so khớp nghiêm với mapping hiện hành. |
| B8 | Không dùng `group_id` để unlink/disable | Không đụng luồng unlink. |
| B9 | Không đổi contract HMAC / credential separation | HZ-SEC-01/03/04 nằm ngoài integration API → không đổi contract. |

---

## 2. Phân loại endpoint (bắt buộc cho BP-SEC-01)

### 2.1. BeerPOS — PUBLIC (không cần đăng nhập)

| Endpoint | Lý do phải public | Rủi ro đã kiểm soát |
|---|---|---|
| `GET /api/ping` | Health check client | Chỉ trả `{ok, timestamp}` |
| `GET /api/discover` | LAN discovery (PWA tìm cloud server) | Chỉ trả LAN IP + domain |
| `GET /api/auth/me` | Kiểm tra phiên (trả 401 nếu chưa đăng nhập) | Không rò dữ liệu |
| `/api/sync/*` | Offline/LAN sync của PWA + Service Worker (**không có token**) | BP-SEC-04 whitelist entity → không ghi được bảng ngoài allowlist; đây là **residual risk được ghi nhận** (xem §6) |

### 2.2. BeerPOS — AUTHENTICATED (mọi user đã đăng nhập)

`/api/customers`, `/api/products`, `/api/sales`, `/api/orders`, `/api/payments`,
`/api/stock`, `/api/kegs`, `/api/analytics`, `/api/purchases`, `/api/devices`,
`/api/expenses`, `/api/session`, `/api/state`, `/api/routing`, `/api/batch`,
`/api/debts`, `/api/debt-ledger/*`, `/api/promotions`, `/api/segments`,
`/api/sales-staff`, `/api/regions`, `/api/geocode`, `/api/driver/*`,
`/api/driver/sale/*`, `/api/push/*`.

### 2.3. BeerPOS — ADMIN ONLY

| Endpoint | Lý do |
|---|---|
| `/api/backup/*` (list, create, download, restore, auto) | Dump/ghi đè toàn bộ database |
| `/api/settings/*` (đọc/ghi) | Chứa integration secret + cấu hình hệ thống |
| `/api/admin/*`, `/api/sessions/*`, `/api/audit-log/*`, `/api/report-notify/*`, `/api/preorders/*` | Đã có guard sẵn — giữ nguyên |

### 2.4. BeerZaloHub

| Nhóm | Endpoint | Xác thực |
|---|---|---|
| Internal API (hub) | `/api/v1/integrations/beerpos/*` | HMAC-SHA256 (giữ nguyên) |
| Internal API (hub) | `/api/v1/notifications/*` | HMAC/role hiện hành (giữ nguyên) |
| Connector HTTP | `127.0.0.1:3292/api/v1/*` | API key + kill-switch (giữ nguyên) |

---

## 3. Phase 1 — danh sách công việc

### 3.1. BeerPOS

| ID | Root cause | Hướng sửa | File dự kiến |
|---|---|---|---|
| BP-SEC-01 | `optionalAuth` không trả 401; `apiGuard` coi `role=null` là "không phải DRIVER" → qua; router admin mount không `requireAuth` | Thêm cổng xác thực tập trung `requireApiSession` với allowlist PUBLIC tường minh; `requireAdmin` cho nhóm admin-only; `apiGuard` chặn DRIVER ngoài allowlist | `middleware/api-gate.js` (mới), `middleware/permissions.js`, `server.js`, `routes/api/backup.js`, `routes/api/settings.js` |
| BP-SEC-02 | `path.join(BACKUP_DIR, file)` không kiểm tra phạm vi → traversal | Canonicalize (`path.resolve`) + whitelist đuôi `.db`/`.sqlite` + kiểm tra `startsWith(BACKUP_DIR + sep)` | `routes/api/backup.js` |
| BP-SEC-03 | `POST /api/backup/restore` không xác thực, ghi đè DB production | Yêu cầu ADMIN; chuẩn hoá path; ghi audit; runbook offline (SSH + script) được đề xuất | `routes/api/backup.js`, `docs/remediation/DECISION_01_PRODUCTION_READINESS.md` |
| BP-SEC-04 | `ENTITY_TO_TABLE[entity] \|\| (entity + 's')` → nội suy tên bảng từ user input | Bỏ fallback; whitelist cố định; entity lạ → `Invalid entity`, không đụng DB | `routes/api/sync.js` |
| BP-SEC-05 | `GET /api/settings` trả toàn bộ settings kể cả secret | Lọc key `*secret*`, `*api_key*`, `*token*`, `*password*`, `*private_key*` | `routes/api/settings.js` |
| BP-SEC-06 | Nginx public proxy toàn bộ `/api/*` | **Không** sửa Nginx production. Tạo cấu hình đề xuất + test plan trong `deploy/nginx/` | `deploy/nginx/beerpos.proposed.conf` (mới) + tài liệu |

### 3.2. BeerZaloHub

| ID | Root cause | Hướng sửa | File dự kiến |
|---|---|---|---|
| HZ-SEC-01 | `resolveNotificationTarget()` chỉ dùng để kiểm tra `sendable`, nhưng gửi đi `job.conversationId` cũ | So khớp `target.conversationId` với `job.conversationId` ngay trước lúc gửi; lệch → `skipped` + audit + mã lý do `MAPPING_CHANGED`; **không** tự chuyển sang nhóm mới | `src/notifications/job-processor.js`, `src/notifications/states.js` |
| HZ-SEC-03 | `new Zalo()` không truyền `logging:false` → `console.log` ghi UID/cookie/nội dung tin ra stdout, bypass redaction của Pino | `new Zalo({ logging: false })` ở cả QR-login và restore-session | `apps/zalo-connector/src/connector/zca-adapter.js` |
| HZ-SEC-04 | `restoreStoredSession()` và `startKeepAlive()` không kiểm tra kill-switch | Kiểm tra `killSwitch.mayInitialiseRealSender()` trước cả hai; OFF → tuyệt đối không gọi tài khoản Zalo thật | `apps/zalo-connector/src/server/index.js` |

---

## 4. Nguyên tắc thực hiện

1. **TDD bắt buộc**: mỗi P0 có ≥1 regression test viết TRƯỚC, phải thấy FAIL (đúng lý do) rồi mới sửa code.
2. **Không refactor hàng loạt**, không đổi nghiệp vụ đã xác minh đúng.
3. **Không chạm production**: không deploy, không restart, không migration production, không đổi secret/Nginx/mapping production, không gửi Zalo thật.
4. **Mỗi thay đổi cần tác động production** phải có backup plan + rollback plan.
5. **Dừng ở cuối Phase 1** và trình bày kết quả — không tự sang Phase 2.

---

## 5. Kiểm soát phạm vi (scope)

- Chỉ sửa file trong bảng §3.
- Mọi test mới đặt trong `tests/` (BeerPOS) và `tests/`, `apps/zalo-connector/test/` (BeerZaloHub).
- File untracked có sẵn ở `D:\BeerZaloHub` (`.cp-a-*.sh`, `deploy/pm2/ecosystem.production*.cjs`) **giữ nguyên**, không đụng tới.
- Không `git reset`, không `git checkout` phá thay đổi, không merge tự động.

---

## 6. Residual risk được ghi nhận (không giải quyết trong Phase 1)

| Rủi ro | Vì sao chưa xử lý | Lớp phòng thủ bù |
|---|---|---|
| `/api/sync/*` còn public (không token) | Service Worker/PWA không có phiên đăng nhập; chặn sẽ làm hỏng offline sync | Whitelist entity (BP-SEC-04) → chỉ ghi được vào 6 bảng nghiệp vụ; Nginx đề xuất giới hạn theo IP |
| CSRF không có token | `SameSite=Strict` + `HttpOnly` đã giảm thiểu; thêm token là thay đổi hợp đồng client | Đề xuất ghi nhận ở PRODUCTION_READINESS |
| CORS fallback `'*'` (BP-SEC-07, P2) | Ngoài phạm vi P0 | Ghi nhận |
| Zalo Personal API không chính thức | Theo quyết định B4 | Manual Group Relay là fallback |

---

## 7. Cổng kiểm thử (Test Gate)

BeerPOS: anonymous API denied · admin API permission · backup path traversal denied ·
restore denied without admin · settings secrets redacted · invalid sync entity rejected.

BeerZaloHub: mapping changed while job queued · old conversation never receives message ·
kill-switch blocks restore · kill-switch blocks keep-alive · zca-js logging disabled.

Bằng chứng chạy test được ghi vào `docs/remediation/DECISION_01_TEST_MATRIX.md`.
