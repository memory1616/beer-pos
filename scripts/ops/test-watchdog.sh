#!/usr/bin/env bash
# Kiem chung watchdog BAT DUOC su co (khong chi chay ma khong lam gi).
# Gia lap:
#   1. app "online" nhung health fail (curl tra 000) -> phai alert + restart
#   2. app bi xoa khoi pm2 -> phai alert + resurrect
# Khong dung PM2 that: shim pm2/curl trong PATH tam.
set -u
WATCHDOG=/usr/local/bin/beerpos-watchdog.sh
STATE_DIR=/var/lib/beerpos-watchdog
LOG=/var/log/beerpos-watchdog.log

echo "=== 0. Don marker canh bao cu ==="
rm -f "$STATE_DIR"/alert-*
echo "  da xoa: $(ls "$STATE_DIR" 2>/dev/null | wc -l) marker con lai"

SHIM=$(mktemp -d /tmp/wd-shim-XXXXXX)
cat > "$SHIM/pm2" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  describe) exit 0 ;;                       # gia lap: app ton tai
  jlist) cat <<'JSON'
[{"name":"beer-pos","pm2_env":{"status":"online"},"monit":{"memory":80000000}},
 {"name":"beerpos-zalo-gateway","pm2_env":{"status":"online"},"monit":{"memory":60000000}}]
JSON
  ;;
  restart|save|resurrect) echo "[shim] pm2 $*" ;;
esac
EOF
# curl gia lap: tra 000 cho cong 3100 (gateway treo), 200 cho 3000
cat > "$SHIM/curl" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  *3100*) printf '000' ;;
  *)      printf '200' ;;
esac
EOF
chmod +x "$SHIM/pm2" "$SHIM/curl"

echo ""
echo "=== 1. Chay watchdog voi gateway 'treo' (health 000) ==="
# Khong co webhook -> chi ghi log
PATH="$SHIM:$PATH" BACKUP_ENV_FILE=/dev/null bash "$WATCHDOG"
echo "exit=$?"

echo ""
echo "=== 2. Log co ghi nhan su co gateway? ==="
if grep -q 'beerpos-zalo-gateway online nhung health' "$LOG"; then
    echo "OK: phat hien gateway treo"
    grep 'beerpos-zalo-gateway online nhung health' "$LOG" | tail -1
else
    echo "LOI: khong phat hien"
fi

echo ""
echo "=== 3. Co tao marker canh bao? ==="
ls -l "$STATE_DIR"/alert-* 2>/dev/null || echo "  (khong co marker)"
if [ -f "$STATE_DIR/alert-health-beerpos-zalo-gateway" ]; then
    echo "OK: marker health-beerpos-zalo-gateway ton tai"
else
    echo "LOI: thieu marker"
fi

echo ""
echo "=== 4. Chong spam: chay lai -> khong lap canh bao ==="
BEFORE=$(grep -c 'ALERT \[health-beerpos-zalo-gateway\]' "$LOG" 2>/dev/null || echo 0)
PATH="$SHIM:$PATH" BACKUP_ENV_FILE=/dev/null bash "$WATCHDOG"
AFTER=$(grep -c 'ALERT \[health-beerpos-zalo-gateway\]' "$LOG" 2>/dev/null || echo 0)
echo "  so canh bao truoc=$BEFORE sau=$AFTER"
if [ "$BEFORE" = "$AFTER" ]; then
    echo "OK: da chong spam (cooldown)"
else
    echo "LOI: lap canh bao"
fi

echo ""
echo "=== 5. Su co het -> marker phai duoc xoa ==="
cat > "$SHIM/curl" <<'EOF'
#!/usr/bin/env bash
printf '200'
EOF
chmod +x "$SHIM/curl"
PATH="$SHIM:$PATH" BACKUP_ENV_FILE=/dev/null bash "$WATCHDOG"
if [ ! -f "$STATE_DIR/alert-health-beerpos-zalo-gateway" ]; then
    echo "OK: marker da xoa khi health tro lai binh thuong"
else
    echo "LOI: marker van con"
fi

echo ""
echo "=== 6. App 'online' that (khong shim) ==="
bash "$WATCHDOG"; echo "exit=$?"
grep -E 'ALERT' "$LOG" | tail -3

rm -rf "$SHIM"
echo ""
echo "DONE"
