param([Parameter(Mandatory)][string]$OutputDir,[Parameter(Mandatory)][string]$KeyStore)
$ErrorActionPreference='Stop'
if (!$env:PHOENIX_APK_PASS) {throw 'Missing signing password'}
$qr=Join-Path $env:ANDROID_HOME '../zxing.jar'
if (!(Test-Path $qr)) {Invoke-WebRequest 'https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar' -OutFile $qr}
if ((Get-FileHash $qr).Hash -ne '8D8064C1636FDAEF7189DD9055C7D59950A8940A12F2293956446EC3C109FD82') {throw 'ZXing digest mismatch'}
$base=Join-Path $PSScriptRoot 'app/src/main'
$jar=Join-Path $env:ANDROID_HOME 'platforms/android-35/android.jar'
$tools=Join-Path $env:ANDROID_HOME 'build-tools/35.0.0'
$work=Join-Path $OutputDir ([guid]::NewGuid().ToString())
New-Item -ItemType Directory "$work/classes","$work/dex"|Out-Null
function Assert-AndroidStep { if ($LASTEXITCODE -ne 0) { throw "Android build failed ($LASTEXITCODE)" } }
& "$tools/aapt2.exe" link -A "$base/assets" --manifest "$base/AndroidManifest.xml" -I $jar -o "$work/base.apk"
Assert-AndroidStep
& "$env:JAVA_HOME/bin/javac.exe" -encoding UTF-8 --release 8 -classpath "$jar;$qr" -d "$work/classes" (Get-ChildItem "$base/java" -Filter *.java -Recurse).FullName
Assert-AndroidStep
& "$env:JAVA_HOME/bin/jar.exe" cf "$work/classes.jar" -C "$work/classes" .
Assert-AndroidStep
& "$tools/d8.bat" --lib $jar --min-api 29 "$qr" --output "$work/dex" "$work/classes.jar"
Assert-AndroidStep
& "$env:JAVA_HOME/bin/jar.exe" uf "$work/base.apk" -C "$work/dex" classes.dex
Assert-AndroidStep
& "$tools/zipalign.exe" -p 4 "$work/base.apk" "$work/aligned.apk"
Assert-AndroidStep
& "$tools/apksigner.bat" sign --ks $KeyStore --ks-pass env:PHOENIX_APK_PASS --out "$work/phoenix.apk" "$work/aligned.apk"
Assert-AndroidStep
& "$tools/apksigner.bat" verify --verbose --print-certs "$work/phoenix.apk"
Assert-AndroidStep
Copy-Item "$work/phoenix.apk" "$OutputDir/PHOENIX-Mobile.apk"
Get-FileHash "$OutputDir/PHOENIX-Mobile.apk"
