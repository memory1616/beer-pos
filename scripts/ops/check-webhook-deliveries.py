#!/usr/bin/env python3
"""Xem delivery gần nhất của webhook deploy."""
import json
import subprocess
import sys
import urllib.request

def get_token():
    proc = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        capture_output=True, text=True, timeout=30,
    )
    for line in proc.stdout.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1].strip()
    return None

token = get_token()
repo = "memory1616/beer-pos"
hook = "606172906"

def api(path):
    req = urllib.request.Request(
        f"https://api.github.com/repos/{repo}{path}",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "User-Agent": "beer-ops",
        },
    )
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.load(r)

deliveries = api(f"/hooks/{hook}/deliveries?per_page=8")
if not deliveries:
    print("NO DELIVERIES")
for d in deliveries:
    print(f"id={d.get('id')} event={d.get('event')} status={d.get('status')} "
          f"code={d.get('status_code')} duration={d.get('duration')}ms")
    print(f"  delivered_at={d.get('delivered_at')}")
    print(f"  redelivery={d.get('redelivery')}")
    req_info = d.get("request", {})
    print(f"  url={req_info.get('url')}")
    resp = d.get("response", {})
    print(f"  resp={str(resp)[:300]}")
