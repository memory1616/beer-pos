#!/usr/bin/env bash
set -u
echo "=== health 3100 ==="
curl -s -o /dev/null -w 'gateway_health=%{http_code}\n' --max-time 5 http://127.0.0.1:3100/health
echo "=== pm2 ==="
pm2 status 2>/dev/null | grep -E 'beer|zalo'
echo "=== dotenv version ==="
node -e 'console.log(require("/var/www/beer-pos/beerpos-zalo-gateway/node_modules/dotenv/package.json").version)'
echo "=== env cua gateway process ==="
PID=$(ss -ltnp 2>/dev/null | grep ':3100 ' | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)
if [ -n "${PID:-}" ]; then
  tr '\0' '\n' < "/proc/$PID/environ" | grep -E '^(PORT|HOST|NODE_ENV)=' || echo '(khong co PORT/HOST trong env)'
fi
