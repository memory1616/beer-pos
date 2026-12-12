#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Archive cac file backup thu cong (khong thuoc vong xoay) len R2, roi xoa local.
#
# AN TOAN: chi xoa sau khi da upload + verify sha256 tren R2.
# Cac ban nay giu VINH VIEN tren R2 (prefix archive/), KHONG bi retention 30 ngay.
#
# Chay thu (khong xoa):  bash archive-backup-junk.sh --dry-run
# Chay that:             bash archive-backup-junk.sh
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

BACKUP_DIR=/var/www/beer-pos/backups
REMOTE="${OFFSITE_REMOTE:-r2}"
BUCKET="${OFFSITE_DIR:-beerpos-backups}"
ARCHIVE_PREFIX="${ARCHIVE_PREFIX:-archive}"
CONFIG_FILE="${BACKUP_ENV_FILE:-/etc/default/beerpos-backup}"
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"

DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

STAMP=$(date '+%Y%m%d_%H%M%S')
WORK=$(mktemp -d /tmp/backup-archive-XXXXXX)
TARBALL="$WORK/backups-archive-$STAMP.tar.gz"

cd "$BACKUP_DIR" || exit 1

# Danh sach ung vien: khong thuoc vong xoay tu dong
# Dung file list (tar -T) thay vi -- "${FILES[@]}": ten file co ky tu dac biet
# (dau hai cham, khoang trang) lam tar hieu sai tham so.
FILELIST="$WORK/filelist.txt"
find . -maxdepth 1 -type f \
    ! -name 'database_*.sqlite.gz' \
    ! -name 'db_*.sqlite' \
    ! -name '.tmp_*' \
    -printf '%f\n' 2>/dev/null | sort > "$FILELIST"
mapfile -t FILES < "$FILELIST"

if [ ${#FILES[@]} -eq 0 ]; then
    echo "Khong co file nao can archive."
    rm -rf "$WORK"; exit 0
fi

echo "=== 1. Ung vien archive: ${#FILES[@]} file ==="
TOTAL_BYTES=0
for f in "${FILES[@]}"; do
    SZ=$(stat -c%s "$f" 2>/dev/null || echo 0)
    TOTAL_BYTES=$((TOTAL_BYTES + SZ))
    printf '  %10s  %s\n' "$(numfmt --to=iec "$SZ" 2>/dev/null || echo "$SZ")" "$f"
done
echo "  -> tong: $(numfmt --to=iec "$TOTAL_BYTES" 2>/dev/null || echo "$TOTAL_BYTES bytes")"

echo ""
echo "=== 2. Kiem tra integrity cac file SQLite (ghi nhan, khong chan) ==="
BAD=0
for f in "${FILES[@]}"; do
    case "$f" in
        *.sqlite|*.bak|*.db)
            [ ! -s "$f" ] && { echo "  EMPTY (bo qua): $f"; continue; }
            # PRAGMA khong nhan LIMIT -> chay full, chi lay dong dau
            R=$(sqlite3 "$f" "PRAGMA integrity_check;" 2>&1 | head -1)
            if [ "$R" = "ok" ]; then
                echo "  OK    : $f"
            else
                echo "  DAMAGED: $f -> $R"
                BAD=$((BAD + 1))
            fi
            ;;
    esac
done
echo "  (file hong van duoc archive de tham khao, khong mat du lieu)"

echo ""
echo "=== 3. Nen tat ca thanh 1 file ==="
tar -czf "$TARBALL" -C "$BACKUP_DIR" -T "$FILELIST" 2>/dev/null || {
    echo "LOI: nen that bai"; rm -rf "$WORK"; exit 1
}
TAR_SIZE=$(stat -c%s "$TARBALL")
TAR_SUM=$(sha256sum "$TARBALL" | cut -d' ' -f1)
echo "  file : $(basename "$TARBALL")"
echo "  size : $(numfmt --to=iec "$TAR_SIZE" 2>/dev/null || echo "$TAR_SIZE bytes")"
echo "  sha256: $TAR_SUM"

if [ "$DRY_RUN" -eq 1 ]; then
    echo ""
    echo "=== DRY RUN - khong upload, khong xoa ==="
    echo "  file tar tam: $TARBALL"
    exit 0
fi

echo ""
echo "=== 4. Upload len ${REMOTE}:${BUCKET}/${ARCHIVE_PREFIX}/ ==="
if ! rclone copy "$TARBALL" "${REMOTE}:${BUCKET}/${ARCHIVE_PREFIX}/" \
    --s3-no-check-bucket --retries 3 2>&1 | tail -3; then
    echo "LOI: upload that bai - GIU NGUYEN file local"; rm -rf "$WORK"; exit 1
fi

echo ""
echo "=== 5. Xac minh tren R2 (tai lai va bam sha256) ==="
# R2 khong ho tro hashsum server-side ("hash type not supported"), nen phai
# tai file ve va tu tinh sha256 -> chung minh du lieu tren R2 nguyen ven.
VERIFY_DIR="$WORK/verify"
mkdir -p "$VERIFY_DIR"
if ! rclone copy "${REMOTE}:${BUCKET}/${ARCHIVE_PREFIX}/$(basename "$TARBALL")" "$VERIFY_DIR/" \
    --s3-no-check-bucket 2>&1 | tail -3; then
    echo "  LOI: khong tai lai duoc de verify - GIU NGUYEN file local"
    rm -rf "$WORK"; exit 1
fi
REMOTE_SUM=$(sha256sum "$VERIFY_DIR/$(basename "$TARBALL")" | cut -d' ' -f1)
REMOTE_SIZE=$(stat -c%s "$VERIFY_DIR/$(basename "$TARBALL")")
if [ "$REMOTE_SUM" = "$TAR_SUM" ] && [ "$REMOTE_SIZE" = "$TAR_SIZE" ]; then
    echo "  OK: sha256 + kich thuoc khop ($REMOTE_SUM)"
else
    echo "  LOI: khong khop (remote=$REMOTE_SUM size=$REMOTE_SIZE vs local=$TAR_SUM size=$TAR_SIZE)"
    echo "        GIU NGUYEN file local"
    rm -rf "$WORK"; exit 1
fi

echo ""
echo "=== 6. Xoa file goc tren VPS ==="
REMOVED=0
for f in "${FILES[@]}"; do
    if rm -f "$BACKUP_DIR/$f"; then REMOVED=$((REMOVED + 1)); fi
done
echo "  da xoa $REMOVED/${#FILES[@]} file"

echo ""
echo "=== 7. Ket qua ==="
echo "  truoc : $(numfmt --to=iec $((TOTAL_BYTES)) 2>/dev/null || echo "$TOTAL_BYTES bytes")"
echo "  sau   : $(du -sh "$BACKUP_DIR" | cut -f1) (toan bo thu muc backups/)"
echo "  luu y : ban goc tren R2 -> ${REMOTE}:${BUCKET}/${ARCHIVE_PREFIX}/$(basename "$TARBALL")"
echo "          (giu vinh vien, KHONG bi retention 30 ngay)"

rm -rf "$WORK"
echo ""
echo "HOAN TAT"
