#requires -Version 5.1
[CmdletBinding()]
param(
 [string]$Root = (Join-Path $env:LOCALAPPDATA 'PHOENIX\media'),
 [switch]$PlanOnly,
 [string]$ReuseQwenRoot,
 [string]$ReuseH3Root,
 [switch]$ConfirmModelTerms
)
$ErrorActionPreference='Stop'
$profile='minimax-h3-rtx3060-v1'
$target=Join-Path ([IO.Path]::GetFullPath($Root)) $profile
$manifest=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'phoenix-media-assets.json') -Raw | ConvertFrom-Json
if ($manifest.schema -ne 1 -or $manifest.assets.Count -ne 11) { throw 'Manifiesto de modelos no válido.' }
$assets=@($manifest.assets)
foreach($asset in $assets) {
 if($asset.group -notin @('runtime','qwen','h3') -or $asset.name -notmatch '^[A-Za-z0-9_.-]+$' -or $asset.name -in @('.','..') -or
   $asset.sha -notmatch '^[a-f0-9]{64}$' -or $asset.bytes -lt 1 -or $asset.url -notmatch '^https://(huggingface\.co|github\.com)/') {
   throw 'Dependencia no admitida en el manifiesto.'
 }
}
if($PlanOnly) {
 [pscustomobject]@{ profile=$profile; path=$target; files=$assets.Count; downloadBytes=($assets | Measure-Object -Property bytes -Sum).Sum; licenseUrls=$manifest.licenses } | ConvertTo-Json -Depth 5 -Compress
 return
}
if(-not $ConfirmModelTerms) { throw 'Debes confirmar que aceptas las licencias de los modelos y que el uso está autorizado en tu territorio.' }
$gpu= & nvidia-smi.exe --query-gpu=name,memory.total --format=csv,noheader,nounits --id=0
if ($LASTEXITCODE -or $gpu -notmatch 'RTX 3060,\s*(\d+)' -or [int]$Matches[1] -lt 12000) { throw 'Este perfil solo está validado en una RTX 3060 de 12 GB.' }
New-Item -ItemType Directory -Path $target -Force | Out-Null
$lock=[IO.File]::Open((Join-Path $target '.install.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
function Verified([string]$path,$asset) {
 if(-not(Test-Path -LiteralPath $path -PathType Leaf)){return $false}
 return ((Get-Item -LiteralPath $path).Length -eq $asset.bytes -and (Get-FileHash -LiteralPath $path).Hash -eq $asset.sha)
}
try {
 $layout=@{ runtime='archives'; h3='h3\models'; qwen='qwen\verified-models' }
 $missing=[int64]0
 $reuse=@{qwen=$null;h3=$null}
 if($ReuseQwenRoot){$reuse.qwen=Join-Path $ReuseQwenRoot 'verified-models'}
 if($ReuseH3Root){$reuse.h3=Join-Path $ReuseH3Root 'models'}
 foreach($asset in $assets){
  $file=Join-Path (Join-Path $target $layout[$asset.group]) $asset.name
  if(Test-Path -LiteralPath $file){continue}
  $partial="$file.part"
  $partialSize=0
  if(Test-Path -LiteralPath $partial -PathType Leaf){$partialSize=(Get-Item -LiteralPath $partial).Length}
  $missing += [Math]::Max(0,[int64]$asset.bytes-$partialSize)
 }
 $resolved=Get-Item -LiteralPath $target
 if ($resolved.PSDrive.Free -lt ($missing + 8GB)) {throw 'No hay espacio suficiente para completar la descarga y la extracción.'}
 foreach($asset in $assets) {
  $folder=Join-Path $target $layout[$asset.group]
  New-Item -ItemType Directory -Path $folder -Force | Out-Null
  $file=Join-Path $folder $asset.name
  if(Test-Path -LiteralPath $file){
    if(-not(Verified $file $asset)){throw "Archivo local no coincide: $($asset.name)"}
    continue
  }
  $sourceFolder=$reuse[$asset.group]
  if($sourceFolder){
    $source=Join-Path $sourceFolder $asset.name
    if(Verified $source $asset){
      try { New-Item -ItemType HardLink -Path $file -Target $source -ErrorAction Stop | Out-Null }
      catch {
        $seed="$file.seed"
        if(Test-Path -LiteralPath $seed){throw "Ya existe un respaldo de reutilización: $($asset.name)"}
        Copy-Item -LiteralPath $source -Destination $seed
        if(-not(Verified $seed $asset)){throw "No se pudo verificar el archivo reutilizado: $($asset.name)"}
        Move-Item -LiteralPath $seed -Destination $file
      }
      continue
    }
  }
  $partial="$file.part"
  if(-not(Verified $partial $asset)) {
    if((Test-Path -LiteralPath $partial) -and (Get-Item -LiteralPath $partial).Length -ge $asset.bytes) {
      throw "Descarga parcial no válida; no se sobrescribió: $($asset.name)"
    }
    & curl.exe --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 20 --retry 3 --continue-at - --output $partial $asset.url
    if($LASTEXITCODE){throw "Descarga incompleta; se conserva para reanudar: $($asset.name)"}
    if(-not(Verified $partial $asset)){throw "No coincide SHA256: $($asset.name)"}
  }
  Move-Item -LiteralPath $partial -Destination $file
 }
 $qwen=Join-Path $target 'qwen'
 $h3=Join-Path $target 'h3'
 $cuda=Join-Path $qwen 'cuda12'
 $av=Join-Path $target 'ComfyUI_windows_portable'
 $engine=Join-Path $cuda 'sd-cli.exe'
 if(-not(Test-Path -LiteralPath $engine -PathType Leaf)){
   $temp=Join-Path $target ('cuda.stage-'+[guid]::NewGuid().ToString('N'))
   New-Item -ItemType Directory -Path $temp | Out-Null
   foreach($name in @('sd-master-9496c7b-bin-win-cuda12-x64.zip','cudart-sd-bin-win-cu12-x64.zip')) {
     Expand-Archive -LiteralPath (Join-Path $target "archives\$name") -DestinationPath $temp -Force
   }
   $candidate=Join-Path $temp 'sd-cli.exe'
   if(-not(Test-Path -LiteralPath $candidate -PathType Leaf) -or (Get-FileHash -LiteralPath $candidate).Hash -ne $manifest.engineSha) {throw 'El ejecutable CUDA no coincide con el perfil validado.'}
   Move-Item -LiteralPath $temp -Destination $cuda
 }
 if((Get-FileHash -LiteralPath $engine).Hash -ne $manifest.engineSha){throw 'El ejecutable CUDA no coincide con el perfil validado.'}
 if(-not(Test-Path -LiteralPath (Join-Path $av 'python_embeded\python.exe') -PathType Leaf)) {
   $temp=Join-Path $target ('media.stage-'+[guid]::NewGuid().ToString('N'))
   New-Item -ItemType Directory -Path $temp | Out-Null
   & tar.exe -xf (Join-Path $target 'archives\ComfyUI_windows_portable_nvidia_cu126.7z') -C $temp
   $unpacked=Join-Path $temp 'ComfyUI_windows_portable'
   if($LASTEXITCODE -or -not(Test-Path -LiteralPath (Join-Path $unpacked 'python_embeded\python.exe') -PathType Leaf)){throw 'No se pudo preparar el conversor de video.'}
   Move-Item -LiteralPath $unpacked -Destination $av
 }
 $python=Join-Path $av 'python_embeded\python.exe'
 & $python -I -c 'import av; assert ''libx264'' in av.codecs_available and ''aac'' in av.codecs_available'
 if($LASTEXITCODE){throw 'El conversor no incluye H.264 y AAC.'}
 # A ready receipt is published only after every file and runtime passes.
 $ready=Join-Path $target 'ready.json'
 $tmp=Join-Path $target ('ready-'+[guid]::NewGuid().ToString('N')+'.tmp')
 $receipt=@{ schema=1; profile=$profile; h3Root=$h3; qwenRoot=$qwen; converter=$python }
 $receipt | ConvertTo-Json -Compress | Set-Content -LiteralPath $tmp -Encoding UTF8
 if(Test-Path -LiteralPath $ready) {
   $previous=Join-Path $target ('ready.previous-'+[guid]::NewGuid().ToString('N')+'.json')
   [IO.File]::Replace($tmp,$ready,$previous)
 } else { Move-Item -LiteralPath $tmp -Destination $ready }
 $receipt | ConvertTo-Json -Compress
} finally { $lock.Dispose() }
