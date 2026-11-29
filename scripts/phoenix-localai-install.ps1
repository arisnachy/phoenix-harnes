# Install the verified Windows x64 LocalAI executable without starting it.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if (-not [Environment]::Is64BitOperatingSystem -or $env:OS -ne 'Windows_NT' -or
    [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() -ne 'X64') {
    throw 'This pinned artifact requires Windows x64.'
}
$version = 'v5.1.0'
$sha = 'cc7ae939cac448beb5480cfddc25471a8b685c64ce72d79baad49a48b4e98c63'
$size = 216201216
$root = Join-Path $env:LOCALAPPDATA 'PHOENIX\local-engines\localai'
$dir = Join-Path $root $version
$target = Join-Path $dir 'local-ai.exe'
function Test-Artifact([string]$Path) {
    return ((Test-Path -LiteralPath $Path -PathType Leaf) -and
        ((Get-Item -LiteralPath $Path).Length -eq $size) -and
        ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $sha))
}
if (Test-Artifact $target) { Write-Output $target; exit 0 }
if (Test-Path -LiteralPath $target) { throw 'Existing executable failed verification; no overwrite.' }
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$temp = Join-Path $dir ([Guid]::NewGuid().ToString() + '.download')
try {
    Invoke-WebRequest -UseBasicParsing -Uri ('https://github.com/mudler/LocalAI/releases/download/' + $version + '/local-ai-v5.1.0-windows-amd64.exe') -OutFile $temp
    if (-not (Test-Artifact $temp)) { throw 'LocalAI size or SHA-256 mismatch.' }
    Move-Item -LiteralPath $temp -Destination $target
    Write-Output $target
} finally {
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force }
}
