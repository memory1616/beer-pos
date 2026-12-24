#!/bin/bash
set -euo pipefail
cd /d/Beer
git add AGENTS.md docs/ops/CACH_VAN_HANH.md scripts/ops/verify-webhook-fix.sh
git commit -m "$(cat <<'EOF'
docs(ops): ghi cach he thong dang chay de khong de xuat lai viec da xong

Agent can mot nguon da kiem tren may chu truoc khi sua deploy, backup hoac Zalo.
EOF
)"
git status --short
git log -1 --oneline
