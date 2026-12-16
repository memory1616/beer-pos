#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Chay restore drill hang thang va BAO DONG khi that bai.
#
# Muc dich: backup chi co gia tri neu khoi phuc duoc. Neu backup hong, phai biet
# trong vong 1 thang, khong phai 6 thang sau moi phat hien.
#
# Cai dat cron (03:00 ICT ngay 2 hang thang = 20:00 UTC ngay 1):
#   0 20 1 * * /usr/local/bin/monthly-restore-drill.sh >/dev/null 2>&1
#
# Cau hinh (tuy chon, trong /etc/default/beerpos-backup):
#   ALERT_WEBHOOK_URL=https://...   # POST JSON {text: "..."} (Zalo OA / Telegram / Slack)
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

LOG=/var/www/beer-pos/logs/restore-drill-cron.log
STATUS_DIR=/var/www/beer-pos/logs
FAIL_MARKER="$STATUS_DIR/restore-drill.FAILED"
DRILL=/opt/beerpos-ops/restore-drill.sh

# Config cua backup script (OFFSITE_REMOTE, OFFSITE_DIR, ALERT_WEBHOOK_URL...)
CONFIG_FILE="${BACKUP_ENV_FILE:-/etc/default/beerpos-backup}"
if [ -f "$CONFIG_FILE" ]; then
    # shellcheck disable=SC1090
    . "$CONFIG_FILE"
fi
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >> "$LOG"; }

alert() {
    # Gui canh bao neu co webhook; luon ghi log du co hay khong.
    local MSG="$1"
    log "ALERT: $MSG"
    if [ -n "$ALERT_WEBHOOK_URL" ]; then
        local BODY
        BODY=$(printf '{"text":"%s"}' "$(echo "$MSG" | sed 's/"/\\"/g')")
        if curl -sf -m 15 -X POST -H 'Content-Type: application/json' \
            -d "$BODY" "$ALERT_WEBHOOK_URL" >/dev/null 2>&1; then
            log "webhook sent OK"
        else
            log "WARN: webhook FAILED (kiem tra ALERT_WEBHOOK_URL)"
        fi
    else
        local ALERT_JS="${APP_DIR:-/var/www/beer-pos}/scripts/ops/send-ops-alert.js"
        if [ -f "$ALERT_JS" ] && node "$ALERT_JS" "$MSG" >> "$LOG" 2>&1; then
            log "zalo alert sent OK"
        else
            log "chua gui duoc canh bao ra ngoai VPS"
        fi
    fi
}

HOSTNAME_S=$(hostname -s 2>/dev/null || echo vps)
log "=============== RESTORE DRILL BAT DAU ==============="

if [ ! -x "$DRILL" ]; then
    alert "[$HOSTNAME_S] Restore drill KHONG CHAY DUOC: thieu $DRILL"
    echo "restore drill script missing at $DRILL" > "$FAIL_MARKER"
    exit 1
fi

OUT=$("$DRILL" 2>&1)
RC=$?

# Ghi toan bo output de con doc lai duoc
printf '%s\n' "$OUT" >> "$LOG"

if [ $RC -ne 0 ] || ! printf '%s' "$OUT" | grep -q 'RESTORE DRILL PASS'; then
    alert "[$HOSTNAME_S] RESTORE DRILL THAT BAI - backup off-site co the khong khoi phuc duoc. Xem $LOG"
    printf '%s\n' "$OUT" > "$FAIL_MARKER"
    log "=============== THAT BAI (rc=$RC) ==============="
    exit 1
fi

# Thanh cong: xoa marker loi cu (neu co) va ghi moc thoi gian
rm -f "$FAIL_MARKER"
date -Is > "$STATUS_DIR/restore-drill.last-ok"
SUMMARY=$(printf '%s' "$OUT" | grep -E 'integrity_check|doanh thu|ban ghi moi nhat' | tr '\n' ' ')
log "PASS - $SUMMARY"
log "=============== THANH CONG ==============="
exit 0
