#!/usr/bin/env bash
cd /var/www/beer-pos || exit 1
python3 - <<'PY'
import json
d = json.load(open('logs/deploy-state.json'))
print('status =', d.get('status'))
PY
echo "HEAD   = $(git log --oneline -1)"
echo "health = $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/health)"
echo "--- /webhook/deploy khong token (sau fix) ---"
for TOK in "" "Bearer sai-token"; do
  if [ -z "$TOK" ]; then
    C=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"ref_override":"probe"}' http://127.0.0.1:3000/webhook/deploy)
    echo "  khong token        -> $C"
  else
    C=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: $TOK" -H 'Content-Type: application/json' -d '{"ref_override":"probe"}' http://127.0.0.1:3000/webhook/deploy)
    echo "  token sai          -> $C"
  fi
done
echo "  (ky vong 503 neu chua dat secret, hoac 401 neu dat)"
