#!/usr/bin/env bash
DB=/var/www/beer-pos/database.sqlite
sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE);"
echo "--- dung luong sau checkpoint ---"
ls -lh "$DB" "$DB-wal" "$DB-shm" 2>/dev/null | awk '{print "  "$5" "$9}'
pm2 reset beer-pos >/dev/null 2>&1
echo "--- pm2 ---"
pm2 list --no-color 2>/dev/null | grep -E 'beer-pos|zalo' | awk '{print "  "$2" "$4" restarts="$8" "$10}'
echo "--- health ---"
for P in 3000 3100; do
    printf '  %s: %s\n' "$P" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:$P/health)"
done
