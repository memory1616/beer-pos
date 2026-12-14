#!/usr/bin/env bash
# So sanh hash gia tri secret tung bi lo trong git history voi gia tri DANG CHAY.
# Khong in gia tri that, chi in hash dau 12 ky tu.
set -u
cd /var/www/beer-pos || exit 1

LIVE_ENV=".env"
[ -f "$LIVE_ENV" ] || LIVE_ENV=".env.production"

get_live() {
    grep -E "^[[:space:]]*$1=" "$LIVE_ENV" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"'"'"' \r'
}
h() { printf '%s' "$1" | sha256sum | cut -c1-12; }

echo "file env dang chay: $LIVE_ENV"
echo ""
echo "=== SESSION_SECRET ==="
LIVE=$(get_live SESSION_SECRET)
echo "  dang chay            : $(h "$LIVE")"
git show 8977b1e:deploy/.env.production 2>/dev/null | grep -E '^[[:space:]]*SESSION_SECRET=' | head -1 | cut -d= -f2- | tr -d '"'"'"' \r' | while read -r v; do echo "  ban commit 8977b1e    : $(h "$v")"; done
[ -z "$LIVE" ] && echo "  (khong thay gia tri dang chay)"

echo ""
echo "=== DEPLOY_WEBHOOK_SECRET ==="
LIVE=$(get_live DEPLOY_WEBHOOK_SECRET)
echo "  dang chay            : $(h "$LIVE")"
git show 8977b1e:deploy/.env.production 2>/dev/null | grep -E '^[[:space:]]*DEPLOY_WEBHOOK_SECRET=' | head -1 | cut -d= -f2- | tr -d '"'"'"' \r' | while read -r v; do echo "  ban commit 8977b1e    : $(h "$v")"; done
[ -z "$LIVE" ] && echo "  (khong thay gia tri dang chay)"

echo ""
echo "  Neu 2 hash KHOP = dang dung lai secret da lo -> PHAI rotate."
echo "  Neu KHAC = da doi, khong can lam gi."
