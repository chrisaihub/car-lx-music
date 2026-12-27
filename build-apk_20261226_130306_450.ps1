# car-lx-music APK build (Windows / PowerShell edition, ASCII only)
# Equivalent to build-apk.sh for hosts without WSL / Git Bash.
# Steps: assets -> sources bundle -> javac -> d8 -> aapt2 link -> add classes.dex
#        -> zipalign -> apksigner (fixed release keystore)
# Usage: powershell -ExecutionPolicy Bypass -File .\build-apk.ps1
$ErrorActionPreference = 'Stop'
$ROOT = $PSScriptRoot
$TOOLS = Join-Path $ROOT 'tools'
$BT = Join-Path $TOOLS 'sdk\build-tools\34.0.0'
$PLATFORM_JAR = Join-Path $TOOLS 'sdk\platforms\android-34\android.jar'
$JDK = Join-Path $TOOLS '_jdkraw\jdk-17.0.21.1+2'
$APP_SRC = Join-Path $ROOT 'android\app\src\main'
$OUT_APK = Join-Path $ROOT 'CarLXMusic-android.apk'
$STAMP = Get-Date -Format 'MMddHHmmss'
$BUILD = Join-Path $ROOT "android\build-206-$STAMP"

$env:JAVA_HOME = $JDK
$env:PATH = "$JDK\bin;$env:PATH"

Write-Host "==> [1/7] prepare assets"
if (Test-Path $BUILD) { Remove-Item $BUILD -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $BUILD 'assets') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $BUILD 'classes') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $BUILD 'dex') -Force | Out-Null
Copy-Item (Join-Path $ROOT 'public\*') (Join-Path $BUILD 'assets') -Recurse -Force
& node (Join-Path $ROOT 'gen-sources-bundle.js') (Join-Path $BUILD 'assets\sources') (Join-Path $BUILD 'assets\sources-bundle.js')
if ($LASTEXITCODE -ne 0) { throw 'sources bundle failed' }
Remove-Item (Join-Path $BUILD 'assets\sources') -Recurse -Force

Write-Host "==> [2/7] javac"
& (Join-Path $JDK 'bin\javac.exe') -nowarn -source 8 -target 8 -encoding UTF-8 -classpath $PLATFORM_JAR -d (Join-Path $BUILD 'classes') (Join-Path $APP_SRC 'java\com\carlx\music\MainActivity.java')
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }

Write-Host "==> [3/7] d8"
$classFiles = Get-ChildItem (Join-Path $BUILD 'classes') -Recurse -Filter *.class | ForEach-Object { $_.FullName }
& (Join-Path $BT 'd8.bat') --release --min-api 21 --lib $PLATFORM_JAR --output (Join-Path $BUILD 'dex') @classFiles
if ($LASTEXITCODE -ne 0) { throw 'd8 failed' }

Write-Host "==> [4/7] aapt2"
& (Join-Path $BT 'aapt2.exe') compile --dir (Join-Path $APP_SRC 'res') -o (Join-Path $BUILD 'res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile failed' }
& (Join-Path $BT 'aapt2.exe') link -o (Join-Path $BUILD 'app-unsigned.apk') -I $PLATFORM_JAR --manifest (Join-Path $APP_SRC 'AndroidManifest.xml') (Join-Path $BUILD 'res.zip') -A (Join-Path $BUILD 'assets') --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link failed' }

Write-Host "==> [5/7] inject classes.dex"
Copy-Item (Join-Path $BUILD 'dex\classes.dex') (Join-Path $BUILD 'classes.dex') -Force
& python (Join-Path $TOOLS 'add-dex.py') (Join-Path $BUILD 'app-unsigned.apk') (Join-Path $BUILD 'classes.dex')
if ($LASTEXITCODE -ne 0) { throw 'dex inject failed' }

Write-Host "==> [6/7] zipalign"
& (Join-Path $BT 'zipalign.exe') -f 4 (Join-Path $BUILD 'app-unsigned.apk') (Join-Path $BUILD 'app-aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

Write-Host "==> [7/7] sign"
$KEYSTORE = Join-Path $BUILD 'carlx-release.p12'
Copy-Item (Join-Path $ROOT 'android\signing\carlx-release.p12') $KEYSTORE -Force
$KEY_PASS = 'CarLX2026SignKey'
if ($env:CARLX_KEYSTORE_PASS) { $KEY_PASS = $env:CARLX_KEYSTORE_PASS }
$KEY_ALIAS = 'carlx'
if ($env:CARLX_KEY_ALIAS) { $KEY_ALIAS = $env:CARLX_KEY_ALIAS }
& (Join-Path $BT 'apksigner.bat') sign --ks $KEYSTORE --ks-type PKCS12 --ks-pass "pass:$KEY_PASS" --key-pass "pass:$KEY_PASS" --ks-key-alias $KEY_ALIAS --out $OUT_APK (Join-Path $BUILD 'app-aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'apksigner failed' }
& (Join-Path $BT 'apksigner.bat') verify --print-certs $OUT_APK | Select-Object -First 3
Remove-Item $KEYSTORE -Force -ErrorAction SilentlyContinue

$fi = Get-Item $OUT_APK
Write-Host ""
Write-Host "APK  : $($fi.FullName)"
Write-Host "SIZE : $($fi.Length) B"
Write-Host "SHA256: $((Get-FileHash $OUT_APK -Algorithm SHA256).Hash)"
Write-Host "BUILD: $BUILD"
