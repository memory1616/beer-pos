#!/bin/bash
# ============================================================
# BeerPOS - Server-side deploy script (unified)
# ============================================================
# Ho tro 2 cach deploy:
#   A. Auto-deploy (webhook): git fetch + git reset --hard origin/main
#   B. Manual SCP (deploy_local.ps1): ~/beer-pos_new/ da co files
#
# Quy trinh:
#   0. Lock file - chong concurrent deploy
#   1. Phat hien cach deploy (HAS_NEW = co staging directory?)
#   2. Neu KHONG co staging: git fetch + git reset --hard origin/main
#   3. Backup current files
#   4. Copy tu staging (neu co) HOAC tu git working tree
#   5. Syntax check (node -c)
#   6. npm install (neu package.json doi)
#   7. Bump version.json, restart PM2, health check
#
# Signal handling:
#   - SIGHUP / SIGPIPE: cleanup + exit (tranh partial state)
#   - EXIT trap: remove lock file
# ============================================================

# NOTE: KHONG dùng 'set -o pipefail' - nó gây SIGPIPE khi output lớn
# (vd khi SCP upload nhieu files, ls -A in 300+ items)
# Thay vào đó, dung `|| true` cho các command pipe không critical.
set -eu

# Signal traps - cleanup neu bi interrupt
cleanup_on_signal() {
    local sig=$1
    err "Script interrupted by SIG$sig - cleaning up"
    # Lock file sẽ được trap EXIT xóa
    exit 130
}
trap 'cleanup_on_signal HUP' SIGHUP
trap 'cleanup_on_signal PIPE' SIGPIPE
trap 'cleanup_on_signal INT' SIGINT
trap 'cleanup_on_signal TERM' SIGTERM

# VPS_PATH - thư mục app trên server. Đặt qua env VPS_PATH_OVERRIDE nếu khác default.
# Mặc định: /var/www/beer-pos (production)
# Fallback: /root/beer-pos (cũ, nếu quên update)
VPS_PATH="${VPS_PATH_OVERRIDE:-}"
if [ -z "$VPS_PATH" ]; then
    if [ -d "/var/www/beer-pos" ]; then
        VPS_PATH="/var/www/beer-pos"
    elif [ -d "$HOME/beer-pos" ]; then
        VPS_PATH="$HOME/beer-pos"
    else
        VPS_PATH="$HOME/beer-pos"  # default fallback
    fi
fi
NEW_PATH="${VPS_PATH}_new"
BACKUP_DIR="$VPS_PATH/.backup"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
HEALTH_URL="http://127.0.0.1:3000/health"
GIT_BRANCH="${GIT_BRANCH:-main}"
LOCK_FILE="/tmp/beerpos-deploy.lock"
LOG_PREFIX="[DEPLOY $TIMESTAMP]"
DEPLOY_LOG="$VPS_PATH/logs/deploy.log"
DEPLOY_STATE_FILE="$VPS_PATH/logs/deploy-state.json"

# ---- Helpers ----
log()  { echo "$LOG_PREFIX $1"; }
ok()   { echo "$LOG_PREFIX [OK] $1"; }
warn() { echo "$LOG_PREFIX [WARN] $1"; }
err()  { echo "$LOG_PREFIX [ERROR] $1" >&2; }

