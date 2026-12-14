#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Export + drop bang chet keg_transactions_log_old, roi VACUUM.
#
# AN TOAN THEO THU TU:
#   1. Export SQL (schema + data) -> nen -> upload R2 archive/ (giu vinh vien)
#   2. Verify: tai lai, dem so cau INSERT khop
#   3. Backup toan bo DB (VACUUM INTO) -> upload R2 archive/ (co the rollback)
#   4. Drop bang
#   5. Vacuum (giam dung luong)
#   6. Kiem tra app con chay
#
# Chay thu:  bash drop-dead-table.sh --dry-run
# Chay that: bash drop-dead-table.sh
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

DB=/var/www/beer-pos/database.sqlite
TABLE=keg_transactions_log_old
REMOTE="${OFFSITE_REMOTE:-r2}"
BUCKET="${OFFSITE_DIR:-beerpos-backups}"
CONFIG_FILE="${BACKUP_ENV_FILE:-/etc/default/beerpos-backup}"
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
STAMP=$(date '+%Y%m%d_%H%M%S')
WORK=$(mktemp -d /tmp/drop-table-XXXXXX)

echo "=== 0. Truoc khi lam ==="
ROWS=$(sqlite3 "$DB" "SELECT COUNT(*) FROM $TABLE;")
echo "  $TABLE: $ROWS dong"
echo "  DB: $(du -h "$DB" | cut -f1)"

echo ""
echo "=== 1. Export SQL (schema + data) ==="
DUMP="$WORK/${TABLE}_${STAMP}.sql"
sqlite3 "$DB" ".dump $TABLE" > "$DUMP" || { echo "LOI: dump that bai"; rm -rf "$WORK"; exit 1; }
INSERTS=$(grep -c '^INSERT' "$DUMP")
echo "  file: $(basename "$DUMP") ($(stat -c%s "$DUMP" | numfmt --to=iec))"
echo "  INSERT: $INSERTS (DB co $ROWS dong)"
if [ "$INSERTS" != "$ROWS" ]; then
    echo "  LOI: so INSERT ($INSERTS) != so dong ($ROWS) - DUNG LAI"
    rm -rf "$WORK"; exit 1
fi
gzip -9 "$DUMP"
DUMP_GZ="$DUMP.gz"
echo "  nen: $(basename "$DUMP_GZ") ($(stat -c%s "$DUMP_GZ" | numfmt --to=iec))"


echo ""
echo "=== 2. Backup toan bo DB (rollback duoc) ==="
FULL="$WORK/database_full_${STAMP}.sqlite"
sqlite3 "$DB" "VACUUM INTO '$FULL';" || { echo "LOI: VACUUM INTO that bai"; rm -rf "$WORK"; exit 1; }
gzip -9 "$FULL"
FULL_GZ="$FULL.gz"
echo "  $(basename "$FULL_GZ") ($(stat -c%s "$FULL_GZ" | numfmt --to=iec))"


if [ "$DRY" -eq 1 ]; then
    echo ""
    echo "=== DRY RUN - khong upload, khong drop ==="
    ls -lh "$WORK"
    rm -rf "$WORK"
    exit 0
fi


echo ""
echo "=== 3. Upload len ${REMOTE}:${BUCKET}/archive/ ==="
for F in "$DUMP_GZ" "$FULL_GZ"; do
    rclone copy "$F" "${REMOTE}:${BUCKET}/archive/" --s3-no-check-bucket --retries 3 2>&1 | tail -2 \
      || { echo "LOI upload $F - DUNG LAI"; rm -rf "$WORK"; exit 1; }
    LOCAL_SUM=$(sha256sum "$F" | cut -d' ' -f1)
    mkdir -p "$WORK/v"
    rclone copy "${REMOTE}:${BUCKET}/archive/$(basename "$F")" "$WORK/v/" --s3-no-check-bucket 2>&1 | tail -2
    REMOTE_SUM=$(sha256sum "$WORK/v/$(basename "$F")" | cut -d' ' -f1)
    if [ "$LOCAL_SUM" = "$REMOTE_SUM" ]; then
        echo "  OK verify: $(basename "$F")"
    else
        echo "  LOI: sha256 khong khop $(basename "$F") - DUNG LAI"
        rm -rf "$WORK"; exit 1
    fi
done


echo ""
echo "=== 4. Drop bang ==="
sqlite3 "$DB" "DROP TABLE IF EXISTS $TABLE;" || { echo "LOI: drop that bai"; rm -rf "$WORK"; exit 1; }
echo "  con bang nay khong? $(sqlite3 "$DB" "SELECT COUNT(*) FROM sqlite_master WHERE name='$TABLE';")"
echo "  dong con lai? $(sqlite3 "$DB" "SELECT COUNT(*) FROM $TABLE;" 2>&1 | head -1)"


echo ""
echo "=== 5. VACUUM (giam dung luong) ==="
BEFORE=$(stat -c%s "$DB")
sqlite3 "$DB" "VACUUM;" || { echo "LOI: vacuum that bai (du lieu van ok, chi chua giai phong dia)"; }
AFTER=$(stat -c%s "$DB")
echo "  truoc: $(numfmt --to=iec "$BEFORE")  sau: $(numfmt --to=iec "$AFTER")"
echo "  giam : $(numfmt --to=iec $((BEFORE - AFTER)))"


echo ""
echo "=== 6. Kiem tra app ==="
CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3000/health)
echo "  /health = $CODE"
if [ "$CODE" != "200" ]; then
    echo "  CANH BAO: health khong 200 - rollback bang:"
    echo "    rclone copy ${REMOTE}:${BUCKET}/archive/$(basename "$FULL_GZ") /tmp/ && gunzip -c /tmp/$(basename "$FULL_GZ") > $DB"
    echo "    pm2 restart beer-pos"
fi

echo ""
echo "  Ban luu tren R2:"
echo "    ${REMOTE}:${BUCKET}/archive/$(basename "$DUMP_GZ")   (du lieu bang cu)"
echo "    ${REMOTE}:${BUCKET}/archive/$(basename "$FULL_GZ")   (ca DB de rollback)"

rm -rf "$WORK"
echo ""
echo "HOAN TAT"
