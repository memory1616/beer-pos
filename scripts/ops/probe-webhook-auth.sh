#!/usr/bin/env bash
set -u
cd /var/www/beer-pos || exit 1
echo "=== bien deploy trong /var/www/beer-pos/.env ==="
grep -E "^(GITHUB_WEBHOOK_SECRET|DEPLOY_WEBHOOK_SECRET)=" .env 2>/dev/null | sed -E 's/=(.{0,4}).*/=\1***(co dat)/' || echo "  (khong co dong nao)"
echo ""
echo "=== pm2 env thuc te cua beer-pos ==="
for K in GITHUB_WEBHOOK_SECRET DEPLOY_WEBHOOK_SECRET; do
    V=$(pm2 env 0 2>/dev/null | grep -E "^$K=" | cut -d= -f2-)
    if [ -n "${V:-}" ]; then echo "  $K: DA DAT (${#V} ky tu)"; else echo "  $K: (khong dat)"; fi
done
echo ""
echo "=== thu goi /webhook/deploy KHONG token (chi kiem tra co bi chan 401 khong) ==="
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
  -d '{"ref_override":"security-probe","deploy_id":"probe"}' http://127.0.0.1:3000/webhook/deploy)
echo "  HTTP = $CODE"
case "$CODE" in
  401) echo "  OK: bi chan (co secret)";;
  200|202) echo "  CANH BAO: KHONG xac thuc - ai cung co the trigger deploy!";;
  *) echo "  ma khac: $CODE";;
esac
