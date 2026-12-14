#!/usr/bin/env bash
# Tim moi noi DEPLOY_WEBHOOK_SECRET / SESSION_SECRET duoc dinh nghia tren server.
# Chi in hash, khong in gia tri.
set -u
LEAKED_DEPLOY="1b05175c8ba1"
LEAKED_SESSION="da3a05fe9cc3"
h() { printf '%s' "$1" | sha256sum | cut -c1-12; }

echo "=== cac file env trong /var/www/beer-pos ==="
ls -la /var/www/beer-pos/.env* 2>/dev/null | awk '{print "  "$5" "$9}'

echo ""
echo "=== noi nao dinh nghia DEPLOY_WEBHOOK_SECRET ==="
grep -rIl "DEPLOY_WEBHOOK_SECRET" /var/www/beer-pos --include='*.js' --include='.env*' --include='*.json' --include='*.sh' 2>/dev/null \
  | grep -v node_modules | grep -v '/tests/' | head -20

echo ""
echo "=== gia tri DEPLOY_WEBHOOK_SECRET o tung file (hash) ==="
for F in /var/www/beer-pos/.env /var/www/beer-pos/.env.production /var/www/beer-pos/deploy/.env.production /var/www/beer-pos/ecosystem.config.js /etc/default/beer-pos; do
    [ -f "$F" ] || continue
    V=$(grep -E "DEPLOY_WEBHOOK_SECRET" "$F" 2>/dev/null | grep -v '^\s*#' | head -1 | cut -d= -f2- | tr -d '"'"'"' \r' | sed 's/[[:space:]]*$//')
    [ -n "${V:-}" ] && echo "  $F: $(h "$V") $([ "$(h "$V")" = "$LEAKED_DEPLOY" ] && echo '<-- LA BAN DA LO!')"
done

echo ""
echo "=== gia tri SESSION_SECRET o tung file (hash) ==="
for F in /var/www/beer-pos/.env /var/www/beer-pos/.env.production /var/www/beer-pos/deploy/.env.production; do
    [ -f "$F" ] || continue
    V=$(grep -E "^\s*SESSION_SECRET" "$F" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"'"'"' \r')
    [ -n "${V:-}" ] && echo "  $F: $(h "$V") $([ "$(h "$V")" = "$LEAKED_SESSION" ] && echo '<-- LA BAN DA LO!')"
done

echo ""
echo "=== process dang chay (pm2 env) ==="
pm2 describe beer-pos 2>/dev/null | grep -iE "DEPLOY_WEBHOOK_SECRET|SESSION_SECRET" | sed -E 's/(.{0,40}).*/\1.../' || true
