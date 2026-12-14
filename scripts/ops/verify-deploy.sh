#!/usr/bin/env bash
cd /var/www/beer-pos || exit 1
python3 - <<'PY'
import json
d = json.load(open('logs/deploy-state.json'))
print('status =', d.get('status'))
PY
echo "HEAD   = $(git log --oneline -1)"
echo "DB     = $(du -h database.sqlite | cut -f1)"
echo "health = $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/health)"
echo "gateway= $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3100/health)"
