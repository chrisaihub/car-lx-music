# ============================================================
# car-lx-music APK 构建脚本（Windows / PowerShell 版）
# 等价于 build-apk.sh，用于本机无 WSL / Git Bash 的环境。
# 流程：assets 复制 -> 音源 bundle(esbuild 降级) -> javac -> d8 -> aapt2 ->
#       注入 classes.dex -> zipalign -> apksigner(固定签名)
# 用法： powershell -ExecutionPolicy Bypass -File .\build-apk.ps1
# ============================================================
$ErrorActionPreference = 'Stop'
$ROOT = $PSScriptRoot
$TOOLS = Join-Path $ROOT 'tools'
$BT = Join-Path $TOOLS 'sdk\build-tools\34.0.0'
$PLATFORM_JAR = Join-Path $TOOLS 'sdk\platforms\android-34\android.jar'
$JDK = Join-Path $TOOLS '_jdkraw\jdk-17.0.21.1+2'
$JAVAC = Join-Path $JDK 'bin\javac.exe'
$APP_SRC = Join-Path $ROOT 'android\app\src\main'
$OUT_APK = Join-Path $ROOT 'CarLXMusic-android.apk'
$STAMP = Get-Date -Format 'MMddHHmmss'
$BUILD = Join-Path $ROOT "android\build-208-$STAMP"

$env:JAVA_HOME = $JDK
$env:PATH = "$JDK\bin;$env:PATH"

Write-Host "==> [1/7] 准备 assets（前端 + 全部音源内联 bundle）"
if (Test-Path $BUILD) { Remove-Item $BUILD -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $BUILD 'assets'), (Join-Path $BUILD 'classes'), (Join-Path $BUILD 'dex') -Force | Out-Null
Copy-Item (Join-Path $ROOT 'public\*') (Join-Path $BUILD 'assets') -Recurse -Force
Get-ChildItem (Join-Path $BUILD 'assets') -Filter 'app-update_*.json' | Remove-Item -Force -ErrorAction SilentlyContinue
node (Join-Path $ROOT 'gen-sources-bundle.js') (Join-Path $BUILD 'assets\sources') (Join-Path $BUILD 'assets\sources-bundle.js')
if ($LASTEXITCODE -ne 0) { throw '音源 bundle 生成失败' }
Remove-Item (Join-Path $BUILD 'assets\sources') -Recurse -Force

Write-Host "==> [2/7] 编译 Java（MainActivity）"
& $JAVAC -nowarn -source 8 -target 8 -encoding UTF-8 `
  -classpath $PLATFORM_JAR -d (Join-Path $BUILD 'classes') `
  (Join-Path $APP_SRC 'java\com\carlx\music\MainActivity.java')
if ($LASTEXITCODE -ne 0) { throw 'javac 失败' }

Write-Host "==> [3/7] d8 转 dex"
$classFiles = Get-ChildItem (Join-Path $BUILD 'classes') -Recurse -Filter *.class | ForEach-Object { $_.FullName }
& (Join-Path $BT 'd8.bat') --release --min-api 21 --lib $PLATFORM_JAR `
  --output (Join-Path $BUILD 'dex') @classFiles
if ($LASTEXITCODE -ne 0) { throw 'd8 失败' }

Write-Host "==> [4/7] aapt2 打包资源 + assets"
& (Join-Path $BT 'aapt2.exe') compile --dir (Join-Path $APP_SRC 'res') -o (Join-Path $BUILD 'res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile 失败' }
& (Join-Path $BT 'aapt2.exe') link `
  -o (Join-Path $BUILD 'app-unsigned.apk') `
  -I $PLATFORM_JAR `
  --manifest (Join-Path $APP_SRC 'AndroidManifest.xml') `
  (Join-Path $BUILD 'res.zip') `
  -A (Join-Path $BUILD 'assets') `
  --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link 失败' }

Write-Host "==> [5/7] 注入 classes.dex（Python zipfile 追加，保留既有条目压缩方式）"
Copy-Item (Join-Path $BUILD 'dex\classes.dex') (Join-Path $BUILD 'classes.dex') -Force
$py = @'
import sys, zipfile, shutil, os
apk, dex = sys.argv[1], sys.argv[2]
tmp = apk + '.tmp'
with zipfile.ZipFile(apk, 'r') as zin:
    infos = zin.infolist()
    with zipfile.ZipFile(tmp, 'w') as zout:
        for it in infos:
            if it.filename == 'classes.dex':
                continue
            data = zin.read(it.filename)
            ni = zipfile.ZipInfo(it.filename, date_time=it.date_time)
            ni.compress_type = it.compress_type
            ni.external_attr = it.external_attr
            zout.writestr(ni, data)
        zout.write(dex, 'classes.dex', compress_type=zipfile.ZIP_DEFLATED)
os.replace(tmp, apk)
print('classes.dex 注入完成')
'@
$pyPath = Join-Path $BUILD 'add-dex.py'
Set-Content -Path $pyPath -Value $py -Encoding UTF8
python $pyPath (Join-Path $BUILD 'app-unsigned.apk') (Join-Path $BUILD 'classes.dex')
if ($LASTEXITCODE -ne 0) { throw 'dex 注入失败' }

Write-Host "==> [6/7] zipalign"
& (Join-Path $BT 'zipalign.exe') -f 4 (Join-Path $BUILD 'app-unsigned.apk') (Join-Path $BUILD 'app-aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }

Write-Host "==> [7/7] 固定签名并输出 APK"
$KEYSTORE = Join-Path $BUILD 'carlx-release.p12'
Copy-Item (Join-Path $ROOT 'android\signing\carlx-release.p12') $KEYSTORE -Force
$KEY_PASS = if ($env:CARLX_KEYSTORE_PASS) { $env:CARLX_KEYSTORE_PASS } else { 'CarLX2026SignKey' }
$KEY_ALIAS = if ($env:CARLX_KEY_ALIAS) { $env:CARLX_KEY_ALIAS } else { 'carlx' }
& (Join-Path $BT 'apksigner.bat') sign `
  --ks $KEYSTORE --ks-type PKCS12 `
  --ks-pass "pass:$KEY_PASS" --key-pass "pass:$KEY_PASS" `
  --ks-key-alias $KEY_ALIAS `
  --out $OUT_APK (Join-Path $BUILD 'app-aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'apksigner 签名失败' }

& (Join-Path $BT 'apksigner.bat') verify --print-certs $OUT_APK | Select-Object -First 4
Remove-Item $KEYSTORE -Force -ErrorAction SilentlyContinue

$fi = Get-Item $OUT_APK
$hash = (Get-FileHash $OUT_APK -Algorithm SHA256).Hash
Write-Host ""
Write-Host "构建完成: $($fi.FullName)"
Write-Host "大小: $($fi.Length) B"
Write-Host "SHA256: $hash"
Write-Host "构建目录: $BUILD"
