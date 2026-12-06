#!/usr/bin/env bash
# deploy/healthcheck.sh —— 供 cron / 监控探针调用；非 0 退出码表示异常
set -euo pipefail
PORT="${PORT:-8787}"
body=$(curl -fsS --max-time 5 "http://127.0.0.1:${PORT}/healthz")
echo "$body" | grep -q '"ok":true' || { echo "UNHEALTHY: $body"; exit 1; }
echo "OK: $body"
