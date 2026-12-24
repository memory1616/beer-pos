#!/bin/bash
set -euo pipefail
cd /d/Beer
git add \
  public/js/dashboard.js \
  routes/dashboard.js \
  tests/dashboard-lost-kegs.test.js \
  tests/driver-cash-amount-format.test.js \
  views/dashboard.html \
  views/driver/delivery.html
git commit -m "$(cat <<'EOF'
feat(dashboard): liet ke khach that lac vo va noi ro cach dem ton kho khach

Tai xe can biet dem vo nguyen truoc khi giao, va the That lac can mo dung khach dang mat vo.
EOF
)"
git status --short
git log -1 --oneline
