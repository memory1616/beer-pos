#!/usr/bin/env bash
# Kiem tra bang keg_transactions_log_old TRUOC khi export/drop.
set -u
DB=/var/www/beer-pos/database.sqlite

echo "=== 1. Bang co ton tai + so dong ==="
sqlite3 "$DB" "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'keg_transactions_log%';"
echo ""
for T in keg_transactions_log keg_transactions_log_new keg_transactions_log_old; do
    N=$(sqlite3 "$DB" "SELECT COUNT(*) FROM $T;" 2>/dev/null)
    echo "  $T: ${N:-KHONG CO}"
done

echo ""
echo "=== 2. Bang OLD co duoc code dung khong? ==="
cd /var/www/beer-pos || exit 1
HITS=$(grep -rIn "keg_transactions_log_old" --include='*.js' --include='*.sql' \
    . 2>/dev/null | grep -v node_modules | grep -v '/backups/' | grep -v '/tests/')
if [ -z "$HITS" ]; then
    echo "  KHONG co tham chieu trong code (chi co the trong tests/backups)"
else
    echo "$HITS" | head -10
fi
echo "  --- ke ca tests ---"
grep -rIln "keg_transactions_log_old" --include='*.js' . 2>/dev/null | grep -v node_modules | head -5

echo ""
echo "=== 3. Bang OLD co du lieu gi? (mau + khoang thoi gian) ==="
sqlite3 "$DB" ".schema keg_transactions_log_old" 2>/dev/null | head -8
echo "  --- khoang thoi gian ---"
sqlite3 "$DB" "SELECT MIN(created_at), MAX(created_at) FROM keg_transactions_log_old;" 2>/dev/null \
  || sqlite3 "$DB" "SELECT MIN(rowid), MAX(rowid) FROM keg_transactions_log_old;" 2>/dev/null

echo ""
echo "=== 4. Du lieu OLD co khac NEW khong? (so sanh tong hop) ==="
sqlite3 "$DB" "SELECT 'old: ' || COUNT(*) FROM keg_transactions_log_old;" 2>/dev/null
sqlite3 "$DB" "SELECT 'new: ' || COUNT(*) FROM keg_transactions_log_new;" 2>/dev/null
sqlite3 "$DB" "SELECT 'log: ' || COUNT(*) FROM keg_transactions_log;" 2>/dev/null

echo ""
echo "=== 5. Dung luong (page + index) ==="
sqlite3 "$DB" "SELECT name, SUM(pgsize) FROM dbstat WHERE name LIKE 'keg_transactions_log_old%' GROUP BY name;" 2>/dev/null \
  | awk -F'|' '{printf "  %-45s %8.2f MB\n", $1, $2/1048576}'

echo ""
echo "=== 6. DB hien tai ==="
ls -lh "$DB" "$DB-wal" 2>/dev/null | awk '{print "  "$5" "$9}'
