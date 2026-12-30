param([Parameter(Mandatory)][string]$OutputDir,[Parameter(Mandatory)][string]$KeyStore,[string]$RepositoryRoot=(Join-Path $PSScriptRoot '../..'))
$ErrorActionPreference='Stop'
if (!$env:PHOENIX_APK_PASS) {throw 'Missing signing password'}
$qr=Join-Path $env:ANDROID_HOME '../zxing.jar'
if (!(Test-Path $qr)) {Invoke-WebRequest 'https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar' -OutFile $qr}
if ((Get-FileHash $qr).Hash -ne '8D8064C1636FDAEF7189DD9055C7D59950A8940A12F2293956446EC3C109FD82') {throw 'ZXing digest mismatch'}
$markdownDir=Join-Path $env:ANDROID_HOME '../markdown-deps'
New-Item -ItemType Directory -Path $markdownDir -Force|Out-Null
$markdownPins=[ordered]@{
 'commonmark'='679338e0b7fc15c02d275d598654b01a149893bc28a87992e90123c8d06af25b'
 'commonmark-ext-gfm-tables'='b54dc332f931e6d07c2766144c087b08f3693677e368151a67020b4e95bb4b99'
 'commonmark-ext-gfm-strikethrough'='7385cb637f04dc4cbda4ddca9c2fcd2af7ac536a50e4c8d2c77f4748bb14bf41'
}
$markdownJars=@(foreach($artifact in $markdownPins.Keys){
 $path=Join-Path $markdownDir "$artifact-0.24.0.jar"
 if(!(Test-Path $path)){Invoke-WebRequest "https://repo.maven.apache.org/maven2/org/commonmark/$artifact/0.24.0/$artifact-0.24.0.jar" -OutFile $path}
 if((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $markdownPins[$artifact]){throw "CommonMark digest mismatch: $artifact"}
 $path
})
$base=Join-Path $PSScriptRoot 'app/src/main'
$jar=Join-Path $env:ANDROID_HOME 'platforms/android-35/android.jar'
$tools=Join-Path $env:ANDROID_HOME 'build-tools/35.0.0'
$work=Join-Path $OutputDir ([guid]::NewGuid().ToString())
New-Item -ItemType Directory "$work/classes","$work/dex","$work/assets"|Out-Null
$ort=Join-Path $env:ANDROID_HOME '../onnxruntime-android-1.23.2.aar'
if (!(Test-Path $ort)) {Invoke-WebRequest 'https://repo.maven.apache.org/maven2/com/microsoft/onnxruntime/onnxruntime-android/1.23.2/onnxruntime-android-1.23.2.aar' -OutFile $ort}
if ((Get-FileHash $ort).Hash -ne '82048D1F462218ADAE4BA76477089AB0BA76093D84F733540066DB1A8BA6B827'){throw 'Unexpected ONNX runtime'}
[IO.Compression.ZipFile]::ExtractToDirectory($ort,"$work/ort")
Rename-Item "$work/ort/jni" lib
$ortJar="$work/ort/classes.jar"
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
& "$env:JAVA_HOME/bin/javac.exe" -encoding UTF-8 --release 8 -classpath "$jar;$qr;$ortJar;$($markdownJars -join ';')" -d "$work/classes" (Get-ChildItem "$base/java" -Filter *.java -Recurse).FullName
Assert-AndroidStep
& "$env:JAVA_HOME/bin/jar.exe" cf "$work/classes.jar" -C "$work/classes" .
Assert-AndroidStep
& "$tools/d8.bat" --lib $jar --min-api 29 "$qr" @markdownJars "$ortJar" --output "$work/dex" "$work/classes.jar"
Assert-AndroidStep
& "$env:JAVA_HOME/bin/jar.exe" uf "$work/base.apk" -C "$work/dex" classes.dex -C "$work/ort" lib
Assert-AndroidStep
& "$tools/zipalign.exe" -p 4 "$work/base.apk" "$work/aligned.apk"
Assert-AndroidStep
& "$tools/apksigner.bat" sign --ks $KeyStore --ks-pass env:PHOENIX_APK_PASS --out "$work/phoenix.apk" "$work/aligned.apk"
Assert-AndroidStep
& "$tools/apksigner.bat" verify --verbose --print-certs "$work/phoenix.apk"
Assert-AndroidStep
Copy-Item "$work/phoenix.apk" "$OutputDir/PHOENIX-Mobile.apk"
Get-FileHash "$OutputDir/PHOENIX-Mobile.apk"
