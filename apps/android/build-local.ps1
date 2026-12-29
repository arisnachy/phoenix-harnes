param([Parameter(Mandatory)][string]$OutputDir,[Parameter(Mandatory)][string]$KeyStore,[string]$RepositoryRoot=(Join-Path $PSScriptRoot '../..'))
$ErrorActionPreference='Stop'
if (!$env:PHOENIX_APK_PASS) {throw 'Missing signing password'}
$qr=Join-Path $env:ANDROID_HOME '../zxing.jar'
if (!(Test-Path $qr)) {Invoke-WebRequest 'https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar' -OutFile $qr}
if ((Get-FileHash $qr).Hash -ne '8D8064C1636FDAEF7189DD9055C7D59950A8940A12F2293956446EC3C109FD82') {throw 'ZXing digest mismatch'}
$base=Join-Path $PSScriptRoot 'app/src/main'
$jar=Join-Path $env:ANDROID_HOME 'platforms/android-35/android.jar'
$tools=Join-Path $env:ANDROID_HOME 'build-tools/35.0.0'
$work=Join-Path $OutputDir ([guid]::NewGuid().ToString())
New-Item -ItemType Directory "$work/classes","$work/dex","$work/assets"|Out-Null
Copy-Item -Path "$base/assets/*" -Destination "$work/assets" -Recurse
$root=(Resolve-Path -LiteralPath $RepositoryRoot).Path
$esbuild=Join-Path $root 'node_modules/.pnpm/esbuild@0.28.1/node_modules/esbuild/lib/main.js'
$entry=Join-Path $root 'apps/android/finix-mobile-entry.ts'
$bundle=Join-Path $work 'assets/finix-mobile.js'
& node -e "require(process.argv[1]).buildSync({entryPoints:[process.argv[2]],bundle:true,platform:'browser',format:'iife',outfile:process.argv[3],minify:true,legalComments:'inline'})" $esbuild $entry $bundle
if($LASTEXITCODE -ne 0){throw 'Finix stage bundle failed'}
Copy-Item -LiteralPath (Join-Path $root 'apps/web/public/assets/kira-agents/finix-team.png') -Destination "$work/assets/finix-team.png"
Copy-Item -LiteralPath (Join-Path $root 'node_modules/.pnpm/three@0.183.2/node_modules/three/LICENSE') -Destination "$work/assets/ThreeJS.txt"
function Assert-AndroidStep { if ($LASTEXITCODE -ne 0) { throw "Android build failed ($LASTEXITCODE)" } }
& "$tools/aapt2.exe" compile --dir "$base/res" -o "$work/resources.zip"
Assert-AndroidStep
& "$tools/aapt2.exe" link "$work/resources.zip" -A "$work/assets" --manifest "$base/AndroidManifest.xml" -I $jar -o "$work/base.apk"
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
