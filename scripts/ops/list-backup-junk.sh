#!/usr/bin/env bash
# Liet ke chinh xac cac file "rac" trong backups/ (khong thuoc vong xoay tu dong).
cd /var/www/beer-pos/backups || exit 1

echo "=== FILE THUOC VONG XOAY (GIU LAI) ==="
ls -1 database_*.sqlite.gz 2>/dev/null | sed 's/^/  gz : /'
ls -1 db_*.sqlite 2>/dev/null | sed 's/^/  raw: /'

echo ""
echo "=== FILE KHONG DUOC QUAN LY (ung vien archive) ==="
# Moi thu khong phai database_*.sqlite.gz va khong phai db_*.sqlite
find . -maxdepth 1 -type f \
  ! -name 'database_*.sqlite.gz' \
  ! -name 'db_*.sqlite' \
  ! -name '.tmp_*' \
  -printf '%10s  %TY-%Tm-%Td  %f\n' 2>/dev/null | sort -k4

echo ""
echo "=== TONG DUNG LUONG UNG VIEN ==="
find . -maxdepth 1 -type f \
  ! -name 'database_*.sqlite.gz' \
  ! -name 'db_*.sqlite' \
  ! -name '.tmp_*' \
  -printf '%s\n' 2>/dev/null | awk '{s+=$1; n++} END {printf "%d file, %.1f MB\n", n, s/1048576}'
