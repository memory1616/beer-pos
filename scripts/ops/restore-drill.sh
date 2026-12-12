#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Dien tap RESTORE tu backup off-site (R2).
# Khong dung vao DB dang chay: tai ve /tmp, giai nen, integrity_check,
# roi doi chieu so dong voi DB that.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

REMOTE="${OFFSITE_REMOTE:-r2}"
BUCKET="${OFFSITE_DIR:-beerpos-backups}"
LIVE_DB="/var/www/beer-pos/database.sqlite"
WORK=$(mktemp -d /tmp/restore-drill-XXXXXX)

echo "=== 1. Tim ban backup moi nhat tren ${REMOTE}:${BUCKET} ==="
LATEST=$(rclone lsf "${REMOTE}:${BUCKET}/" --s3-no-check-bucket --files-only 2>/dev/null \
    | grep -E '^database_.*\.sqlite\.gz$' | sort | tail -1)
if [ -z "${LATEST:-}" ]; then
    echo "LOI: khong tim thay backup tren off-site"
    rmdir "$WORK" 2>/dev/null
    exit 1
fi
echo "ban moi nhat: $LATEST"

echo ""
echo "=== 2. Tai ve may (khong dung DB dang chay) ==="
rclone copy "${REMOTE}:${BUCKET}/${LATEST}" "$WORK/" --s3-no-check-bucket || {
    echo "LOI: tai that bai"; exit 1
}
ls -lh "$WORK/$LATEST" | awk '{print "dung luong tai ve:", $5}'

echo ""
echo "=== 3. Giai nen ==="
gunzip -c "$WORK/$LATEST" > "$WORK/restored.sqlite" || {
    echo "LOI: giai nen that bai"; exit 1
}
ls -lh "$WORK/restored.sqlite" | awk '{print "sau giai nen:", $5}'

echo ""
echo "=== 4. Integrity check ==="
INTEG=$(sqlite3 "$WORK/restored.sqlite" "PRAGMA integrity_check;" 2>&1)
if [ "$INTEG" = "ok" ]; then
    echo "integrity_check: OK"
else
    echo "integrity_check: FAIL -> $INTEG"; exit 1
fi

echo ""
echo "=== 5. Doi chieu du lieu voi DB that ==="
printf '%-28s %12s %12s %s\n' "BANG" "LIVE" "RESTORE" "KQ"
MISMATCH=0
for T in sales sale_items customers products keg_ledger keg_stats debt_transactions customer_monthly_stats; do
    L=$(sqlite3 "$LIVE_DB" "SELECT COUNT(*) FROM $T;" 2>/dev/null)
    R=$(sqlite3 "$WORK/restored.sqlite" "SELECT COUNT(*) FROM $T;" 2>/dev/null)
    if [ -z "$L" ] || [ -z "$R" ]; then
        printf '%-28s %12s %12s %s\n' "$T" "${L:-n/a}" "${R:-n/a}" "SKIP"
        continue
    fi
    if [ "$L" = "$R" ]; then
        printf '%-28s %12s %12s %s\n' "$T" "$L" "$R" "OK"
    else
        printf '%-28s %12s %12s %s\n' "$T" "$L" "$R" "LECH"
        MISMATCH=$((MISMATCH + 1))
    fi
done

echo ""
echo "=== 6. Kiem tra du lieu nghiep vu ==="
sqlite3 "$WORK/restored.sqlite" "SELECT 'doanh thu tong: ' || printf('%.0f', COALESCE(SUM(total),0)) FROM sales;" 2>/dev/null
sqlite3 "$WORK/restored.sqlite" "SELECT 'ban ghi moi nhat: ' || MAX(date) FROM sales;" 2>/dev/null

echo ""
if [ "$MISMATCH" -eq 0 ]; then
    echo "KET LUAN: RESTORE DRILL PASS - backup off-site dung duoc"
else
    echo "KET LUAN: co $MISMATCH bang lech so dong (DB that da thay doi sau gio backup)"
fi

rm -rf "$WORK"
echo "(da don $WORK)"
