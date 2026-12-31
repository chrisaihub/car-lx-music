#!/bin/bash
# 车载音乐 APK 一键构建脚本（V3.0.1 起：原生 Kotlin + Compose + QuickJS，Gradle 工程在 android/）
# 用法：./build-apk.sh
#   - 版本号只在 android/gradle.properties 改（CARLX_VERSION_NAME / CARLX_VERSION_CODE）
#   - 产物：CarLXMusic-v<版本>-android.apk（带版本号）+ CarLXMusic-android.apk（最新版别名）
#   - 签名：CI 由 CARLX_KEYSTORE_B64 解码；本地放 android/signing/carlx-release.p12
#           两者都没有时仍可编译（产出未签名包），但不会签名，只用于本地编译校验
set -e

ROOT="$(cd "$(dirname "$0")" && pwd)"
JDK="$ROOT/tools/jdk-17.0.21.1+2/Contents/Home"
if [ -x "$JDK/bin/java" ]; then
  export JAVA_HOME="$JDK"
  export PATH="$JAVA_HOME/bin:$PATH"
fi

SIGN_DIR="$ROOT/android/signing"
KEYSTORE="$SIGN_DIR/carlx-release.p12"

if [ -n "$CARLX_KEYSTORE_B64" ] && [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$SIGN_DIR"
  if ! printf '%s' "$CARLX_KEYSTORE_B64" | base64 -d > "$KEYSTORE" 2>/dev/null; then
    printf '%s' "$CARLX_KEYSTORE_B64" | base64 -D > "$KEYSTORE"
  fi
  echo "==> 签名密钥库：已从 CARLX_KEYSTORE_B64 解码到 android/signing/carlx-release.p12"
fi
if [ ! -f "$KEYSTORE" ]; then
  echo "⚠ 未找到固定签名密钥库（android/signing/carlx-release.p12）——本次产出未签名包，仅用于编译校验"
fi

VERSION="$(grep -E '^CARLX_VERSION_NAME=' "$ROOT/android/gradle.properties" | cut -d= -f2 | tr -d '\r')"
if [ -z "$VERSION" ]; then
  echo "❌ android/gradle.properties 缺少 CARLX_VERSION_NAME"
  exit 1
fi

cd "$ROOT/android"
GRADLE_BIN="${CARLX_GRADLE:-./gradlew}"
if [ "$GRADLE_BIN" = "./gradlew" ]; then
  chmod +x ./gradlew 2>/dev/null || true
fi
"$GRADLE_BIN" --no-daemon assembleRelease

OUT_DIR="$ROOT/android/app/build/outputs/apk/release"
APK_SRC="$OUT_DIR/app-release.apk"
if [ ! -f "$APK_SRC" ]; then
  APK_SRC="$OUT_DIR/app-release-unsigned.apk"
fi
if [ ! -f "$APK_SRC" ]; then
  echo "❌ 未找到构建产物（$OUT_DIR）"
  exit 1
fi

OUT_VERSIONED="$ROOT/CarLXMusic-v${VERSION}-android.apk"
cp "$APK_SRC" "$OUT_VERSIONED"
cp "$APK_SRC" "$ROOT/CarLXMusic-android.apk"

# 签名核对（固定证书不应变化；未签名时跳过打印）
APKSIGNER="$ROOT/tools/sdk/build-tools/34.0.0/apksigner"
if [ -x "$APKSIGNER" ] && unzip -l "$OUT_VERSIONED" 2>/dev/null | grep -q 'META-INF/.*\.RSA'; then
  echo "==> 签名证书 SHA-256（应与历史版本一致）："
  "$APKSIGNER" verify --print-certs "$OUT_VERSIONED" | grep -i "SHA-256" | head -1 || true
fi

echo ""
echo "✅ 构建完成:"
ls -lh "$OUT_VERSIONED" "$ROOT/CarLXMusic-android.apk"
