#!/bin/zsh
# 把主项目的前端与服务端同步到网页发布目录 car-lx-music-web/
# 用法：改完 car-lx-music/public/ 下的代码后运行本脚本，再让 WorkBuddy 重新发布 car-lx-music-web/
set -e

SRC="$(cd "$(dirname "$0")" && pwd)"
DST="$(dirname "$SRC")/car-lx-music-web"

echo "==> 同步 $SRC/public -> $DST/public"
rm -rf "$DST/public"
cp -r "$SRC/public" "$DST/public"
cp "$SRC/server.js" "$DST/server.js"
cp "$SRC/package.json" "$DST/package.json"

# 重新注入访问统计标签（发布目录专属，主项目保持干净）
python3 - "$DST/public/index.html" <<'PY'
import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
tag = '<script async src="https://cdn.jsdelivr.net/npm/@tencent-ai/workbuddy-analytics@latest/lib/analytics.global.js"></script>'
if tag not in s:
    s = s.replace('  <link rel="stylesheet" href="style.css" />',
                  '  ' + tag + '\n  <link rel="stylesheet" href="style.css" />', 1)
    open(p, 'w', encoding='utf-8').write(s)
PY

echo "==> 完成：$DST ($(du -sh "$DST" | awk '{print $1}'))"
echo "下一步：让 WorkBuddy 重新发布目录 $DST 即可，链接保持不变。"
