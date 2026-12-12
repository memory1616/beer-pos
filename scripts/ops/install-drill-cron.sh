#!/usr/bin/env bash
# Cai cron chay restore drill hang thang (ngay 2, 03:00 ICT = 20:00 UTC ngay 1).
set -u
ENTRY="0 20 1 * * /usr/local/bin/monthly-restore-drill.sh >/dev/null 2>&1"

echo "=== cron hien tai ==="
crontab -l 2>/dev/null | grep -v '^#'

if crontab -l 2>/dev/null | grep -qF 'monthly-restore-drill.sh'; then
    echo ""
    echo "da co entry - khong them lai"
else
    (crontab -l 2>/dev/null; echo "$ENTRY") | crontab -
    echo ""
    echo "da them: $ENTRY"
fi

echo ""
echo "=== cron sau khi cap nhat ==="
crontab -l 2>/dev/null | grep -v '^#'
