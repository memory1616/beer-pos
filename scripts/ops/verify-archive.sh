#!/usr/bin/env bash
# Kiem chung archive tren R2 THAT SU khoi phuc duoc (khong chi tin script).
set -u
WORK=$(mktemp -d /tmp/verify-archive-XXXXXX)
cd "$WORK" || exit 1

echo "=== 1. File tren R2 ==="
rclone lsl r2:beerpos-backups/archive/ --s3-no-check-bucket 2>/dev/null

echo ""
echo "=== 2. Tai ve ==="
rclone copy r2:beerpos-backups/archive/ . --s3-no-check-bucket 2>&1 | tail -2
TAR=$(ls -1 *.tar.gz 2>/dev/null | head -1)
echo "  file: $TAR ($(stat -c%s "$TAR" | numfmt --to=iec))"

echo ""
echo "=== 3. Liet ke noi dung archive ==="
tar -tzf "$TAR" | wc -l
echo "  (so muc)"
tar -tzf "$TAR" | head -6

echo ""
echo "=== 4. Giai nen va kiem tra 1 file DB bat ky ==="
mkdir -p extracted
tar -xzf "$TAR" -C extracted 2>&1 | head -3
echo "  da giai nen: $(ls -1 extracted | wc -l) file"

SAMPLE=$(find extracted -name '*.sqlite' -o -name '*.bak' | head -1)
if [ -n "$SAMPLE" ]; then
    echo ""
    echo "  file mau: $SAMPLE ($(stat -c%s "$SAMPLE" | numfmt --to=iec))"
    echo "  integrity: $(sqlite3 "$SAMPLE" 'PRAGMA integrity_check;' 2>&1 | head -1)"
    echo "  so bang  : $(sqlite3 "$SAMPLE" "SELECT COUNT(*) FROM sqlite_master WHERE type='table';" 2>&1)"
    echo "  sales    : $(sqlite3 "$SAMPLE" "SELECT COUNT(*) FROM sales;" 2>&1) dong"
    echo "  moi nhat : $(sqlite3 "$SAMPLE" "SELECT MAX(date) FROM sales;" 2>&1)"
fi

echo ""
echo "=== 5. Don ==="
cd /
rm -rf "$WORK"
echo "  da xoa $WORK"
