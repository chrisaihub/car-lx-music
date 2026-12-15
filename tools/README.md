# tools/ — 本地 Android 构建工具链（不纳入版本库）

`build-apk.sh` 需要 JDK 17 + Android SDK 的 `platforms;android-34` 与 `build-tools;34.0.0`。
`tools/` 目录约 1.1GB，已被 `.gitignore` 忽略，按下面步骤在本地（或 CI）生成即可。

## macOS / Linux 手动安装

```bash
mkdir -p tools && cd tools

# 1) JDK 17（macOS x64 示例；Apple Silicon 把 x64 换成 aarch64；Linux 用 `uname -s` 对应包）
curl -sL -o jdk17.tar.gz "https://api.adoptium.net/v3/binary/latest/17/ga/mac/x64/jdk/hotspot/normal/eclipse"
tar xzf jdk17.tar.gz                      # 解压出 jdk-17.0.x+y/Contents/Home

# 2) Android 命令行工具（按系统选包名：mac / linux / windows）
curl -sL -o cmdtools.zip "https://dl.google.com/android/repository/commandlinetools-mac-11076708_latest.zip"
unzip -q cmdtools.zip
mkdir -p sdk/cmdline-tools/latest
mv cmdline-tools/* sdk/cmdline-tools/latest/

# 3) 安装 platform + build-tools
export JAVA_HOME="$PWD/jdk-17.0.21.1+2/Contents/Home"; export PATH="$JAVA_HOME/bin:$PATH"
yes | ./sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root="$PWD/sdk" --licenses
./sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root="$PWD/sdk" "platforms;android-34" "build-tools;34.0.0"

cd .. && ./build-apk.sh
```

## 不想本地装工具链？

推送到 `main` 后，GitHub Actions（`.github/workflows/build.yml`）会自动下载工具链、
构建 `车载音乐.apk` 并发布到 Releases，无需本地环境。
