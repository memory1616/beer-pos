#!/usr/bin/env bash
set -u
cd /var/www/beer-pos || exit 1
echo "=== deploy state (probe vua roi co kich hoat?) ==="
python3 - <<'PY'
import json
try:
    d = json.load(open('logs/deploy-state.json'))
    print('  status =', d.get('status'), '| id =', d.get('last_deploy_id'))
except Exception as e:
    print('  ', e)
PY
echo ""
echo "=== nginx co expose /webhook/deploy ra ngoai? ==="
grep -rIn "webhook/deploy\|location /webhook\|proxy_pass.*3000" /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ 2>/dev/null | head -15
echo ""
echo "=== tu internet (qua domain) co goi duoc khong? (chi HEAD, khong trigger) ==="
DOMAIN=$(grep -E '^CLOUD_DOMAIN=' .env | cut -d= -f2- | tr -d '"' | head -1)
echo "  domain = ${DOMAIN:-?}"
if [ -n "${DOMAIN:-}" ]; then
  CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "https://$DOMAIN/webhook/deploy" -X POST -H 'Content-Type: application/json' -d '{}' 2>/dev/null)
  echo "  POST https://$DOMAIN/webhook/deploy -> $CODE"
fi
