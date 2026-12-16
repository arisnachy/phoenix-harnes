# Install the verified Windows x64 Prism runtime without replacing any model files.
$ErrorActionPreference = 'Stop'
$release = 'prism-b12368-cefef7c'
$root = Join-Path $env:LOCALAPPDATA 'Phoenix'
$target = Join-Path $root $release
if (Test-Path -LiteralPath $target) { throw "Runtime directory already exists at $target" }
$stage = Join-Path $root ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $stage -Force | Out-Null
$files = @{
  'cudart-llama-bin-win-cuda-12.4-x64.zip' = '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6'
  'llama-prism-b12368-cefef7c-bin-win-cuda-12.4-x64.zip' = '98151e829f1e91bcfb289cf1bd7763a667ea611505dbc8af3fa931db4febc88c'
}
foreach ($name in $files.Keys) {
  $zip = Join-Path $stage $name
  Invoke-WebRequest -Uri "https://github.com/PrismML-Eng/llama.cpp/releases/download/$release/$name" -OutFile $zip
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $files[$name]) { throw "Invalid checksum for $name" }
  Expand-Archive -LiteralPath $zip -DestinationPath $stage -Force
  Remove-Item -LiteralPath $zip
}
& (Join-Path $stage 'llama-server.exe') --list-devices
if ($LASTEXITCODE) { throw 'Prism device probe failed' }
Move-Item -LiteralPath $stage -Destination $target
