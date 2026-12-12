#!/bin/bash
# ============================================================
# BeerPos Database Backup Script
# - Dump SQLite database using safe online backup API
# - Compress with gzip
# - Keep last 7 backups (server-side)
# - Reports file size + duration
# ============================================================

set -euo pipefail

# --- Config ---
APP_DIR="/var/www/beer-pos"
DB_FILE="$APP_DIR/database.sqlite"
BACKUP_DIR="$APP_DIR/backups"
LOG_FILE="$APP_DIR/logs/backup.log"
KEEP_COUNT=7

# --- Config off-site (tu file rieng, khong commit) ---
# Cho phep doi remote/giu luong ma khong sua script.
CONFIG_FILE="${BACKUP_ENV_FILE:-/etc/default/beerpos-backup}"
if [ -f "$CONFIG_FILE" ]; then
    # shellcheck disable=SC1090
    . "$CONFIG_FILE"
fi

# --- Ensure dirs ---
mkdir -p "$BACKUP_DIR" "$APP_DIR/logs"

# --- Logging ---
log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$LOG_FILE"
}

log "========================================="
log "Backup started"

# --- Validate source DB ---
if [[ ! -f "$DB_FILE" ]]; then
    log "ERROR: Database file not found: $DB_FILE"
    exit 1
fi

DB_SIZE=$(du -h "$DB_FILE" | cut -f1)
log "Source DB: $DB_FILE ($DB_SIZE)"

# --- Generate filename ---
TIMESTAMP=$(date '+%Y%m%d_%H%M%S')
BACKUP_FILE="$BACKUP_DIR/database_${TIMESTAMP}.sqlite.gz"

# --- SQLite online backup (.backup is atomic/safe) ---
TMP_SQLITE="$BACKUP_DIR/.tmp_${TIMESTAMP}.sqlite"
START=$(date +%s)

log "Running sqlite3 .backup..."
sqlite3 "$DB_FILE" ".backup '$TMP_SQLITE'"

# --- Verify backup integrity ---
INTEGRITY=$(sqlite3 "$TMP_SQLITE" "PRAGMA integrity_check;" 2>&1 || echo "FAIL")
if [[ "$INTEGRITY" != "ok" ]]; then
    log "ERROR: Integrity check failed: $INTEGRITY"
    rm -f "$TMP_SQLITE"
    exit 1
fi

# --- Compress ---
log "Compressing..."
gzip -9 -c "$TMP_SQLITE" > "$BACKUP_FILE"
rm -f "$TMP_SQLITE"

END=$(date +%s)
DUR=$((END - START))
BACKUP_SIZE=$(du -h "$BACKUP_FILE" | cut -f1)

log "Backup SUCCESS: $BACKUP_FILE ($BACKUP_SIZE) in ${DUR}s"

# --- Cleanup old backups (keep last $KEEP_COUNT) ---
cd "$BACKUP_DIR"
ls -t database_*.sqlite.gz 2>/dev/null | tail -n +$((KEEP_COUNT + 1)) | while read -r OLD; do
    log "Removing old backup: $OLD"
    rm -f "$OLD"
done

# --- Xoay vòng snapshot thô db_*.sqlite (do nguồn khác tạo, nếu có) ---
# Các file này KHÔNG được script này tạo; giữ 7 bản gần nhất để tránh phình đĩa.
ls -t db_*.sqlite 2>/dev/null | tail -n +$((KEEP_COUNT + 1)) | while read -r OLD_DB; do
    log "Removing old raw snapshot: $OLD_DB"
    rm -f "$OLD_DB"
done

# --- Đẩy backup RA NGOÀI MÁY CHỦ (rclone: Cloudflare R2 / S3 / Drive) ---
# Ổ đĩa VPS hỏng = mất cả app lẫn lịch sử nếu chỉ giữ bản local.
# NON-FATAL: lỗi offsite không được làm fail job backup local.
OFFSITE_REMOTE="${OFFSITE_REMOTE:-r2}"
OFFSITE_DIR="${OFFSITE_DIR:-beerpos-backups}"
OFFSITE_KEEP_DAYS="${OFFSITE_KEEP_DAYS:-30}"
if command -v rclone >/dev/null 2>&1; then
    if rclone listremotes 2>/dev/null | grep -q "^${OFFSITE_REMOTE}:"; then
        log "Uploading to ${OFFSITE_REMOTE}:${OFFSITE_DIR}/${BACKUP_FILE##*/} ..."
        # --s3-no-check-bucket: bucket đã tạo sẵn; tránh rclone gọi HeadBucket
        # (R2 trả 403 cho HeadBucket nếu token chỉ có quyền object).
        if rclone copy "$BACKUP_FILE" "${OFFSITE_REMOTE}:${OFFSITE_DIR}/" \
            --no-traverse --s3-no-check-bucket --retries 3 --low-level-retries 5 \
            2>&1 | tail -3; then
            log "Offsite upload OK"
            # Xác minh: file phải tồn tại off-site với đúng kích thước
            REMOTE_SIZE=$(rclone size "${OFFSITE_REMOTE}:${OFFSITE_DIR}/${BACKUP_FILE##*/}" \
                --json 2>/dev/null | sed -n 's/.*"bytes":\([0-9]*\).*/\1/p')
            LOCAL_SIZE=$(stat -c%s "$BACKUP_FILE" 2>/dev/null || echo 0)
            if [ -n "$REMOTE_SIZE" ] && [ "$REMOTE_SIZE" = "$LOCAL_SIZE" ]; then
                log "Offsite verify OK (${LOCAL_SIZE} bytes)"
            else
                log "WARN: offsite size mismatch local=$LOCAL_SIZE remote=${REMOTE_SIZE:-?}"
            fi
        else
            log "WARN: offsite upload FAILED (local backup still intact)"
        fi
        # Dọn bản offsite quá OFFSITE_KEEP_DAYS ngày
        rclone delete "${OFFSITE_REMOTE}:${OFFSITE_DIR}/" --min-age "${OFFSITE_KEEP_DAYS}d" \
            --s3-no-check-bucket 2>/dev/null || true
        log "Offsite retention: ${OFFSITE_KEEP_DAYS} days"
    else
        log "WARN: rclone remote '${OFFSITE_REMOTE}:' not configured - skip offsite"
    fi
else
    log "WARN: rclone not installed - skip offsite backup"
fi

# --- Summary ---
TOTAL=$(ls -1 database_*.sqlite.gz 2>/dev/null | wc -l)
log "Total backups retained: $TOTAL"
ls -lh "$BACKUP_DIR"/database_*.sqlite.gz | tail -n 5
log "========================================="

# --- Output full path for cron/scripting consumers ---
echo "$BACKUP_FILE"