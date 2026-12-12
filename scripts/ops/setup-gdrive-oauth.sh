#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Chuyen remote `gdrive` tu Service Account (KHONG co storage quota) sang OAuth
# tai khoan Google that.
#
# Cach dung (tren VPS, qua SSH interactive):
#   bash setup-gdrive-oauth.sh
#
# Script se in ra mot URL. Mo URL do tren may co trinh duyet -> dang nhap
# Google -> copy "authorization code" -> dan nguoc vao terminal.
# ─────────────────────────────────────────────────────────────────────────────
set -u
CONF=/root/.config/rclone/rclone.conf
STAMP=$(date +%Y%m%d_%H%M%S)

echo "=== 1. Backup config hien tai ==="
cp "$CONF" "$CONF.bak_$STAMP"
echo "da backup: $CONF.bak_$STAMP"

echo ""
echo "=== 2. Tao token OAuth ==="
echo ">>> Copy URL ben duoi, mo bang trinh duyet tren MAY CUA BAN, dang nhap"
echo ">>> Google bang tai khoan se dung lam noi luu backup, roi copy code dan vao day."
echo ""
rclone authorize "drive" || {
    echo "LOI: authorize that bai - config giu nguyen"
    exit 1
}

echo ""
echo "=== 3. Hoan tat ==="
echo "Token o tren da duoc rclone luu. Buoc tiep theo (chay tay):"
echo "   rclone config create gdrive drive scope=drive root_folder_id="
echo "   (hoac: rclone config  ->  edit remote 'gdrive' -> thay service_account_file bang token)"
