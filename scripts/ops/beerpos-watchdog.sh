#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Watchdog mo rong: giu app + gateway chay VA canh bao khi co su co.
#
# Khac ban cu:
#   - Theo doi CA HAI: beer-pos (3000) va beerpos-zalo-gateway (3100)
#   - Kiem HTTP health that (pm2 "online" van co the treo khong tra loi)
#   - Canh bao (ALERT_WEBHOOK_URL) khi: restart, chet, health fail
#   - Khong gui Zalo OA. Zalo dang dung la Zalo ca nhan theo khach.
#   - Chong spam: chi canh bao lai sau COOLDOWN giay cho cung 1 su co
#
# Cron: */5 * * * *
# Cau hinh: /etc/default/beerpos-backup  (ALERT_WEBHOOK_URL)
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

LOG=/var/log/beerpos-watchdog.log
STATE_DIR=/var/lib/beerpos-watchdog
COOLDOWN=3600   # giay - khong lap lai cung canh bao trong 1 gio
MEM_LIMIT=600   # MB

CONFIG_FILE="${BACKUP_ENV_FILE:-/etc/default/beerpos-backup}"
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"
# Đường chính (2026-12-26): gọi endpoint nội bộ của app để gửi qua kênh
# Telegram/Zalo OA/webhook đã cấu hình ở trang Cảnh báo vận hành.
OPS_ALERT_URL="${OPS_ALERT_URL:-http://127.0.0.1:3000/internal/ops-alert}"
OPS_ALERT_SECRET="${OPS_ALERT_SECRET:-}"
BEERPOS_ENV_FILE="${BEERPOS_ENV_FILE:-/var/www/beer-pos/.env}"
if [ -z "$OPS_ALERT_SECRET" ] && [ -f "$BEERPOS_ENV_FILE" ]; then
    OPS_ALERT_SECRET=$(grep -E '^OPS_ALERT_SECRET=' "$BEERPOS_ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r' || true)
fi

mkdir -p "$STATE_DIR"
HOST=$(hostname -s 2>/dev/null || echo vps)

log() { echo "[$(date '+%F %T')] $*" >> "$LOG"; }

# Canh bao co chong spam: $1 = khoa su co, $2 = noi dung
alert() {
    local KEY="$1" MSG="$2"
    local MARK="$STATE_DIR/alert-$KEY"
    local NOW KEEP=0
    NOW=$(date +%s)
    if [ -f "$MARK" ]; then
        local LAST
        LAST=$(cat "$MARK" 2>/dev/null || echo 0)
        KEEP=$(( LAST + COOLDOWN - NOW ))
    fi
    if [ "$KEEP" -gt 0 ]; then
        log "  (bo qua canh bao '$KEY' - con ${KEEP}s cooldown)"
        return 0
    fi
    echo "$NOW" > "$MARK"
    log "ALERT [$KEY]: $MSG"
    local BODY
    BODY=$(printf '{"key":"%s","text":"%s"}' "$KEY" "$(echo "$MSG" | sed 's/"/\\"/g; s/\\/\\\\/g')")
    if [ -n "$OPS_ALERT_SECRET" ]; then
        if curl -sf -m 15 -X POST -H 'Content-Type: application/json' \
            -H "X-Ops-Alert-Secret: $OPS_ALERT_SECRET" \
            -d "$BODY" "$OPS_ALERT_URL" >/dev/null 2>&1; then
            log "  ops-alert endpoint sent OK"
            return 0
        fi
        log "  WARN: ops-alert endpoint FAILED (app có thể đang chết - sẽ thử webhook dự phòng)"
    fi
    if [ -n "$ALERT_WEBHOOK_URL" ]; then
        local WBody
        WBody=$(printf '{"text":"%s"}' "$(echo "$MSG" | sed 's/"/\\"/g')")
        if curl -sf -m 15 -X POST -H 'Content-Type: application/json' \
            -d "$WBody" "$ALERT_WEBHOOK_URL" >/dev/null 2>&1; then
            log "  webhook sent OK"
        else
            log "  WARN: webhook FAILED"
        fi
    else
        log "  chua cau hinh kenh canh bao: dat OPS_ALERT_SECRET trong .env (hoac ALERT_WEBHOOK_URL)"
    fi
}

# Xoa marker khi su co da het -> lan sau loi lai canh bao ngay
clear_alert() { rm -f "$STATE_DIR/alert-$1"; }

pm2_field() {  # $1 = app, $2 = status|memory
    pm2 jlist 2>/dev/null | node -e "
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  try{const a=JSON.parse(s);const p=a.find(x=>x.name==='$1');
    if(!p){console.log('missing');return;}
    console.log('$2'==='status'?p.pm2_env.status:Math.round((p.monit&&p.monit.memory||0)/1048576));
  }catch(e){console.log('error');}
});"
}

check_app() {
    local NAME="$1" PORT="$2"

    if ! pm2 describe "$NAME" >/dev/null 2>&1; then
        log "$NAME khong ton tai -> pm2 resurrect"
        alert "gone-$NAME" "[$HOST] $NAME BI XOA khoi PM2 - dang resurrect"
        pm2 resurrect >> "$LOG" 2>&1
        pm2 save >> "$LOG" 2>&1
        return
    fi

    local STATUS MEM
    STATUS=$(pm2_field "$NAME" status)
    MEM=$(pm2_field "$NAME" memory)

    if [ "$STATUS" != "online" ]; then
        log "$NAME status=$STATUS -> restart"
        alert "down-$NAME" "[$HOST] $NAME dang '$STATUS' - da tu restart"
        pm2 restart "$NAME" >> "$LOG" 2>&1
        pm2 save >> "$LOG" 2>&1
        return
    fi

    # online nhung co the treo: kiem HTTP health
    local CODE
    CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT/health" 2>/dev/null || echo 000)
    if [ "$CODE" != "200" ]; then
        log "$NAME online nhung health=$CODE -> restart"
        alert "health-$NAME" "[$HOST] $NAME khong tra loi health (code=$CODE) - da tu restart"
        pm2 restart "$NAME" >> "$LOG" 2>&1
        return
    fi
    clear_alert "health-$NAME"
    clear_alert "down-$NAME"

    if [ "$MEM" -gt "$MEM_LIMIT" ] 2>/dev/null; then
        log "$NAME mem=${MEM}MB > ${MEM_LIMIT}MB -> restart tranh OOM"
        alert "mem-$NAME" "[$HOST] $NAME dung ${MEM}MB RAM (> ${MEM_LIMIT}MB) - da tu restart"
        pm2 restart "$NAME" >> "$LOG" 2>&1
    fi
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    check_app beer-pos 3000
    check_app beerpos-zalo-gateway 3100
fi