# ── Ghi trạng thái deploy vào logs/deploy-state.json ──────────────────────
# ⚠️ QUAN TRỌNG: deploy.sh chạy `pm2 restart beer-pos` → giết chính process
# Node đang chạy webhook. Callback execFile trong server.js KHÔNG bao giờ
# được gọi → file state mãi mãi ở status='running' → /deploy/status và
# /health báo "đang deploy" vĩnh viễn (UI admin bị kẹt).
#
# → deploy.sh tự ghi trạng thái cuối cùng. Khi Node restart, nó đọc file này
#   và thấy đúng kết quả thật (success/failed).
write_deploy_state() {
    local status="$1"
    local error_msg="${2:-}"
    if ! command -v node >/dev/null 2>&1; then
        return 0
    fi
    mkdir -p "$(dirname "$DEPLOY_STATE_FILE")"
    node -e '
const fs = require("fs");
const path = process.argv[1];
const status = process.argv[2];
const errorMsg = process.argv[3] || null;
let state = {};
try { state = JSON.parse(fs.readFileSync(path, "utf8")) || {}; } catch (e) { state = {}; }
state.status = status;
state.finished_at = new Date().toISOString();
state.error = errorMsg;
if (status === "success") { state.rate_limit_until = Date.now() + 30000; }
fs.writeFileSync(path, JSON.stringify(state, null, 2));
' "$DEPLOY_STATE_FILE" "$status" "$error_msg" 2>/dev/null || true
    log "   deploy-state.json -> status=$status"

    # Cảnh báo chủ quán khi deploy thất bại (qua endpoint nội bộ của app).
    # App có thể đang chết ở điểm này → gửi lỗi thì bỏ qua, watchdog là lưới sau.
    if [ "$status" = "failed" ]; then
        local ops_secret=""
        if [ -f "$VPS_PATH/.env" ]; then
            ops_secret=$(grep -E '^OPS_ALERT_SECRET=' "$VPS_PATH/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r' || true)
        fi
        if [ -n "$ops_secret" ]; then
            local alert_body
            alert_body=$(printf '{"key":"deploy-failed","text":"🚨 BeerPOS DEPLOY THẤT BẠI trên %s: %s"}' \
                "$(hostname -s 2>/dev/null || echo vps)" \
                "$(echo "${error_msg:-không rõ}" | sed 's/"/\\"/g; s/\\/\\\\/g')")
            curl -sf -m 15 -X POST -H 'Content-Type: application/json' \
                -H "X-Ops-Alert-Secret: $ops_secret" \
                -d "$alert_body" "http://127.0.0.1:3000/internal/ops-alert" >/dev/null 2>&1 || true
            log "   ops-alert (deploy failed) đã thử gửi"
        fi
    fi
}

# Append to log file
log_to_file() {
    mkdir -p "$(dirname "$DEPLOY_LOG")"
    echo "$LOG_PREFIX $1" >> "$DEPLOY_LOG"
}

# ---- 0. Lock (chong concurrent deploy) ----
if [ -f "$LOCK_FILE" ]; then
    OLD_PID=$(cat "$LOCK_FILE" 2>/dev/null || echo "")
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
        err "Another deploy is running (PID $OLD_PID). Exit."
        exit 99
    fi
    warn "Stale lock file found - removing"
    rm -f "$LOCK_FILE"
fi
echo $$ > "$LOCK_FILE"
trap 'rm -f "$LOCK_FILE"' EXIT

echo ""
echo "================================================"
echo "  BeerPOS Auto Deploy - $TIMESTAMP"
echo "================================================"

# ---- 1. Sanity check ----
if [ ! -d "$VPS_PATH" ]; then
    err "$VPS_PATH not found. Is this run on the server?"
    exit 1
fi
ok "Server: $(hostname)  Path: $VPS_PATH"
log_to_file "Deploy started - $(date)"

# ---- 0.5 Bootstrap SSH key (one-time, idempotent) ----
# Cho phep may local goi lai SSH bang key thay vi password.
# Key duoc lay tu file <repo>/deploy/deploy_bootstrap_key.pub.
#
# ⚠️ SECURITY: key nao da bi COMMIT vao repo public KHONG duoc cai lai.
#    Private key tuong ung da bi thu hoi khoi may chu (authorized_keys).
#    Script nay chi cai key moi, tu choi key da bi lo.
BOOTSTRAP_PUB="$VPS_PATH/deploy/deploy_bootstrap_key.pub"
# Fingerprint cua key bi lo (cursor_deploy_key) — KHONG bao gio duoc them lai
LEAKED_KEY_FP='SHA256:qhojEgvCkgKefZkKLq37QdhHjffwP5ZyZ9WeFHd/lGg'
if [ -f "$BOOTSTRAP_PUB" ]; then
    BOOTSTRAP_KEY=$(grep -vE '^\s*(#|$)' "$BOOTSTRAP_PUB" | head -1)
    if [ -n "$BOOTSTRAP_KEY" ]; then
        # Bo qua key bi lo
        BOOTSTRAP_FP=$(printf '%s\n' "$BOOTSTRAP_KEY" | ssh-keygen -lf - 2>/dev/null | awk '{print $2}')
        if [ "$BOOTSTRAP_FP" = "$LEAKED_KEY_FP" ]; then
            log "[0/7] Bootstrap key bi lo — BO QUA (khong them vao authorized_keys)"
            log_to_file "Bootstrap key skipped (leaked key refused)"
        else
            mkdir -p /root/.ssh
            chmod 700 /root/.ssh
            touch /root/.ssh/authorized_keys
            chmod 600 /root/.ssh/authorized_keys
            if ! grep -qF "$BOOTSTRAP_KEY" /root/.ssh/authorized_keys 2>/dev/null; then
                echo "$BOOTSTRAP_KEY" >> /root/.ssh/authorized_keys
                log "[0/7] Bootstrap SSH key installed to /root/.ssh/authorized_keys"
                log_to_file "Bootstrap SSH key installed"
            else
                log "[0/7] Bootstrap SSH key already present"
            fi
        fi
    fi
fi

# ---- 0.6 Thu hoi key SSH da bi lo (idempotent) ----
# Key cu da commit vao repo public -> phai bi xoa khoi authorized_keys
if [ -f /root/.ssh/authorized_keys ]; then
    if ssh-keygen -lf /root/.ssh/authorized_keys 2>/dev/null | grep -qF "$LEAKED_KEY_FP"; then
        cp /root/.ssh/authorized_keys "/root/.ssh/authorized_keys.bak.$(date +%s)"
        sed -i '/cursor-agent@beer-pos/d' /root/.ssh/authorized_keys
        log "[0/7] Da thu hoi SSH key bi lo khoi authorized_keys"
        log_to_file "Revoked leaked SSH key from authorized_keys"
    fi
fi

# ---- 2. Phat hien cach deploy ----
HAS_NEW=0
# Check if staging directory has content (use 'find' instead of 'ls -A' for safety)
if [ -d "$NEW_PATH" ] && [ -n "$(find "$NEW_PATH" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
    HAS_NEW=1
    log "[1/7] Mode: MANUAL SCP - staging directory $NEW_PATH co files"
    # Limit output to first 10 items (may be huge otherwise)
    find "$NEW_PATH" -mindepth 1 -maxdepth 1 | head -10 | while IFS= read -r f; do
        ls -la "$f" 2>/dev/null | head -1
    done
else
    log "[1/7] Mode: GIT PULL - se fetch + reset tu origin/$GIT_BRANCH"
fi

# ---- 3. Git pull (neu khong co staging) ----
if [ "$HAS_NEW" = "0" ]; then
    log "[2/7] Git pull tu origin/$GIT_BRANCH..."
    cd "$VPS_PATH"

    # Dam bao la git repo
    if [ ! -d ".git" ]; then
        err "$VPS_PATH khong phai git repo. Khong the git pull."
        err "Hay chay manual SCP deploy (deploy_local.ps1) hoac init git repo."
        exit 1
    fi

    # Check git remote co san khong
    if ! git remote get-url origin >/dev/null 2>&1; then
        err "Git remote 'origin' chua duoc cau hinh"
        exit 2
    fi

    # Cau hinh git user (can thiet cho mot so operations)
    git config user.name  "BeerPOS Deploy"     2>/dev/null || true
    git config user.email "deploy@beerpos.local" 2>/dev/null || true

    # Git >= 2.35.2 "dubious ownership" -> chặn mọi lệnh git khi owner file
    # khác user đang chạy (hay gặp khi deploy bằng user khác root).
    git config --global --add safe.directory "$VPS_PATH" 2>/dev/null || true

    # Bảo đảm file nào cũng KHÔNG bị sửa trên đĩa bởi deploy.
    # `public/version.json` từng bị deploy.sh ghi đè (build id) → working tree
    # luôn dirty → `git pull --ff-only` bị chặn. Nay route /version.json tự
    # sinh runtime (xem server.js) nên deploy KHÔNG ghi file nào.
    # Lệnh dưới đây chỉ đảm bảo repo sạch trước khi reset.
    git checkout -- public/version.json 2>/dev/null || true

    # Luu commit hien tai de so sanh
    OLD_COMMIT=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
    log "   Current HEAD: $OLD_COMMIT"

    # ---- PRESERVE critical files truoc khi reset --hard ----
    # Git reset --hard se XOA toan bo files khong tracked trong git.
    # Critical files (env, db, config) can duoc backup va restore.
    #
    # ⚠️ CRITICAL — DATABASE (database.sqlite) KHÔNG ĐƯỢC restore từ snapshot!
    #   Lý do: giữa lúc `cp` snapshot và lúc `cp` lại, PM2 vẫn đang CHẠY và
    #   ghi vào DB. Khi `cp` snapshot cũ đè lên file DB đang mở:
    #     • mọi transaction commit sau thời điểm snapshot → MẤT VĨNH VIỄN
    #     • file -wal/-shm bị copy lệch → WAL frames hỏng → mất thêm dữ liệu
    #   Đây chính là nguyên nhân đơn hàng "tự biến mất" sau khi deploy.
    #
    #   → Chỉ backup DB để dự phòng (copy ra nơi khác, KHÔNG copy ngược lại).
    #   → Database trên server KHÔNG bị git quản lý → reset --hard không xóa nó.
    PRESERVE_BACKUP="/tmp/beerpos-preserve-$$"
    mkdir -p "$PRESERVE_BACKUP"
    log "   Preserving critical files -> $PRESERVE_BACKUP"

    # Critical files can preserve (exists on server but not in git)
    PRESERVE_FILES=(
        ".env"
        ".env.production"
        ".env.local"
        ".env.*.local"
        "ecosystem.config.js"
        "version.json"
        ".pm2/"
    )
    # Critical directories can preserve
    PRESERVE_DIRS=(
        "logs/"
        ".backup/"
    )

    for f in "${PRESERVE_FILES[@]}"; do
        if [ -e "$f" ]; then
            cp -r "$f" "$PRESERVE_BACKUP/" 2>/dev/null && log "     preserved: $f"
        fi
    done
    for d in "${PRESERVE_DIRS[@]}"; do
        if [ -e "$d" ]; then
            cp -r "$d" "$PRESERVE_BACKUP/" 2>/dev/null && log "     preserved dir: $d"
        fi
    done

    # ---- BACKUP DATABASE (dự phòng, KHÔNG restore) ----
    # Chỉ tạo bản sao lưu để phục hồi thủ công nếu cần. KHÔNG copy ngược
    # lại database.sqlite sau khi reset (xem giải thích ở trên).
    #
    # ⚠️ Dùng `VACUUM INTO` (không dùng `cp`) vì DB ở chế độ WAL:
    #   `cp database.sqlite` chỉ copy các page ĐÃ CHECKPOINT — mất đơn hàng
    #   mới nhất. `VACUUM INTO` tạo file chứa TOÀN BỘ dữ liệu đã commit.
    DB_SAFETY_DIR="/tmp/beerpos-db-safety-$TIMESTAMP"
    mkdir -p "$DB_SAFETY_DIR"
    for dbfile in database.sqlite database_live.sqlite; do
        if [ -f "$dbfile" ]; then
            if command -v sqlite3 >/dev/null 2>&1; then
                sqlite3 "$dbfile" ".backup '$DB_SAFETY_DIR/$dbfile'" 2>/dev/null \
                    && log "     db safety copy (VACUUM/.backup): $dbfile -> $DB_SAFETY_DIR (KHONG restore)"
            fi
            # Copy thô làm fallback (có thể thiếu dữ liệu trong WAL, chỉ để
            # dự phòng khi không có sqlite3 trên máy).
            cp "$dbfile" "$DB_SAFETY_DIR/$dbfile.raw" 2>/dev/null \
                && log "     db raw fallback copy: $dbfile.raw"
        fi
    done

    # ---- GHI NHẬN SỐ ĐƠN TRƯỚC DEPLOY (để phát hiện mất dữ liệu) ----
    # Đọc TRỰC TIẾP từ file DB đang chạy (sqlite3 tự đọc cả WAL).
    # Nếu sau deploy số đơn GIẢM → deploy đã làm mất dữ liệu → ABORT.
    SALES_COUNT_BEFORE=""
    if command -v sqlite3 >/dev/null 2>&1 && [ -f "$VPS_PATH/database.sqlite" ]; then
        SALES_COUNT_BEFORE=$(sqlite3 "$VPS_PATH/database.sqlite" \
            "SELECT COUNT(*) FROM sales;" 2>/dev/null || echo "")
        [ -n "$SALES_COUNT_BEFORE" ] && log "   Sales count truoc deploy: $SALES_COUNT_BEFORE"
    fi

    # Fetch tu remote
    log "   git fetch origin $GIT_BRANCH..."
    if ! git fetch origin "$GIT_BRANCH" 2>&1 | tail -5; then
        err "git fetch FAILED. Kiem tra SSH key (github) hoac network"
        err "Test: ssh -T git@github.com"
        exit 2
    fi

    # Reset ve origin/main (hard reset de dam bao working tree khop remote)
    log "   git reset --hard origin/$GIT_BRANCH..."
    if ! git reset --hard "origin/$GIT_BRANCH" 2>&1 | tail -5; then
        err "git reset FAILED"
        exit 2
    fi

    # ---- RESTORE critical files sau khi reset ----
    # ⚠️ KHÔNG restore database.sqlite / -wal / -shm ở đây!
    #   Xem giải thích ở khối PRESERVE phía trên: restore DB trong lúc PM2
    #   đang chạy sẽ xóa vĩnh viễn các đơn hàng được tạo trong lúc deploy.
    log "   Restoring critical files..."
    for f in "${PRESERVE_FILES[@]}"; do
        src="$PRESERVE_BACKUP/$f"
        if [ -e "$src" ]; then
            # Make sure parent directory exists
            mkdir -p "$(dirname "$f")" 2>/dev/null
            cp -r "$src" "$f" 2>/dev/null && log "     restored: $f"
        fi
    done
    for d in "${PRESERVE_DIRS[@]}"; do
        src="$PRESERVE_BACKUP/$d"
        if [ -e "$src" ]; then
            cp -r "$src" . 2>/dev/null && log "     restored dir: $d"
        fi
    done
    rm -rf "$PRESERVE_BACKUP"

    # ---- Safety net: đảm bảo database.sqlite vẫn tồn tại sau reset --hard ----
    # database.sqlite KHÔNG được git track (.gitignore loại *.sqlite) → reset
    # --hard không xóa. Nhưng nếu file biến mất (vd do thao tác tay), deploy
    # phải ABORT thay vì khởi tạo DB rỗng và âm thầm làm mất dữ liệu.
    if [ ! -f "$VPS_PATH/database.sqlite" ] && [ -f "$DB_SAFETY_DIR/database.sqlite" ]; then
        err "database.sqlite MISSING sau git reset - phuc hoi tu db safety copy"
        cp "$DB_SAFETY_DIR/database.sqlite" "$VPS_PATH/database.sqlite" 2>/dev/null \
            && log "     RESTORED database.sqlite from safety copy"
    fi
    if [ ! -f "$VPS_PATH/database.sqlite" ]; then
        err "database.sqlite KHONG TON TAI - ABORT deploy (khong tao DB rong)"
        log_to_file "Deploy ABORTED - database.sqlite missing"
        write_deploy_state "failed" "database.sqlite missing - deploy aborted"
        exit 7
    fi
    ok "Database present sau reset (KHONG restore tu snapshot)"

    # ---- Safety net #2: phát hiện MẤT DỮ LIỆU (đơn hàng bị "biến mất") ----
    # So số đơn hàng TRƯỚC và SAU git reset. Nếu giảm → deploy đã làm mất dữ liệu
    # (thường do copy DB trong lúc PM2 còn chạy, hoặc WAL bị hỏng).
    # Khi đó: ABORT + KHÔNG restart PM2 (giữ app đang chạy) + cảnh báo admin.
    if [ -n "$SALES_COUNT_BEFORE" ] && command -v sqlite3 >/dev/null 2>&1; then
        SALES_COUNT_AFTER=$(sqlite3 "$VPS_PATH/database.sqlite" \
            "SELECT COUNT(*) FROM sales;" 2>/dev/null || echo "")
        if [ -n "$SALES_COUNT_AFTER" ] && [ "$SALES_COUNT_AFTER" -lt "$SALES_COUNT_BEFORE" ]; then
            LOST=$((SALES_COUNT_BEFORE - SALES_COUNT_AFTER))
            err "MAT DU LIEU: so don giam $SALES_COUNT_BEFORE -> $SALES_COUNT_AFTER (mat $LOST don)"
            err "Deploy ABORTED - KHONG restart PM2 de giu nguyen app dang chay."
            err "Kiem tra: $DB_SAFETY_DIR (ban sao luu dung de phuc hoi thu cong)"
            log_to_file "Deploy ABORTED - data loss detected ($SALES_COUNT_BEFORE -> $SALES_COUNT_AFTER)"
            write_deploy_state "failed" "Data loss detected - deploy aborted"
            exit 8
        fi
        log "   Sales count sau reset: ${SALES_COUNT_AFTER:-N/A} (khong giam - OK)"
    fi

    NEW_COMMIT=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
    log "   New HEAD:     $NEW_COMMIT"
    if [ "$OLD_COMMIT" = "$NEW_COMMIT" ]; then
        log "   Khong co commit moi (HEAD khong doi) - skip phan con lai"
        ok "Nothing to deploy - code da la moi nhat"
        log_to_file "Deploy skipped - no new commits"
        write_deploy_state "success"
        exit 0
    fi
    ok "Git pull xong: $OLD_COMMIT -> $NEW_COMMIT"
    log_to_file "Git pull: $OLD_COMMIT -> $NEW_COMMIT"
else
    log "[2/7] Skip git pull (manual mode - da co staging files)"
    cd "$VPS_PATH"
    OLD_COMMIT=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
fi

# ---- 4. Backup current state ----
log ""
log "[3/7] Backing up current files to $BACKUP_DIR ..."
mkdir -p "$BACKUP_DIR"

# Files can backup (gom nhom: server entry, db, views, public/js, routes)
BACKUP_FILES=(
    "server.js"
    "database.js"
    "database/migration.js"
    "package.json"
    "ecosystem.config.js"
    ".env"
    "views/qr-settings.html"
    "views/sales.html"
    "views/dashboard.html"
    "views/promo-settings.html"
    "views/customer-detail.html"
    "public/js/sales.js"
    "public/js/layout.js"
    "public/version.json"
    "routes/api/settings.js"
    "routes/api/sales.js"
    "routes/api/driverStaff.js"
    "routes/api/admin.js"
    "src/services/DriverStaffService.js"
    "database/migrations/044_driver_staff_salary.js"
    "views/sales-staff.html"
)

BACKUP_COUNT=0
for f in "${BACKUP_FILES[@]}"; do
    if [ -f "$VPS_PATH/$f" ]; then
        base=$(basename "$f")
        parent=$(dirname "$f" | tr '/' '_')
        suffix="${parent}_${base}"
        cp "$VPS_PATH/$f" "$BACKUP_DIR/${suffix}.bak.$TIMESTAMP"
        BACKUP_COUNT=$((BACKUP_COUNT + 1))
    fi
done
ok "Backup xong: $BACKUP_COUNT files"

# Cleanup old backups (>50 files)
OLD_BACKUPS=$(ls -t "$BACKUP_DIR"/*.bak.* 2>/dev/null | tail -n +51 || true)
if [ -n "$OLD_BACKUPS" ]; then
    echo "$OLD_BACKUPS" | xargs -r rm -f
    log "   Cleanup: removed $(echo "$OLD_BACKUPS" | wc -l) old backups"
fi

# ---- 5. Deploy new files ----
log ""
log "[4/7] Deploying new files..."
if [ "$HAS_NEW" = "1" ]; then
    # CRITICAL: Never overwrite beer.db / database.sqlite (the actual database)
    # Also exclude sensitive / generated files
    EXCLUDE_DIRS="node_modules .git coverage .backup backups __pycache__ logs .husky .cursor deploy scripts"
    EXCLUDE_FILES="beer.db database.sqlite database.sqlite-shm database.sqlite-wal database_live.sqlite database_check.sqlite database_server.sqlite database_new.sqlite temp_restore.db package-lock.json *.bak *.pem *.key *.gz *.zip *.tar"

    cd "$NEW_PATH"

    # Use 'find' instead of 'ls -A' for safety with large directories.
    # 'find -maxdepth 1' lists only top-level (no recursion), avoids issues with:
    #   - 'ls -A' breaking on filenames with spaces/special chars
    #   - 'set -o pipefail' causing SIGPIPE on large output
    #   - command substitution size limits
    while IFS= read -r item; do
        # find in ra "./ten_file" -> strip leading "./"
        item="${item#./}"

        # Skip excluded items
        skip=0
        for ex_dir in $EXCLUDE_DIRS; do
            if [ "$item" = "$ex_dir" ]; then
                skip=1
                break
            fi
        done
        if [ "$skip" = "0" ]; then
            for ex_file in $EXCLUDE_FILES; do
                # shellcheck disable=SC2254
                case "$item" in
                    $ex_file)
                        skip=1
                        ;;
                esac
            done
        fi
        if [ "$skip" = "1" ]; then
            log "   skip:  $item (protected)"
            continue
        fi

        src="$NEW_PATH/$item"
        dst="$VPS_PATH/$item"
        if [ -d "$src" ]; then
            mkdir -p "$dst"
            # Copy contents, do not delete existing files in dst
            cp -r "$src"/. "$dst"/
            log "   dir:  $item/"
        else
            cp "$src" "$dst"
            log "   file: $item"
        fi
    done < <(find . -mindepth 1 -maxdepth 1 -printf '%f\n' | sort)

    # Safety: NEVER touch the actual database file
    if [ -f "$NEW_PATH/database.sqlite" ] || [ -f "$NEW_PATH/beer.db" ]; then
        warn "   database file in staging - IGNORED (live DB is on server)"
    fi
else
    # Git pull mode: files da duoc reset ve dung HEAD
    cd "$VPS_PATH"
    if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
        warn "Working tree co uncommitted changes - se bi mat khi restart:"
        git status --short | head -20
    fi
    log "   (no copy step - files o trang thai git clean)"
fi
ok "Files deployed"
log_to_file "Files deployed"

# ---- 6. Syntax check ----
log ""
log "[5/7] Syntax checking Node files..."
cd "$VPS_PATH"
SYNTAX_ERROR=0
SYNTAX_FILES=("server.js" "database.js" "database/migration.js")
for js in "${SYNTAX_FILES[@]}"; do
    if [ -f "$js" ]; then
        if ! node -c "$js" 2>/dev/null; then
            err "SYNTAX ERROR: $js"
            log "   Restoring from backup..."
            # Find latest backup with matching name
            base=$(basename "$js")
            LATEST=$(ls -t "$BACKUP_DIR"/*"${base}".bak.* 2>/dev/null | head -1 || true)
            if [ -n "$LATEST" ]; then
                cp "$LATEST" "$VPS_PATH/$js"
                ok "   Restored $js from $LATEST"
            else
                err "   No backup found for $js - manual fix needed"
            fi
            SYNTAX_ERROR=1
        else
            ok "   $js"
        fi
    fi
done

# Check all routes/*.js and middleware/*.js too (lightweight check)
for js in routes/*.js middleware/*.js; do
    if [ -f "$js" ]; then
        if ! node -c "$js" 2>/dev/null; then
            err "SYNTAX ERROR: $js"
            SYNTAX_ERROR=1
        fi
    fi
done

if [ "$SYNTAX_ERROR" = "1" ]; then
    err "Syntax errors found - deploy ABORTED"
    log_to_file "Deploy ABORTED - syntax errors"
    write_deploy_state "failed" "Syntax errors - deploy aborted"
    exit 3
fi

# ---- 7. npm install (neu package.json doi) ----
log ""
log "[6/7] Checking dependencies..."
if [ -f "$VPS_PATH/package.json" ]; then
    PKG_HASH_OLD=""
    PKG_HASH_NEW=$(sha256sum "$VPS_PATH/package.json" | cut -d' ' -f1)

    # Find latest backup of package.json
    LATEST_PKG_BAK=$(ls -t "$BACKUP_DIR"/*"package.json".bak.* 2>/dev/null | head -1 || true)
    if [ -n "$LATEST_PKG_BAK" ] && [ -f "$LATEST_PKG_BAK" ]; then
        PKG_HASH_OLD=$(sha256sum "$LATEST_PKG_BAK" | cut -d' ' -f1)
    fi

    if [ "$PKG_HASH_OLD" != "$PKG_HASH_NEW" ]; then
        log "   package.json changed - running npm install --production..."
        cd "$VPS_PATH"
        if ! npm install --production --no-audit --no-fund 2>&1 | tail -15; then
            err "npm install FAILED"
            log_to_file "Deploy FAILED - npm install error"
            write_deploy_state "failed" "npm install failed"
            exit 4
        fi
        # better-sqlite3 needs rebuild for the Node binary
        npm rebuild better-sqlite3 2>&1 | tail -5 || warn "npm rebuild better-sqlite3 skipped"
        ok "npm install xong"
        log_to_file "npm install completed"
    else
        ok "   package.json unchanged - skip npm install"
    fi
else
    warn "package.json khong tim thay - skip"
fi

# ---- 8. Bump version.json + restart PM2 + health check ----
log ""
log "[7/7] Cleanup + restart PM2..."

# KHÔNG ghi đè `public/version.json` nữa!
# Lý do: file này ĐANG được git track → mỗi lần deploy làm working tree
# server bị "dirty" → `git pull --ff-only` sau đó bị chặn với lỗi
# "Cannot fast-forward your working tree".
#
# Nay server tự sinh `build`/`date` runtime qua route /version.json
# (xem server.js), nên deploy không cần đụng file nào trên đĩa.
# BUILD_ID vẫn được set để PM2 restart tạo ra build id mới.
BUILD_ID="$(date +%Y%m%d%H%M%S)"
# Export để `pm2 restart --update-env` truyền BUILD_ID xuống process Node
export BUILD_ID
log "   build id (runtime) -> $BUILD_ID"

# Clean staging directory
if [ "$HAS_NEW" = "1" ]; then
    rm -rf "$NEW_PATH"
    log "   Removed $NEW_PATH"
fi

# Verify pm2 is installed
if ! command -v pm2 >/dev/null 2>&1; then
    err "pm2 not found. Install with: npm install -g pm2"
    exit 5
fi

# Restart PM2 - prefer ecosystem.config.js if available
log "   pm2 restart beer-pos..."
if [ -f "$VPS_PATH/ecosystem.config.js" ]; then
    if ! pm2 restart ecosystem.config.js --update-env 2>&1 | tail -10; then
        err "pm2 restart FAILED (ecosystem.config.js)"
        log_to_file "Deploy FAILED - pm2 restart error"
        write_deploy_state "failed" "pm2 restart failed (ecosystem.config.js)"
        exit 5
    fi
else
    if ! pm2 restart beer-pos --update-env 2>&1 | tail -10; then
        err "pm2 restart FAILED"
        log_to_file "Deploy FAILED - pm2 restart error"
        write_deploy_state "failed" "pm2 restart failed"
        exit 5
    fi
fi

# Wait for app to come up
sleep 4

# Health check
log ""
log "=== Health check ==="
pm2 status | grep beer-pos || true

HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" --max-time 5 "$HEALTH_URL" 2>/dev/null || echo "000")
if [ "$HTTP_CODE" = "200" ]; then
    ok "Health: OK ($HEALTH_URL -> 200)"
    log_to_file "Health check OK"
    write_deploy_state "success"
else
    err "Health: FAILED ($HEALTH_URL -> $HTTP_CODE)"
    err "Check: pm2 logs beer-pos --lines 50"
    log_to_file "Deploy FAILED - health check returned $HTTP_CODE"
    write_deploy_state "failed" "Health check returned $HTTP_CODE"
    exit 6
fi

# ---- 8. Deploy gateway Zalo (service riêng, PM2 riêng) -------------------
# Gateway chay bang process rieng (`beerpos-zalo-gateway`) nen `git reset --hard`
# o tren DA cap nhat source cua no, nhung process van chay code CU.
# -> Phai deploy lai rieng gateway de process moi nap source moi.
#
# KHONG dung co che PRESERVE_DIRS cho gateway: file `.env`, `node_modules/`,
# `data/`, `logs/` da duoc .gitignore nen `git reset --hard` khong cham vao,
# va viec copy nguoc source cu se lam mat code moi.
GATEWAY_DIR="$VPS_PATH/beerpos-zalo-gateway"
if [ -f "$GATEWAY_DIR/deploy.sh" ]; then
    log ""
    log "=== Deploying Zalo gateway (beerpos-zalo-gateway) ==="
    # ⚠️ Phải CHẠY VỚI ENV SẠCH: deploy.sh này kế thừa env của beer-pos
    # (PORT=3000, HOST=0.0.0.0, DATABASE_PATH=...), rồi gateway/deploy.sh gọi
    # `pm2 restart ecosystem.config.js --update-env` → PM2 bơm thẳng các biến
    # đó vào gateway. Gateway/config của nó KHÔNG override env có sẵn, nên
    # PORT=3000 thắng PORT=3100 trong .env → EADDRINUSE, crash loop 60+ lần
    # (đã xảy ra thật 2026-12-12). Bỏ các biến này để gateway tự đọc .env.
    if env -u PORT -u HOST -u DATABASE_PATH -u NODE_ENV -u TZ \
        bash "$GATEWAY_DIR/deploy.sh" >>"$DEPLOY_LOG" 2>&1; then
        ok "Gateway deployed - pm2 beerpos-zalo-gateway online"
        log_to_file "Gateway deployed OK"
    else
        # KHONG abort deploy app chinh: app van chay binh thuong, gateway
        # co the tam thoi hong va khong gan voi luong giao dich chinh.
        warn "Gateway deploy FAILED - app chinh van OK. Kiem tra: pm2 logs beerpos-zalo-gateway"
        log_to_file "Gateway deploy FAILED (non-fatal)"
    fi
else
    log "   (khong co beerpos-zalo-gateway/deploy.sh - bo qua)"
fi

# Final commit hash
NEW_COMMIT=$(cd "$VPS_PATH" && git rev-parse HEAD 2>/dev/null || echo "unknown")
echo ""
echo "================================================"
ok "DEPLOY SUCCESS - $TIMESTAMP"
ok "Old HEAD: $OLD_COMMIT"
ok "New HEAD: $NEW_COMMIT"
echo "================================================"
log_to_file "Deploy SUCCESS - $OLD_COMMIT -> $NEW_COMMIT"
