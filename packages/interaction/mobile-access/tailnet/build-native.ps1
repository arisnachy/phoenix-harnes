param(
 [Parameter(Mandatory)][string]$OutputDir,
 [Parameter(Mandatory)][string]$GoRoot,
 [Parameter(Mandatory)][string]$GoMobileBin,
 [Parameter(Mandatory)][string]$AndroidSdk,
 [Parameter(Mandatory)][string]$AndroidNdk,
 [Parameter(Mandatory)][string]$JavaHome
)
$ErrorActionPreference='Stop'
$go=Join-Path $GoRoot 'bin/go.exe'
$gomobile=Join-Path $GoMobileBin 'gomobile.exe'
$gobind=Join-Path $GoMobileBin 'gobind.exe'
$expectedMobile='v0.0.0-20261210021432-8278c22f72ca'
if((& $go version) -ne 'go version go1.27.5 windows/amd64'){throw 'Go toolchain mismatch'}
foreach($bin in @($gomobile,$gobind)){
 if(!((& $go version -m $bin) -match ('mod\s+golang.org/x/mobile\s+'+[regex]::Escape($expectedMobile)))){throw 'Go mobile binding version mismatch'}
}
if(!(Select-String -LiteralPath (Join-Path $AndroidNdk 'source.properties') -Pattern '^Pkg.Revision\s*=\s*30\.0\.16248370$')){throw 'Android NDK mismatch'}
$env:PATH=(Join-Path $GoRoot 'bin')+';'+$GoMobileBin+';'+(Join-Path $JavaHome 'bin')+';'+$env:PATH
$env:ANDROID_HOME=$AndroidSdk
$env:ANDROID_NDK_HOME=$AndroidNdk
$env:JAVA_HOME=$JavaHome
$env:GOTOOLCHAIN='local'
$env:GOSUMDB='sum.golang.org'
$env:GOPROXY='https://proxy.golang.org'
$env:GOMAXPROCS='2'
$tags='ts_omit_logtail,ts_omit_netlog,ts_omit_serve,ts_omit_ssh,ts_omit_webclient'
New-Item -ItemType Directory -Path $OutputDir -Force|Out-Null
$dest=(Resolve-Path -LiteralPath $OutputDir).Path
function AssertGoStep{if($LASTEXITCODE -ne 0){throw "Native private link failed ($LASTEXITCODE)"}}
Push-Location $PSScriptRoot
try{
 & $go mod verify;AssertGoStep
 & $go test -p 2 -count=1 -timeout 95s -tags $tags ./...;AssertGoStep
 $exe=Join-Path $dest 'phoenix-private-link.exe'
 $aar=Join-Path $dest 'phoenix-tailnet.aar'
 & $go build -trimpath -ldflags '-s -w' -tags $tags -o $exe ./cmd/phoenix-private-link;AssertGoStep
 & $gomobile bind -target 'android/arm64,android/amd64' -androidapi 29 -javapkg ai.phoenix -tags $tags -trimpath -ldflags '-s -w' -o $aar ./mobilebind;AssertGoStep
 $noticesSha256=& (Join-Path $PSScriptRoot 'collect-notices.ps1') -OutputDir $dest -GoRoot $GoRoot
 $receipt=[ordered]@{version=1;noticesSha256=$noticesSha256;sha256=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant();aarSha256=(Get-FileHash -LiteralPath $aar -Algorithm SHA256).Hash.ToLowerInvariant();tailscale='v1.106.7';gomobile=$expectedMobile}
 [IO.File]::WriteAllText((Join-Path $dest 'private-link-runtime-v1.json'),($receipt | ConvertTo-Json),(New-Object Text.UTF8Encoding($false)))
 $receipt | ConvertTo-Json -Compress
}finally{Pop-Location}
