#requires -Version 5.1
[CmdletBinding()]
param(
 [switch]$EnableInPhoenix,
 [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'PHOENIX\image-flux-v0.49.0')
)
$ErrorActionPreference='Stop'
$stage=[System.IO.Path]::GetFullPath($InstallRoot)
if ($stage -eq [System.IO.Path]::GetPathRoot($stage)) { throw 'Select a dedicated FLUX installation directory.' }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
$assets=@(
@('diffusion_models/flux-2-klein-4b-fp8.safetensors','https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8/resolve/5b4408e59397a4a37ccb46afe426d8ed86379441/flux-2-klein-4b-fp8.safetensors','97ed34fe0567e436200f2faee3939b88f2b5d99f8af2a4dc16532c4245c0ccb6'),
@('vae/flux2-vae.safetensors','https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors','868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3'),
@('text_encoders/qwen_3_4b.safetensors','https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/text_encoders/qwen_3_4b.safetensors','6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a')
)

function Get-VerifiedAsset([string]$Target,[string]$Url,[string]$Sha256) {
 if (Test-Path -LiteralPath $Target) {
  if ((Get-FileHash -LiteralPath $Target).Hash -ne $Sha256) { throw "Existing file failed SHA256: $Target" }
  return
 }
 New-Item -ItemType Directory -Path (Split-Path -Parent $Target) -Force | Out-Null
 $partial="$Target.part"
 if (Test-Path -LiteralPath $partial) {
  if ((Get-FileHash -LiteralPath $partial).Hash -eq $Sha256) {
   Move-Item -LiteralPath $partial -Destination $Target
   return
  }
 }
 & curl.exe -fLsS --connect-timeout 20 --max-time 3600 --retry 2 -C - -o $partial $Url
 if ($LASTEXITCODE -ne 0) { throw "Download incomplete (curl $LASTEXITCODE): $Target" }
 if ((Get-FileHash -LiteralPath $partial).Hash -ne $Sha256) { throw "SHA256 mismatch: $partial" }
 Move-Item -LiteralPath $partial -Destination $Target
}
$lockPath=Join-Path $stage '.install.lock'
$lock=[System.IO.File]::Open($lockPath,[System.IO.FileMode]::OpenOrCreate,[System.IO.FileAccess]::ReadWrite,[System.IO.FileShare]::None)
try {
 $archive=Join-Path $stage 'comfy-v0.49.0-cu126.7z'
 $portable=Join-Path $stage 'ComfyUI_windows_portable'
 $python=Join-Path $portable 'python_embeded\python.exe'
 $main=Join-Path $portable 'ComfyUI\main.py'
 if ((Test-Path -LiteralPath $portable) -and (-not (Test-Path -LiteralPath (Join-Path $portable '.phoenix-verified-release')))) {
  throw 'A ComfyUI directory already exists without the verified release marker; use a separate directory.'
 }
 if (-not (Test-Path -LiteralPath $portable)) {
  Get-VerifiedAsset $archive 'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.49.0/ComfyUI_windows_portable_nvidia_cu126.7z' '5ee30187506bd2414dc83d8cc5d48002aa91b93d04f2bba8a2a40df2339ffc9c'
  $unpack=Join-Path $stage ('extract-'+[guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $unpack | Out-Null
  & tar.exe -xf $archive -C $unpack
  if ($LASTEXITCODE -ne 0) { throw 'ComfyUI extraction failed.' }
  $source=Join-Path $unpack 'ComfyUI_windows_portable'
  if (-not (Test-Path -LiteralPath (Join-Path $source 'python_embeded\python.exe')) -or -not (Test-Path -LiteralPath (Join-Path $source 'ComfyUI\main.py'))) {
   throw 'ComfyUI archive structure was not the expected NVIDIA portable release.'
  }
  Set-Content -LiteralPath (Join-Path $source '.phoenix-verified-release') -Value 'v0.49.0-cu126'
  Move-Item -LiteralPath $source -Destination $portable
 }
 if (-not (Test-Path -LiteralPath $python) -or -not (Test-Path -LiteralPath $main)) { throw 'ComfyUI runtime files are missing.' }
 foreach ($asset in $assets) {
  $target=Join-Path (Join-Path $portable 'ComfyUI\models') $asset[0]
  $download=Join-Path (Join-Path $stage 'models') $asset[0]
  if (-not (Test-Path -LiteralPath $target)) {
   Get-VerifiedAsset $download $asset[1] $asset[2]
   New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
   New-Item -ItemType HardLink -Path $target -Target $download | Out-Null
  } elseif ((Get-FileHash -LiteralPath $target).Hash -ne $asset[2]) { throw "Existing model does not match SHA256: $($asset[0])" }
 }
 if ($EnableInPhoenix) {
  $homePath = if ($env:PHOENIX_HOME) { [IO.Path]::GetFullPath($env:PHOENIX_HOME) } else { Join-Path $env:USERPROFILE '.phoenix' }
  New-Item -ItemType Directory -Path $homePath -Force | Out-Null
  $config = Join-Path $homePath 'flux-gpu-root.txt'
  if (Test-Path -LiteralPath $config) {
   if ((Get-Content -LiteralPath $config -Raw).Trim() -ne $stage) { throw 'A different FLUX installation is already enabled; no settings changed.' }
  } else {
   $stream = [IO.File]::Open($config, [IO.FileMode]::CreateNew)
   try { $data=[Text.Encoding]::UTF8.GetBytes($stage); $stream.Write($data,0,$data.Length) } finally { $stream.Dispose() }
  }
 }
 [pscustomobject]@{ status='installed'; runtime='v0.49.0-cu126'; model='FLUX.2 Klein 4B FP8'; python=$python; main=$main } | ConvertTo-Json -Compress
} finally { $lock.Dispose() }
