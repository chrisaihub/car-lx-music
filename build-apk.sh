#!/bin/bash
# 车载音乐 APK 一键构建脚本（无需 Android Studio / Gradle，仅用 build-tools + JDK）
# 用法：./build-apk.sh
set -e

ROOT="$(cd "$(dirname "$0")" && pwd)"
TOOLS="$ROOT/tools"
SDK="$TOOLS/sdk"
BT="$SDK/build-tools/34.0.0"
PLATFORM_JAR="$SDK/platforms/android-34/android.jar"
JDK="$TOOLS/jdk-17.0.21.1+2/Contents/Home"
# 本地有内置 JDK 就用它；CI / 已装 JDK 的环境直接用系统 JAVA_HOME
if [ -x "$JDK/bin/java" ]; then
  export JAVA_HOME="$JDK"
  export PATH="$JAVA_HOME/bin:$PATH"
fi

APP_SRC="$ROOT/android/app/src/main"
BUILD="$ROOT/android/build"
OUT_APK="$ROOT/车载音乐.apk"

echo "==> [1/7] 准备 assets（前端 + 46 个音源内嵌 bundle）"
rm -rf "$BUILD"
mkdir -p "$BUILD/assets" "$BUILD/classes" "$BUILD/dex"
cp -r "$ROOT/public/"* "$BUILD/assets/"
find "$BUILD/assets" -name '.DS_Store' -delete
node "$ROOT/gen-sources-bundle.js" "$BUILD/assets/sources" "$BUILD/assets/sources-bundle.js"
rm -rf "$BUILD/assets/sources"

# v2.0.12 安全：同步令牌不再硬编码进公开仓库的 app.js，由壳层注入 window.CARLX_TOKEN。
# 令牌来源（依次尝试）：环境变量 CARLX_TOKEN / android/signing/carlx-token.txt。
# 两者都缺省时不写该文件 —— APK 可正常使用，仅「多端同步读取侧」需要令牌的功能不可用。
if [ -n "$CARLX_TOKEN" ]; then
  printf '%s' "$CARLX_TOKEN" > "$BUILD/assets/carlx-token.txt"
  echo "    令牌来源：环境变量 CARLX_TOKEN"
elif [ -f "$ROOT/android/signing/carlx-token.txt" ]; then
  cp "$ROOT/android/signing/carlx-token.txt" "$BUILD/assets/carlx-token.txt"
  echo "    令牌来源：android/signing/carlx-token.txt"
else
  echo "    ⚠ 未提供 CARLX_TOKEN（同步读取功能将不可用，其余功能不受影响）"
fi

echo "==> [2/7] 编译 Java（MainActivity）"
mkdir -p "$BUILD/classes"
javac -source 8 -target 8 -encoding UTF-8 \
  -bootclasspath "$PLATFORM_JAR" \
  -classpath "$PLATFORM_JAR" \
  -d "$BUILD/classes" \
  "$APP_SRC/java/com/carlx/music/MainActivity.java"

echo "==> [3/7] d8 转 dex"
"$BT/d8" --release --min-api 21 --lib "$PLATFORM_JAR" --output "$BUILD/dex" \
  $(find "$BUILD/classes" -name '*.class')

echo "==> [4/7] aapt2 打包资源 + assets"
"$BT/aapt2" compile --dir "$APP_SRC/res" -o "$BUILD/res.zip"
"$BT/aapt2" link \
  -o "$BUILD/app-unsigned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$APP_SRC/AndroidManifest.xml" \
  "$BUILD/res.zip" \
  -A "$BUILD/assets" \
  --auto-add-overlay

echo "==> [5/7] 注入 classes.dex"
cd "$BUILD"
cp "$BUILD/dex/classes.dex" "$BUILD/classes.dex"
zip -q -j "$BUILD/app-unsigned.apk" "$BUILD/classes.dex"

echo "==> [6/7] zipalign"
"$BT/zipalign" -f 4 "$BUILD/app-unsigned.apk" "$BUILD/app-aligned.apk"

echo "==> [7/7] 恢复固定签名并签署 APK"
# 固定签名来源（按优先级）：
#   1) 环境变量 CARLX_KEYSTORE_B64 —— CI 从 GitHub Secrets 注入（Base64 的 PKCS12）
#   2) 本地文件 android/signing/carlx-release.p12 —— 本地构建用，已在 .gitignore 中排除
# 两者都取不到时直接失败：绝不现场生成新密钥。
# 原因：每次生成新密钥会导致证书 SHA256 变化，Android 不允许签名变更的 APK 覆盖安装，
#       车机在线更新会直接失败（v1.0.0 / v1.1.0 / v2.0.0 就是这么踩的坑）。
KEY_ALIAS="${CARLX_KEY_ALIAS:-carlx}"
KEY_PASS="${CARLX_KEYSTORE_PASS:-CarLX2026SignKey}"
KEYSTORE="$BUILD/carlx-release.p12"

if [ -n "$CARLX_KEYSTORE_B64" ]; then
  echo "    签名来源：环境变量 CARLX_KEYSTORE_B64"
  if ! printf '%s' "$CARLX_KEYSTORE_B64" | base64 -d > "$KEYSTORE" 2>/dev/null; then
    printf '%s' "$CARLX_KEYSTORE_B64" | base64 -D > "$KEYSTORE"
  fi
elif [ -f "$ROOT/android/signing/carlx-release.p12" ]; then
  echo "    签名来源：android/signing/carlx-release.p12"
  cp "$ROOT/android/signing/carlx-release.p12" "$KEYSTORE"
else
  echo "❌ 找不到固定签名密钥库，已中止构建。"
  echo "   请在仓库 Secrets 配置 CARLX_KEYSTORE_B64，"
  echo "   或把 carlx-release.p12 放到 android/signing/ 目录。"
  exit 1
fi

"$BT/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-type PKCS12 \
  --ks-pass "pass:$KEY_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --ks-key-alias "$KEY_ALIAS" \
  --out "$OUT_APK" \
  "$BUILD/app-aligned.apk"

"$BT/apksigner" verify --print-certs "$OUT_APK" | head -4
# 固定签名的证书指纹，用于核对不同版本是否同一证书（本行各版本必须完全一致）
echo "    签名证书 SHA-256（应与历史版本一致）:"
"$BT/apksigner" verify --print-certs "$OUT_APK" | grep -i "SHA-256" | head -1
rm -f "$KEYSTORE"
echo ""
echo "✅ 构建完成: $OUT_APK"
ls -lh "$OUT_APK"
