#!/usr/bin/env bash
# OLD co chua du lieu ma LOG hien tai khong co? (tranh mat lich su)
set -u
DB=/var/www/beer-pos/database.sqlite

echo "=== 1. Cot cua tung bang ==="
echo "--- OLD ---"
sqlite3 "$DB" "PRAGMA table_info(keg_transactions_log_old);" | awk -F'|' '{printf "%s ", $2}'; echo
echo "--- LOG ---"
sqlite3 "$DB" "PRAGMA table_info(keg_transactions_log);" | awk -F'|' '{printf "%s ", $2}'; echo

echo ""
echo "=== 2. Khoang thoi gian cua OLD ==="
COL=$(sqlite3 "$DB" "PRAGMA table_info(keg_transactions_log_old);" | awk -F'|' '$2=="created_at"{print $2}')
if [ -n "${COL:-}" ]; then
    sqlite3 "$DB" "SELECT MIN(created_at), MAX(created_at) FROM keg_transactions_log_old;"
else
    echo "  (khong co cot created_at)"
    sqlite3 "$DB" "PRAGMA table_info(keg_transactions_log_old);" | awk -F'|' '{printf "  %s (%s)\n", $2, $3}'
fi

echo ""
echo "=== 3. Khoang thoi gian cua LOG ==="
COL2=$(sqlite3 "$DB" "PRAGMA table_info(keg_transactions_log);" | awk -F'|' '$2=="created_at"{print $2}')
if [ -n "${COL2:-}" ]; then
    sqlite3 "$DB" "SELECT MIN(created_at), MAX(created_at) FROM keg_transactions_log;"
fi

echo ""
echo "=== 4. OLD co ban ghi MOI HON ban cu nhat cua LOG? (neu co = mat du lieu) ==="
if [ -n "${COL:-}" ] && [ -n "${COL2:-}" ]; then
    OLDEST_LOG=$(sqlite3 "$DB" "SELECT MIN(created_at) FROM keg_transactions_log;")
    echo "  ban cu nhat trong LOG: ${OLDEST_LOG:-?}"
    N=$(sqlite3 "$DB" "SELECT COUNT(*) FROM keg_transactions_log_old WHERE created_at >= '$OLDEST_LOG';" 2>/dev/null)
    echo "  so ban trong OLD moi hon moc do: ${N:-?}"
    if [ "${N:-0}" = "0" ]; then echo "  OK: OLD la du lieu CU hon, khong mat gi khi drop"; else echo "  CANH BAO: OLD chua du lieu moi hon LOG"; fi
fi

echo ""
echo "=== 5. Tong hop theo type (OLD) ==="
sqlite3 "$DB" "SELECT type, COUNT(*) FROM keg_transactions_log_old GROUP BY type ORDER BY 2 DESC;" | head -10
