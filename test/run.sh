#!/usr/bin/env bash
# npm run test 入口：起服务 → 跑 e2e → 收尾
set -e
cd "$(dirname "$0")/.."

PORT=8080
echo "▶ 启动本地服务 (127.0.0.1:$PORT)…"
node server.js & SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true' EXIT

# 等服务就绪（最多 10 秒）
for i in $(seq 1 20); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then break; fi
  sleep 0.5
done

echo "▶ 运行 e2e 回归测试…"
node test/e2e.mjs
