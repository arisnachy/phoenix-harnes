#Requires -Version 5.1
[CmdletBinding()]
param(
  [string]$RuntimeRoot = (Join-Path $env:LOCALAPPDATA 'Phoenix\runtime')
)

$ErrorActionPreference = 'Stop'
$expectedRepository = 'arisnachy/phoenix-harnes'
$managedMarker = Join-Path $RuntimeRoot '.phoenix-managed-install'

function Invoke-Checked([string]$File, [string[]]$Arguments, [string]$Label) {
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "$Label failed with exit code $LASTEXITCODE"
  }
}

function Get-GitValue([string[]]$Arguments, [string]$Label) {
  $result = (& git -C $RuntimeRoot @Arguments | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE" }
  return $result
}

function Assert-CleanRuntime([string]$ExpectedHead) {
  $branch = Get-GitValue @('symbolic-ref', '--quiet', '--short', 'HEAD') 'resolve runtime branch'
  if ($branch -ne 'stable') { throw "Refusing repair: expected the managed stable branch, found $branch." }
  $head = Get-GitValue @('rev-parse', 'HEAD') 'resolve runtime HEAD'
  if ($head -ne $ExpectedHead) { throw 'Refusing repair: runtime HEAD changed during repair; concurrent work was preserved.' }
  $dirty = Get-GitValue @('status', '--porcelain=v1', '--untracked-files=all') 'inspect runtime edits'
  if ($dirty) { throw 'Refusing repair: runtime has local changes; concurrent work was preserved.' }
}
if (-not (Test-Path -LiteralPath $RuntimeRoot)) {
  throw "Phoenix managed runtime does not exist: $RuntimeRoot"
}
if (-not (Test-Path -LiteralPath (Join-Path $RuntimeRoot '.git'))) {
  throw "Refusing repair: runtime has no Git metadata: $RuntimeRoot"
}
if (-not (Test-Path -LiteralPath $managedMarker)) {
  throw "Refusing repair: $RuntimeRoot is not marked as a Phoenix managed installation."
}

$origin = (& git -C $RuntimeRoot remote get-url origin).Trim()
if ($LASTEXITCODE -ne 0 -or $origin.Length -eq 0) {
  throw 'Could not resolve the managed runtime origin.'
}
$normalizedOrigin = $origin.Replace('\', '/').ToLowerInvariant().TrimEnd('/')
$normalizedOrigin = $normalizedOrigin -replace '\.git$', ''
if ($normalizedOrigin -notmatch "github\.com[:/]$([Regex]::Escape($expectedRepository))$") {
  throw "Refusing repair: origin is not the official Phoenix repository ($origin)."
}

$top = Get-GitValue @('rev-parse', '--show-toplevel') 'resolve checkout root'
if ([IO.Path]::GetFullPath($top) -ne [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $RuntimeRoot).Path)) {
  throw 'Refusing repair: supplied runtime is not the exact Git checkout root.'
}
if (-not (Test-Path -LiteralPath (Join-Path $RuntimeRoot '.git') -PathType Container)) {
  throw 'Refusing repair: a linked worktree is not the owning managed runtime.'
}
$current = Get-GitValue @('rev-parse', 'HEAD') 'resolve runtime HEAD'
Assert-CleanRuntime $current

$gitDir = Join-Path $RuntimeRoot '.git'
$heartbeat = Join-Path $gitDir 'phoenix-update-supervisor-heartbeat.json'
function Assert-RepairIdle {
  if ((Test-Path -LiteralPath $heartbeat) -and
      (([DateTime]::UtcNow - (Get-Item -LiteralPath $heartbeat).LastWriteTimeUtc).TotalSeconds -lt 60)) {
    throw 'Refusing repair: the Desktop supervisor is active. Close it before performing manual source repair.'
  }
  foreach ($name in @('phoenix-update-prepared.json', 'phoenix-update-restart-request.json', 'phoenix-host-restart-request.json')) {
    if (Test-Path -LiteralPath (Join-Path $gitDir $name)) {
      throw "Refusing repair: coordinated update or restart pending ($name)."
    }
  }
}
Assert-RepairIdle

Write-Host '[PHOENIX REPAIR] fetching promoted stable...'
Invoke-Checked 'git' @('-C', $RuntimeRoot, 'fetch', '--prune', 'origin', 'stable') 'git fetch stable'
$target = Get-GitValue @('rev-parse', 'origin/stable^{commit}') 'resolve stable commit'
if ($target -notmatch '^[0-9a-f]{40}$') { throw 'Could not resolve origin/stable to a commit.' }
Assert-CleanRuntime $current
Assert-RepairIdle
Write-Host "[PHOENIX REPAIR] runtime $($current.Substring(0, 12)) -> stable $($target.Substring(0, 12))"
$backup = "refs/phoenix/recovery/pre-repair-$([Guid]::NewGuid().ToString('N'))"
Invoke-Checked 'git' @('-C', $RuntimeRoot, 'update-ref', $backup, $current) 'record exact pre-repair source'
Write-Host "[PHOENIX REPAIR] recovery source retained at $backup"
Assert-CleanRuntime $current
Assert-RepairIdle
if ($target -ne $current) {
  Invoke-Checked 'git' @('-C', $RuntimeRoot, 'reset', '--keep', $target) 'align managed runtime to stable'
}
Assert-CleanRuntime $target
Push-Location $RuntimeRoot
try {
  Write-Host '[PHOENIX REPAIR] installing locked dependencies...'
  Invoke-Checked 'corepack' @('pnpm', 'install', '--frozen-lockfile') 'pnpm install'
  Write-Host '[PHOENIX REPAIR] rebuilding runtime...'
  Invoke-Checked 'corepack' @('pnpm', 'run', 'build') 'Phoenix build'
  $bin = Join-Path $RuntimeRoot 'apps\cli\lib\bin.js'
  if (-not (Test-Path -LiteralPath $bin)) {
    throw 'Build completed without apps\cli\lib\bin.js.'
  }
  Invoke-Checked 'node' @($bin, '--version') 'Phoenix launcher smoke test'
} finally {
  Pop-Location
}

Assert-CleanRuntime $target
Assert-RepairIdle
Set-Content -LiteralPath $managedMarker -Encoding UTF8 -Value @(
  'schema=1'
  'state=ready'
  'channel=stable'
  "installedAt=$([DateTimeOffset]::UtcNow.ToString('o'))"
  "repairedAt=$([DateTimeOffset]::UtcNow.ToString('o'))"
  "commit=$target"
)

Write-Host "[PHOENIX REPAIR] complete. Runtime pinned to stable $target"
Write-Host '[PHOENIX REPAIR] DSH_HOME, credentials, sessions, settings, and projects were not modified.'
