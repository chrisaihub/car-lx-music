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

echo "==> [7/7] 生成签名并签署 APK"
if [ ! -f "$BUILD/debug.keystore" ]; then
  keytool -genkeypair -keystore "$BUILD/debug.keystore" \
    -storepass android -keypass android -alias carlx \
    -dname "CN=CarLXMusic,O=Car,C=CN" \
    -keyalg RSA -keysize 2048 -validity 10000
fi
"$BT/apksigner" sign \
  --ks "$BUILD/debug.keystore" \
  --ks-pass pass:android \
  --key-pass pass:android \
  --ks-key-alias carlx \
  --out "$OUT_APK" \
  "$BUILD/app-aligned.apk"

"$BT/apksigner" verify --print-certs "$OUT_APK" | head -4
echo ""
echo "✅ 构建完成: $OUT_APK"
ls -lh "$OUT_APK"
