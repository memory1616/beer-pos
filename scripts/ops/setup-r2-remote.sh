#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Cau hinh rclone remote cho Cloudflare R2 va kiem tra upload.
#
# Chay TREN VPS. Truyen 4 bien qua env (khong dat trong lich su shell):
#   R2_ACCOUNT_ID=...  R2_ACCESS_KEY_ID=...  R2_SECRET_ACCESS_KEY=...  R2_BUCKET=beerpos-backups
#
#   R2_ACCOUNT_ID=x R2_ACCESS_KEY_ID=y R2_SECRET_ACCESS_KEY=z R2_BUCKET=beerpos-backups \
#       bash setup-r2-remote.sh
#
# Lay credential tai: Cloudflare Dashboard -> R2 -> Manage R2 API Tokens
#   -> Create API token -> quyen "Object Read & Write" -> bucket cu the.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

: "${R2_ACCOUNT_ID:?thieu R2_ACCOUNT_ID}"
: "${R2_ACCESS_KEY_ID:?thieu R2_ACCESS_KEY_ID}"
: "${R2_SECRET_ACCESS_KEY:?thieu R2_SECRET_ACCESS_KEY}"
R2_BUCKET="${R2_BUCKET:-beerpos-backups}"
REMOTE="${R2_REMOTE:-r2}"

echo "=== 1. Tao/cap nhat remote '${REMOTE}:' ==="
rclone config create "$REMOTE" s3 \
    provider Cloudflare \
    access_key_id "$R2_ACCESS_KEY_ID" \
    secret_access_key "$R2_SECRET_ACCESS_KEY" \
    endpoint "https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com" \
    acl private \
    no_check_bucket true >/dev/null
echo "OK: remote '${REMOTE}:' da cau hinh"

echo ""
echo "=== 2. Kiem tra bucket (KHONG list tat ca bucket) ==="
# LUU Y: token R2 thuong chi co quyen tren 1 bucket -> `rclone lsd r2:` tra 403
# va rclone retry rat lau. Va `rclone mkdir` cung can quyen bucket-admin.
# => Khong kiem tra/tu tao bucket o day. Bucket phai duoc tao san tren Dashboard.
# Kiem tra bang cach ghi thu truc tiep vao bucket.

echo ""
echo "=== 3. Upload thu + verify ==="
TMP=$(mktemp /tmp/r2-probe-XXXX.txt)
echo "beerpos-backup-probe $(date -Is)" > "$TMP"
if ! rclone copy "$TMP" "${REMOTE}:${R2_BUCKET}/" --s3-no-check-bucket --retries 1 2>&1 | tail -5; then
    echo ""
    echo "LOI: khong ghi duoc vao bucket '${R2_BUCKET}'."
    echo "Kiem tra: (1) bucket da tao chua, (2) token co quyen Object Read & Write"
    echo "          tren DUNG bucket do chua."
    rm -f "$TMP"
    exit 1
fi
if rclone size "${REMOTE}:${R2_BUCKET}/$(basename "$TMP")" --json --s3-no-check-bucket >/dev/null 2>&1; then
    echo "OK: upload + doc lai thanh cong"
    rclone delete "${REMOTE}:${R2_BUCKET}/$(basename "$TMP")" --s3-no-check-bucket || true
else
    echo "LOI: upload duoc nhung khong doc lai duoc - kiem tra quyen token"
    rm -f "$TMP"
    exit 1
fi
rm -f "$TMP"

echo ""
echo "=== 4. Luu cau hinh cho backup script ==="
mkdir -p /etc/default
cat > /etc/default/beerpos-backup <<EOF
# Cau hinh backup off-site (doc boi /usr/local/bin/server-backup.sh)
OFFSITE_REMOTE=${REMOTE}
OFFSITE_DIR=${R2_BUCKET}
OFFSITE_KEEP_DAYS=30
EOF
chmod 600 /etc/default/beerpos-backup
echo "OK: ghi /etc/default/beerpos-backup"

echo ""
echo "=== 5. Chay backup that ==="
bash /usr/local/bin/server-backup.sh | grep -E 'Backup SUCCESS|Uploading|Offsite|WARN|ERROR'
