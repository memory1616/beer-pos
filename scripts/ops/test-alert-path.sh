#!/usr/bin/env bash
# Kiem chung co che canh bao THAT SU bat duoc loi.
# Cach lam: goi monthly-restore-drill.sh voi OFFSITE Remote tro toi bucket
# khong ton tai -> drill phai FAIL -> phai ghi marker + ALERT trong log.
# Sau do chay lai binh thuong de xac nhan marker duoc xoa.
set -u
LOG=/var/www/beer-pos/logs/restore-drill-cron.log
MARK=/var/www/beer-pos/logs/restore-drill.FAILED

echo "=== 1. Marker truoc khi test ==="
ls -l "$MARK" 2>/dev/null || echo "(khong co marker - dung nhu mong doi)"

echo ""
echo "=== 2. Gia lap loi: remote khong ton tai ==="
# Phai vo hieu config file, neu khong /etc/default/beerpos-backup se ghi de
# OFFSITE_REMOTE=r2 va gia lap loi khong co tac dung.
BACKUP_ENV_FILE=/dev/null OFFSITE_REMOTE=nonexistent-remote-xyz \
    bash /usr/local/bin/monthly-restore-drill.sh >/dev/null 2>&1
RC=$?
echo "exit_code=$RC (mong doi: khac 0)"
if [ "$RC" -ne 0 ]; then echo "OK: drill bao loi dung"; else echo "LOI: drill KHONG phat hien duoc su co"; fi

echo ""
echo "=== 3. Marker loi co duoc tao? ==="
if [ -f "$MARK" ]; then
    echo "OK: da tao marker $MARK"
    echo "--- noi dung marker (dau) ---"
    head -4 "$MARK"
else
    echo "LOI: khong tao marker"
fi

echo ""
echo "=== 4. ALERT co trong log? ==="
if tail -20 "$LOG" | grep -q 'ALERT:.*THAT BAI'; then
    echo "OK: da ghi ALERT"
    tail -20 "$LOG" | grep 'ALERT:' | tail -2
else
    echo "LOI: khong thay ALERT trong log"
fi

echo ""
echo "=== 5. Chay lai binh thuong - marker phai duoc xoa ==="
bash /usr/local/bin/monthly-restore-drill.sh >/dev/null 2>&1
RC2=$?
echo "exit_code=$RC2 (mong doi: 0)"
if [ "$RC2" -eq 0 ] && [ ! -f "$MARK" ]; then
    echo "OK: marker da duoc xoa khi thanh cong"
else
    echo "LOI: marker van con hoac drill fail"
fi
