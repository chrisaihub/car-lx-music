#!/usr/bin/env python3
"""
carlx-api server.js 补丁：放行带版本号的安装包路由
  /CarLXMusic-v<X.Y.Z>-android.apk  ->  data/CarLXMusic-v<X.Y.Z>-android.apk
与别名 /CarLXMusic-android.apk 共用 handleApk（Range/HEAD/404 语义一致）。

用法： python3 patch-versioned-apk.py /path/to/server.js
特性： 幂等（已打过直接退出 0）；改前自动备份 server.js.bak-versioned-apk；锚点不唯一/缺失则不改任何字节并退出 2。
"""
import os
import shutil
import subprocess
import sys
import time

REPL = [
    (
        "const APK_FILE = path.join(DATA, 'CarLXMusic-android.apk');\n",
        "const APK_FILE = path.join(DATA, 'CarLXMusic-android.apk');\n"
        "// 带版本号的安装包：仅放行 /CarLXMusic-v<数字.数字.数字>-android.apk，取 basename 防目录穿越\n"
        "const APK_VERSIONED_RE = /^\\/CarLXMusic-v[0-9]+\\.[0-9]+\\.[0-9]+-android\\.apk$/;\n",
    ),
    (
        "function handleApk(req, res) {\n"
        "  let st;\n"
        "  try { st = fs.statSync(APK_FILE); } catch (e) { return send(res, 404, 'APK 尚未发布'); }\n"
        "  const size = st.size;\n"
        "  const base = {\n"
        "    'Content-Type': 'application/vnd.android.package-archive',\n"
        "    'Content-Disposition': 'attachment; filename=\"CarLXMusic-android.apk\"',\n",
        "function handleApk(req, res, p) {\n"
        "  // p 为请求路径；带版本号路由取 data 目录下同名文件，别名路由仍指向固定别名文件\n"
        "  const file = (p && p !== '/CarLXMusic-android.apk') ? path.join(DATA, path.basename(p)) : APK_FILE;\n"
        "  let st;\n"
        "  try { st = fs.statSync(file); } catch (e) { return send(res, 404, 'APK 尚未发布'); }\n"
        "  const size = st.size;\n"
        "  const base = {\n"
        "    'Content-Type': 'application/vnd.android.package-archive',\n"
        "    'Content-Disposition': 'attachment; filename=\"' + path.basename(file) + '\"',\n",
    ),
    (
        "      return fs.createReadStream(APK_FILE, { start: start, end: end }).pipe(res);\n"
        "    }\n"
        "  }\n"
        "  res.writeHead(200, Object.assign({ 'Content-Length': size }, base));\n"
        "  if (req.method === 'HEAD') return res.end();\n"
        "  fs.createReadStream(APK_FILE).pipe(res);\n"
        "}\n",
        "      return fs.createReadStream(file, { start: start, end: end }).pipe(res);\n"
        "    }\n"
        "  }\n"
        "  res.writeHead(200, Object.assign({ 'Content-Length': size }, base));\n"
        "  if (req.method === 'HEAD') return res.end();\n"
        "  fs.createReadStream(file).pipe(res);\n"
        "}\n",
    ),
    (
        "  if (p === '/CarLXMusic-android.apk' && (m === 'GET' || m === 'HEAD')) return handleApk(req, res);\n",
        "  if ((p === '/CarLXMusic-android.apk' || APK_VERSIONED_RE.test(p)) && (m === 'GET' || m === 'HEAD')) return handleApk(req, res, p);\n",
    ),
]


def main():
    if len(sys.argv) < 2:
        print("usage: patch-versioned-apk.py /path/to/server.js")
        return 2
    target = sys.argv[1]
    if not os.path.isfile(target):
        print("FAIL: 文件不存在: " + target)
        return 2
    with open(target, "r", encoding="utf-8") as f:
        src = f.read()
    if "APK_VERSIONED_RE" in src:
        print("OK: 已包含带版本号路由（无需重复打补丁）")
        return 0
    out = src
    for idx, (old, new) in enumerate(REPL, 1):
        n = out.count(old)
        if n != 1:
            print("FAIL: 锚点 %d 匹配 %d 次（期望 1），文件未修改，请人工比对: %r" % (idx, n, old.splitlines()[0]))
            return 2
        out = out.replace(old, new, 1)
    if shutil.which("node"):
        tmp = target + ".patchcheck.js"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(out)
        r = subprocess.run(["node", "--check", tmp], capture_output=True, text=True)
        os.remove(tmp)
        if r.returncode != 0:
            print("FAIL: node --check 未通过，未改动任何文件:")
            print(r.stderr.strip())
            return 2
    else:
        print("WARN: 宿主机无 node，跳过语法预检（重启后请用 /api/health 与 curl 验证）")
    bak = target + ".bak-versioned-apk-" + time.strftime("%Y%m%d%H%M%S")
    shutil.copyfile(target, bak)
    tmp2 = target + ".patchwrite.tmp"
    with open(tmp2, "w", encoding="utf-8") as f:
        f.write(out)
    os.replace(tmp2, target)
    print("OK: 补丁已写入，备份: " + bak)
    return 0


if __name__ == "__main__":
    sys.exit(main())
