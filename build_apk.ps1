param(
    [string]$Version = "2.0.0",
    [switch]$SkipTest
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$toolsRoot = "G:\AndroidBuildTools"
$jdk = "$toolsRoot\jdk17"
$gradle = "$toolsRoot\gradle-8.7\bin\gradle.bat"
$sdk = "$toolsRoot\sdk"

if (-not (Test-Path "$jdk\bin\java.exe")) { throw "JDK 17 missing at $jdk" }
if (-not (Test-Path $gradle)) { throw "Gradle 8.7 missing at $gradle" }
if (-not (Test-Path "$sdk\platforms\android-34\android.jar")) { throw "Android SDK 34 missing at $sdk" }

$env:JAVA_HOME = $jdk
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:PATH = "$jdk\bin;$sdk\platform-tools;$sdk\build-tools\34.0.0;$env:PATH"

# Load release signing keystore metadata from AppData (NEVER stored inside repo!)
$ksMetaPath = Join-Path $env:APPDATA "EloJatekszinkron\android_keystore.json"
if (-not (Test-Path $ksMetaPath)) { throw "Keystore metadata missing: $ksMetaPath" }
$ksMeta = Get-Content $ksMetaPath -Raw | ConvertFrom-Json
$env:IFC_KEYSTORE_PATH = $ksMeta.storeFile
$env:IFC_KEYSTORE_PASS = $ksMeta.storePassword
$env:IFC_KEY_ALIAS     = $ksMeta.keyAlias
$env:IFC_KEY_PASS      = $ksMeta.keyPassword

Write-Host "1/4: Web UI szinkronizalasa android/app/src/main/assets/www/ ..." -ForegroundColor Cyan
$wwwDir = Join-Path $PSScriptRoot "android\app\src\main\assets\www"
if (Test-Path $wwwDir) { Remove-Item $wwwDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $wwwDir | Out-Null
Copy-Item "index.html", "manifest.json" $wwwDir -Force
Copy-Item "css", "js", "assets" $wwwDir -Recurse -Force

# Update local.properties
$sdkEscaped = $sdk -replace '\\', '\\'
[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot "android\local.properties"), "sdk.dir=$sdkEscaped`r`n", (New-Object System.Text.UTF8Encoding($false)))

Set-Location (Join-Path $PSScriptRoot "android")

if (-not $SkipTest) {
    Write-Host "2/4: Elo Edge AI Neural (Noemi & Tamas) JVM teszt futtatasa..." -ForegroundColor Cyan
    & $gradle testDebugUnitTest --info
    if ($LASTEXITCODE -ne 0) { throw "EdgeTtsLiveTest sikertelen!" }
}

Write-Host "3/4: Alairt Release APK forditasa (v$Version)..." -ForegroundColor Cyan
& $gradle assembleRelease
if ($LASTEXITCODE -ne 0) { throw "Gradle assembleRelease sikertelen!" }

$builtApk = Join-Path $PSScriptRoot "android\app\build\outputs\apk\release\app-release.apk"
if (-not (Test-Path $builtApk)) { throw "Built APK not found: $builtApk" }
$outApk = Join-Path $PSScriptRoot "Instal-Fordito-Mobil.apk"
Copy-Item $builtApk $outApk -Force

Write-Host "4/4: APK alairas ellenorzese (apksigner)..." -ForegroundColor Cyan
& "$sdk\build-tools\34.0.0\apksigner.bat" verify --print-certs $outApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed!" }

$mb = [math]::Round((Get-Item $outApk).Length / 1MB, 2)
Write-Host "KESZ! $outApk ($mb MB)" -ForegroundColor Green
