#!/usr/bin/env bash
# Khoi phuc gateway Zalo sau khi bi env beer-pos (PORT=3000) ghi de.
set -u
cd /var/www/beer-pos/beerpos-zalo-gateway || exit 1

echo "=== truoc khi restart ==="
pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{JSON.parse(s).filter(x=>/zalo/.test(x.name)).forEach(p=>console.log(p.name,p.pm2_env.status,"restarts="+p.pm2_env.restart_time,"envPORT="+(p.pm2_env.PORT||"-")))})'

echo "=== delete + start voi env sach ==="
pm2 delete beerpos-zalo-gateway >/dev/null 2>&1
env -u PORT -u HOST -u DATABASE_PATH -u NODE_ENV -u TZ pm2 start ecosystem.config.js 2>&1 | tail -5

sleep 8

echo "=== sau khi restart ==="
pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{JSON.parse(s).filter(x=>/zalo/.test(x.name)).forEach(p=>console.log(p.name,p.pm2_env.status,"restarts="+p.pm2_env.restart_time,"envPORT="+(p.pm2_env.PORT||"-")))})'

echo "=== health 3100 ==="
curl -s -o /dev/null -w 'gateway_health=%{http_code}\n' --max-time 5 http://127.0.0.1:3100/health
echo "=== health 3000 (app chinh) ==="
curl -s -o /dev/null -w 'app_health=%{http_code}\n' --max-time 5 http://127.0.0.1:3000/health
