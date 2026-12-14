#!/usr/bin/env bash
set -u
DB=/var/www/beer-pos/database.sqlite

echo "=== Khoang date: OLD vs LOG ==="
sqlite3 "$DB" "SELECT 'OLD min/max: ' || MIN(date) || ' -> ' || MAX(date) FROM keg_transactions_log_old;"
sqlite3 "$DB" "SELECT 'LOG min/max: ' || MIN(date) || ' -> ' || MAX(date) FROM keg_transactions_log;"

echo ""
echo "=== OLD co ban ghi moi hon ban cu nhat cua LOG? ==="
OLDEST_LOG=$(sqlite3 "$DB" "SELECT MIN(date) FROM keg_transactions_log;")
echo "  ban cu nhat trong LOG: ${OLDEST_LOG:-?}"
N=$(sqlite3 "$DB" "SELECT COUNT(*) FROM keg_transactions_log_old WHERE date >= '$OLDEST_LOG';" 2>/dev/null)
echo "  so ban trong OLD moi hon moc do: ${N:-?}"

echo ""
echo "=== Trung lap id giua OLD va LOG? ==="
sqlite3 "$DB" "SELECT COUNT(*) FROM keg_transactions_log_old o JOIN keg_transactions_log l ON o.id = l.id;"

echo ""
echo "=== Phan bo theo nam (OLD) ==="
sqlite3 "$DB" "SELECT substr(date,1,4) AS nam, COUNT(*) FROM keg_transactions_log_old GROUP BY nam ORDER BY nam;"

echo ""
echo "=== Phan bo theo nam (LOG) ==="
sqlite3 "$DB" "SELECT substr(date,1,4) AS nam, COUNT(*) FROM keg_transactions_log GROUP BY nam ORDER BY nam;"
