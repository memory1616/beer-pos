#!/usr/bin/env bash
set -u
DB=/var/www/beer-pos/database.sqlite
echo "=== integrity ==="
sqlite3 "$DB" "PRAGMA integrity_check;" | head -2
echo "=== foreign keys vi pham ==="
sqlite3 "$DB" "PRAGMA foreign_key_check;" | head -5
echo "(trong = khong vi pham)"
echo "=== du lieu nghiep vu ==="
for T in sales sale_items customers products keg_ledger debt_transactions customer_monthly_stats; do
    printf '  %-26s %s\n' "$T" "$(sqlite3 "$DB" "SELECT COUNT(*) FROM $T;")"
done
echo "=== keg_transactions_log (bang con lai) ==="
sqlite3 "$DB" "SELECT COUNT(*) FROM keg_transactions_log;"
sqlite3 "$DB" "SELECT 'moi nhat: ' || MAX(date) FROM keg_transactions_log;"
echo "=== dung luong ==="
ls -lh "$DB" "$DB-wal" 2>/dev/null | awk '{print "  "$5" "$9}'
