param([Parameter(Mandatory)][string]$OutputDir,[Parameter(Mandatory)][string]$KeyStore,[string]$RepositoryRoot=(Join-Path $PSScriptRoot '../..'),[string]$TailnetAar,[string]$TailnetSha256,[string]$TailnetNotices,[string]$TailnetNoticesSha256)
$ErrorActionPreference='Stop'
if (!$env:PHOENIX_APK_PASS) {throw 'Missing signing password'}
if(!$TailnetAar -or !$TailnetSha256 -or $TailnetSha256 -notmatch '^[a-fA-F0-9]{64}$'){throw 'Verified embedded Tailscale AAR required for this APK build'}
if(!(Test-Path -LiteralPath $TailnetAar -PathType Leaf) -or (Get-FileHash -LiteralPath $TailnetAar -Algorithm SHA256).Hash -ne $TailnetSha256.ToUpperInvariant()){throw 'Embedded Tailscale AAR digest mismatch'}
if(!$TailnetNotices -or $TailnetNoticesSha256 -notmatch '^[a-fA-F0-9]{64}$' -or !(Test-Path -LiteralPath $TailnetNotices -PathType Leaf) -or (Get-FileHash -LiteralPath $TailnetNotices -Algorithm SHA256).Hash -ne $TailnetNoticesSha256.ToUpperInvariant()){throw 'Verified private link license notices required'}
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
# The library is part of the single signed APK, not an installed companion app.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$tailnetDir=Join-Path $work 'tailnet'
New-Item -ItemType Directory "$tailnetDir","$tailnetDir/lib/arm64-v8a","$tailnetDir/lib/x86_64"|Out-Null
$zip=[IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $TailnetAar).Path)
try{
 foreach($entry in @('classes.jar','jni/arm64-v8a/libgojni.so','jni/x86_64/libgojni.so')){
  $file=$zip.GetEntry($entry)
  if(!$file -or $file.Length -le 0 -or $file.Length -gt 32MB){throw "Invalid embedded network entry: $entry"}
  $destination=Join-Path $tailnetDir ($entry -replace '^jni/','lib/')
  [IO.Compression.ZipFileExtensions]::ExtractToFile($file,$destination,$false)
 }
}finally{$zip.Dispose()}
$tailnetJar=Join-Path $tailnetDir 'classes.jar'
Copy-Item -Path "$base/assets/*" -Destination "$work/assets" -Recurse
Copy-Item -LiteralPath $TailnetNotices -Destination "$work/assets/PRIVATE-LINK-NOTICES.txt"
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
& "$env:JAVA_HOME/bin/javac.exe" -encoding UTF-8 --release 8 -classpath "$jar;$qr;$($markdownJars -join ';');$tailnetJar" -d "$work/classes" (Get-ChildItem "$base/java" -Filter *.java -Recurse).FullName
Assert-AndroidStep
& "$env:JAVA_HOME/bin/jar.exe" cf "$work/classes.jar" -C "$work/classes" .
Assert-AndroidStep
& "$tools/d8.bat" --lib $jar --min-api 29 "$qr" @markdownJars "$tailnetJar" --output "$work/dex" "$work/classes.jar"
Assert-AndroidStep
& "$env:JAVA_HOME/bin/jar.exe" uf "$work/base.apk" -C "$work/dex" classes.dex
Assert-AndroidStep
& "$env:JAVA_HOME/bin/jar.exe" uf "$work/base.apk" -C "$tailnetDir" lib
Assert-AndroidStep
& "$tools/zipalign.exe" -p 4 "$work/base.apk" "$work/aligned.apk"
Assert-AndroidStep
& "$tools/apksigner.bat" sign --ks $KeyStore --ks-pass env:PHOENIX_APK_PASS --out "$work/phoenix.apk" "$work/aligned.apk"
Assert-AndroidStep
& "$tools/apksigner.bat" verify --verbose --print-certs "$work/phoenix.apk"
Assert-AndroidStep
Copy-Item "$work/phoenix.apk" "$OutputDir/PHOENIX-Mobile.apk"
Get-FileHash "$OutputDir/PHOENIX-Mobile.apk"
