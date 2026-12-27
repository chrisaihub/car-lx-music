# car-lx-music APK build (v2.0.11) - zero-delete, absolute tool paths, ASCII only
$ErrorActionPreference = 'Continue'  # native tools write notes to stderr; PS5.1 would treat them as fatal under Stop
$ROOT = $PSScriptRoot
$TOOLS = Join-Path $ROOT 'tools'
$BT = Join-Path $TOOLS 'sdk\build-tools\34.0.0'
$PLATFORM_JAR = Join-Path $TOOLS 'sdk\platforms\android-34\android.jar'
$JDK = Join-Path $TOOLS '_jdkraw\jdk-17.0.21.1+2'
$JAVAC = Join-Path $JDK 'bin\javac.exe'
$NODE = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path $NODE)) { throw 'node.exe not found' }
$APP_SRC = Join-Path $ROOT 'android\app\src\main'
$OUT_APK = Join-Path $ROOT 'CarLXMusic-android.apk'
$STAMP = Get-Date -Format 'MMddHHmmss'
$BUILD = Join-Path $ROOT "android\build-211-$STAMP"

$env:JAVA_HOME = $JDK
$env:PATH = "$JDK\bin;$env:PATH"

Write-Host "==> [1/7] assets"
New-Item -ItemType Directory -Path (Join-Path $BUILD 'assets'), (Join-Path $BUILD 'classes'), (Join-Path $BUILD 'dex') -Force | Out-Null
$null = robocopy (Join-Path $ROOT 'public') (Join-Path $BUILD 'assets') /E /XD (Join-Path $ROOT 'public\sources') /NFL /NDL /NJH /NJS /NP
if ($LASTEXITCODE -gt 7) { throw "robocopy failed: $LASTEXITCODE" }
& $NODE (Join-Path $ROOT 'gen-sources-bundle.js') (Join-Path $ROOT 'public\sources') (Join-Path $BUILD 'assets\sources-bundle.js')
if ($LASTEXITCODE -ne 0) { throw 'bundle failed' }

Write-Host "==> [2/7] javac"
& $JAVAC -nowarn -source 8 -target 8 -encoding UTF-8 -classpath $PLATFORM_JAR -d (Join-Path $BUILD 'classes') (Join-Path $APP_SRC 'java\com\carlx\music\MainActivity.java')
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

Write-Host "==> [5/7] inject dex via .NET ZipArchive"
$dexPath = Join-Path $BUILD 'dex\classes.dex'
$apkUnsigned = Join-Path $BUILD 'app-unsigned.apk'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($apkUnsigned, 'Update')
$existing = $zip.GetEntry('classes.dex')
if ($existing) { $existing.Delete() }
$newEntry = $zip.CreateEntry('classes.dex', [System.IO.Compression.CompressionLevel]::Optimal)
$es = $newEntry.Open()
$dexBytes = [System.IO.File]::ReadAllBytes($dexPath)
$es.Write($dexBytes, 0, $dexBytes.Length)
$es.Close()
$zip.Dispose()
Write-Host "dex injected: $($dexBytes.Length) bytes"

Write-Host "==> [6/7] zipalign"
& (Join-Path $BT 'zipalign.exe') -f 4 $apkUnsigned (Join-Path $BUILD 'app-aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

Write-Host "==> [7/7] sign"
$KEYSTORE = Join-Path $BUILD 'carlx-release.p12'
Copy-Item (Join-Path $ROOT 'android\signing\carlx-release.p12') $KEYSTORE -Force
$KEY_PASS = if ($env:CARLX_KEYSTORE_PASS) { $env:CARLX_KEYSTORE_PASS } else { 'CarLX2026SignKey' }
$KEY_ALIAS = if ($env:CARLX_KEY_ALIAS) { $env:CARLX_KEY_ALIAS } else { 'carlx' }
& (Join-Path $BT 'apksigner.bat') sign --ks $KEYSTORE --ks-type PKCS12 --ks-pass "pass:$KEY_PASS" --key-pass "pass:$KEY_PASS" --ks-key-alias $KEY_ALIAS --out $OUT_APK (Join-Path $BUILD 'app-aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'sign failed' }

& (Join-Path $BT 'apksigner.bat') verify --print-certs $OUT_APK | Select-Object -First 4

$fi = Get-Item $OUT_APK
$hash = (Get-FileHash $OUT_APK -Algorithm SHA256).Hash
$md5 = (Get-FileHash $OUT_APK -Algorithm MD5).Hash
Write-Host ""
Write-Host "BUILD OK: $($fi.FullName)"
Write-Host "SIZE: $($fi.Length)"
Write-Host "SHA256: $hash"
Write-Host "MD5: $md5"
Write-Host "BUILD DIR: $BUILD"
