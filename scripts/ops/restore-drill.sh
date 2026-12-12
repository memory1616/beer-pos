#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Dien tap RESTORE tu backup off-site (R2).
#
# Khong dung vao DB dang chay: tai ve /tmp, giai nen, kiem tra, roi don.
#
# TIEU CHI PASS (khong dung so dong voi DB LIVE - DB live luon thay doi):
#   1. Tai duoc tu R2 va giai nen duoc
#   2. PRAGMA integrity_check = ok
#   3. Checksum khop voi ban local cung ten tren dia (neu con) - chung minh
#      duong truyen R2 khong lam hong du lieu
#   4. Tat ca bang nghiep vu ton tai va KHONG rong
#   5. Du lieu con "tuoi": ban ghi ban hang moi nhat cach hom nay <= MAX_AGE_DAYS
#   6. Doanh thu doc duoc va > 0
#
# So dong voi DB LIVE chi de THAM KHAO (in ra, khong lam fail).
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

REMOTE="${OFFSITE_REMOTE:-r2}"
BUCKET="${OFFSITE_DIR:-beerpos-backups}"
LOCAL_DIR="${BACKUP_DIR:-/var/www/beer-pos/backups}"
LIVE_DB="${LIVE_DB:-/var/www/beer-pos/database.sqlite}"
MAX_AGE_DAYS="${MAX_AGE_DAYS:-3}"

WORK=$(mktemp -d /tmp/restore-drill-XXXXXX)
FAIL=0
fail() { echo "  FAIL: $*"; FAIL=$((FAIL + 1)); }

echo "=== 1. Tim ban backup moi nhat tren ${REMOTE}:${BUCKET} ==="
LATEST=$(rclone lsf "${REMOTE}:${BUCKET}/" --s3-no-check-bucket --files-only 2>/dev/null \
    | grep -E '^database_.*\.sqlite\.gz$' | sort | tail -1)
if [ -z "${LATEST:-}" ]; then
    echo "  FAIL: khong tim thay backup nao tren off-site"
    rm -rf "$WORK"; exit 1
fi
echo "  ban moi nhat: $LATEST"

echo ""
echo "=== 2. Tai ve (khong dung DB dang chay) ==="
if ! rclone copy "${REMOTE}:${BUCKET}/${LATEST}" "$WORK/" --s3-no-check-bucket; then
    fail "tai tu R2 that bai"
    rm -rf "$WORK"; exit 1
fi
DL_SIZE=$(stat -c%s "$WORK/$LATEST" 2>/dev/null || echo 0)
echo "  dung luong: $(numfmt --to=iec "$DL_SIZE" 2>/dev/null || echo "$DL_SIZE bytes")"

echo ""
echo "=== 3. Kiem tra duong truyen (so voi ban local cung ten) ==="
if [ -f "$LOCAL_DIR/$LATEST" ]; then
    LOCAL_SUM=$(sha256sum "$LOCAL_DIR/$LATEST" | cut -d' ' -f1)
    DL_SUM=$(sha256sum "$WORK/$LATEST" | cut -d' ' -f1)
    if [ "$LOCAL_SUM" = "$DL_SUM" ]; then
        echo "  OK: sha256 khop voi ban local"
    else
        fail "sha256 KHAC ban local -> file tren R2 bi hong/khac"
    fi
else
    echo "  (ban local da bi xoay vong - bo qua buoc nay)"
fi

echo ""
echo "=== 4. Giai nen ==="
if ! gunzip -c "$WORK/$LATEST" > "$WORK/restored.sqlite"; then
    fail "giai nen that bai"
    rm -rf "$WORK"; exit 1
fi
echo "  OK: $(stat -c%s "$WORK/restored.sqlite" | numfmt --to=iec 2>/dev/null)"

DB="$WORK/restored.sqlite"

echo ""
echo "=== 5. Integrity check ==="
INTEG=$(sqlite3 "$DB" "PRAGMA integrity_check;" 2>&1)
if [ "$INTEG" = "ok" ]; then
    echo "  OK: integrity_check"
else
    fail "integrity_check = $INTEG"
fi

echo ""
echo "=== 6. Cac bang nghiep vu phai ton tai va co du lieu ==="
REQUIRED="sales sale_items customers products keg_ledger keg_stats debt_transactions customer_monthly_stats"
for T in $REQUIRED; do
    N=$(sqlite3 "$DB" "SELECT COUNT(*) FROM $T;" 2>/dev/null)
    if [ -z "$N" ]; then
        fail "bang $T khong ton tai"
    elif [ "$N" -eq 0 ]; then
        fail "bang $T rong (0 dong)"
    else
        printf '  OK: %-26s %6s dong\n' "$T" "$N"
    fi
done

echo ""
echo "=== 7. Do tuoi du lieu ==="
NEWEST=$(sqlite3 "$DB" "SELECT MAX(date) FROM sales WHERE date IS NOT NULL;" 2>/dev/null)
if [ -z "$NEWEST" ]; then
    fail "khong doc duoc ngay ban hang moi nhat"
else
    NEWEST_EPOCH=$(date -d "$NEWEST" +%s 2>/dev/null || echo 0)
    NOW_EPOCH=$(date +%s)
    AGE_DAYS=$(( (NOW_EPOCH - NEWEST_EPOCH) / 86400 ))
    if [ "$AGE_DAYS" -le "$MAX_AGE_DAYS" ]; then
        echo "  OK: ban ghi moi nhat $NEWEST (${AGE_DAYS} ngay truoc)"
    else
        fail "du lieu qua cu: moi nhat $NEWEST (${AGE_DAYS} ngay > ${MAX_AGE_DAYS})"
    fi
fi

REVENUE=$(sqlite3 "$DB" "SELECT COALESCE(SUM(total),0) FROM sales;" 2>/dev/null)
if [ -n "$REVENUE" ] && [ "$(printf '%.0f' "$REVENUE" 2>/dev/null || echo 0)" -gt 0 ]; then
    echo "  OK: doanh thu tong $(printf '%.0f' "$REVENUE" | sed ':a;s/\B[0-9]\{3\}\>/,&/;ta')"
else
    fail "doanh thu doc duoc = $REVENUE"
fi

echo ""
echo "=== 8. Tham khao: so dong so voi DB LIVE (khong tinh la loi) ==="
if [ -f "$LIVE_DB" ]; then
    printf '  %-26s %10s %10s\n' "BANG" "LIVE" "RESTORE"
    for T in $REQUIRED; do
        L=$(sqlite3 "$LIVE_DB" "SELECT COUNT(*) FROM $T;" 2>/dev/null)
        R=$(sqlite3 "$DB" "SELECT COUNT(*) FROM $T;" 2>/dev/null)
        printf '  %-26s %10s %10s\n' "$T" "${L:-n/a}" "${R:-n/a}"
    done
    echo "  (chenh lech la binh thuong: DB live phat sinh sau gio backup)"
fi

echo ""
rm -rf "$WORK"
if [ "$FAIL" -eq 0 ]; then
    echo "KET LUAN: RESTORE DRILL PASS - backup off-site dung duoc"
    exit 0
fi
echo "KET LUAN: RESTORE DRILL FAIL ($FAIL tieu chi khong dat)"
exit 1
