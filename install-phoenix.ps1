#Requires -Version 5.1
[CmdletBinding()]
param(
  [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'Programs\PHOENIX'),
  [switch]$NoLaunch,
  [switch]$NoStartup,
  [switch]$NoTaskbar,
  [switch]$PrerequisitesOnly,
  [switch]$PrintPrerequisitePath
)

$ErrorActionPreference = 'Stop'
$repository = 'https://github.com/arisnachy/phoenix-harnes.git'
$minimumNode = [Version]'22.19.0'
$stableChannelBranch = 'phoenix/update-channel'
$stableSourceBranch = 'stable'
$stableManifestPath = '.phoenix/channel/stable.json'

function Refresh-ProcessPath([switch]$PreferPersisted) {
  # Read persisted PATH even when the parent terminal predates a winget install.
  # Keep custom process entries as well, and recover standard install locations
  # if the installer has not yet published them to the registry.
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $locations = @()
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, (Join-Path $env:LOCALAPPDATA 'Programs'))) {
    if ([string]::IsNullOrWhiteSpace($base)) { continue }
    foreach ($candidate in @((Join-Path $base 'Git\cmd'), (Join-Path $base 'nodejs'))) {
      if ((Test-Path -LiteralPath (Join-Path $candidate 'git.exe') -PathType Leaf) -or
          (Test-Path -LiteralPath (Join-Path $candidate 'node.exe') -PathType Leaf)) {
        $locations += $candidate
      }
    }
  }
  $persisted = @($machine -split ';') + @($user -split ';') + $locations
  # Preserve deliberately selected runtimes (CI, bundled desktop, user tools).
  # After an installation/upgrade, prefer the new registered tool locations.
  $entries = if ($PreferPersisted) { $persisted + @($env:Path -split ';') }
    else { @($env:Path -split ';') + $persisted }
  $env:Path = (($entries | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique) -join ';')
}

function Invoke-DependencyWinget([string]$Operation, [string]$WingetId, [switch]$Force) {
  if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
    throw 'Install or update Windows App Installer (winget) from Microsoft Store, then retry PHOENIX.'
  }
  $arguments = @($Operation, '--id', $WingetId, '--exact', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements')
  if ($Force) { $arguments += '--force' }
  Write-Host "PHOENIX: $Operation $WingetId..."
  & winget.exe @arguments
  if ($LASTEXITCODE -ne 0) { throw "winget $Operation $WingetId failed (exit $LASTEXITCODE). Review the first error and retry." }
  Refresh-ProcessPath -PreferPersisted
}

function Require-Command([string]$Name, [string]$WingetId) {
  if (Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue) { return }
  Invoke-DependencyWinget install $WingetId
  if (-not (Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue)) {
    throw "$Name was installed but could not be located. Reopen PowerShell and retry."
  }
}

function Test-CompatibleNode {
  try {
    $version = [Version]((& node.exe --version).TrimStart('v'))
    return ($LASTEXITCODE -eq 0 -and (($version.Major -eq 22 -and $version -ge $minimumNode) -or $version.Major -ge 24))
  } catch { return $false }
}

function Initialize-PhoenixPrerequisites {
  Refresh-ProcessPath
  Require-Command git.exe 'Git.Git'
  Require-Command node.exe 'OpenJS.NodeJS.LTS'
  if (-not (Test-CompatibleNode)) {
    Invoke-DependencyWinget upgrade 'OpenJS.NodeJS.LTS'
    if (-not (Test-CompatibleNode)) {
      throw 'PHOENIX needs Node.js 22.19+ in the 22 series, or 24+. Check for conflicting Node installations in PATH.'
    }
  }
  if (-not (Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue)) {
    Invoke-DependencyWinget install 'OpenJS.NodeJS.LTS' -Force
  }
  if (-not (Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue)) {
    throw 'Node.js is present but npm.cmd is missing. Repair the official Node.js LTS installation and retry.'
  }
  & git.exe --version
  if ($LASTEXITCODE -ne 0) { throw 'Git failed its version check.' }
  & node.exe --version
  if ($LASTEXITCODE -ne 0) { throw 'Node.js failed its version check.' }
  & npm.cmd --version
  if ($LASTEXITCODE -ne 0) { throw 'npm failed its version check.' }
  # Verify the pinned package manager before cloning or building anything.
  # New Node LTS versions can omit Corepack; npm fetches only the pinned shim.
  Invoke-PhoenixPnpm @('--version') -PnpmSpecifier 'pnpm@11.7.0'
}

function Invoke-PhoenixPnpm([string[]]$Arguments, [string]$PnpmSpecifier = 'pnpm') {
  if (Get-Command corepack.cmd -ErrorAction SilentlyContinue) {
    & corepack.cmd $PnpmSpecifier @Arguments
  } else {
    Write-Host 'Corepack is not bundled with this Node release; using pinned Corepack 0.34.6.'
    & npm.cmd exec --yes --package=corepack@0.34.6 -- corepack $PnpmSpecifier @Arguments
  }
  if ($LASTEXITCODE -ne 0) {
    throw "PHOENIX package command failed: pnpm $($Arguments -join ' ')"
  }
}

function Add-PhoenixGitSafeDirectory([string]$Directory) {
  $count = 0
  if ($env:GIT_CONFIG_COUNT -match '^\d+$') { $count = [int]$env:GIT_CONFIG_COUNT }
  $normalized = ([IO.Path]::GetFullPath($Directory)).Replace('\', '/')
  [Environment]::SetEnvironmentVariable("GIT_CONFIG_KEY_$count", 'safe.directory', 'Process')
  [Environment]::SetEnvironmentVariable("GIT_CONFIG_VALUE_$count", $normalized, 'Process')
  [Environment]::SetEnvironmentVariable('GIT_CONFIG_COUNT', [string]($count + 1), 'Process')
}

function Get-PhoenixStableManifest {
  & git fetch --quiet origin "refs/heads/$stableChannelBranch`:refs/remotes/origin/$stableChannelBranch"
  if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the PHOENIX stable channel.' }
  & git fetch --quiet origin "refs/heads/$stableSourceBranch`:refs/remotes/origin/$stableSourceBranch"
  if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the PHOENIX promoted stable branch.' }

  $manifestSpec = "origin/$stableChannelBranch`:$stableManifestPath"
  $raw = ((& git show $manifestSpec) | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($raw)) {
    throw 'Could not read the PHOENIX stable manifest.'
  }
  $manifest = $raw | ConvertFrom-Json
  if ($manifest.schema -ne 1 -or $manifest.product -ne 'PHOENIX' -or $manifest.channel -ne 'stable') {
    throw 'PHOENIX stable manifest identity mismatch.'
  }
  if ($manifest.sourceBranch -notin @('main', 'stable')) {
    throw 'PHOENIX stable manifest must nominate main or stable.'
  }
  $target = ((& git rev-parse "origin/$stableSourceBranch^{commit}") | Out-String).Trim()
  if ($target -notmatch '^[0-9a-fA-F]{40}$') {
    throw 'PHOENIX promoted stable branch contains an invalid commit.'
  }

  & git cat-file -e "$target^{commit}" 2>$null
  if ($LASTEXITCODE -ne 0) { throw "PHOENIX stable target $target is unavailable." }
  return $manifest
}

if ($PrintPrerequisitePath) {
  Refresh-ProcessPath
  Write-Output $env:Path
  return
}
Initialize-PhoenixPrerequisites
if ($PrerequisitesOnly) { return }

$resolvedInstallDirectory = [IO.Path]::GetFullPath($InstallDirectory)
$existingInstall = Test-Path $resolvedInstallDirectory
if ($existingInstall) {
  if (-not (Test-Path (Join-Path $resolvedInstallDirectory '.git'))) {
    throw "Install directory exists but is not a PHOENIX Git checkout: $resolvedInstallDirectory"
  }
  if (-not (Test-Path (Join-Path $resolvedInstallDirectory '.phoenix-managed-install'))) {
    throw "Install directory is a Git checkout but is not marked as a managed PHOENIX installation: $resolvedInstallDirectory"
  }
} else {
  $parent = Split-Path -Parent $resolvedInstallDirectory
  New-Item -ItemType Directory -Force -Path $parent | Out-Null
  # stable is the release checkout. Before dependencies are
  # installed or PHOENIX is launched, the checkout is reset to the commit
  # nominated by the independently fetched stable channel below.
  & git clone --branch $stableSourceBranch --single-branch $repository $resolvedInstallDirectory
  if ($LASTEXITCODE -ne 0) { throw 'Could not clone PHOENIX.' }
}

Push-Location $resolvedInstallDirectory
try {
  # Trust only the exact checkout for this installer process; do not alter the
  # user's global Git safe.directory configuration.
  Add-PhoenixGitSafeDirectory $resolvedInstallDirectory
  if ((& git status --porcelain).Count -ne 0) {
    throw 'The managed PHOENIX checkout has local changes; stable alignment stopped to preserve them.'
  }

  $previous = (& git rev-parse HEAD).Trim()
  $manifest = Get-PhoenixStableManifest
  $target = ((& git rev-parse "origin/$stableSourceBranch^{commit}") | Out-String).Trim()

  if ($previous -ne $target) {
    & git update-ref refs/phoenix/recovery/pre-install $previous
    if ($LASTEXITCODE -ne 0) { throw 'Could not record the pre-install PHOENIX recovery ref.' }
    Write-Host "Aligning PHOENIX to promoted stable $($target.Substring(0, 12))..."
    & git reset --hard $target
    if ($LASTEXITCODE -ne 0) { throw 'Could not align PHOENIX to the promoted stable commit.' }
  }

  Set-Content -LiteralPath (Join-Path $resolvedInstallDirectory '.phoenix-managed-install') -Value "managed`n" -Encoding Ascii

  try {
    Invoke-PhoenixPnpm @('install', '--frozen-lockfile')
    Invoke-PhoenixPnpm @('run', 'build')
    # Prepare the isolated OpenClaw companion only on a compatible Node runtime.
    # No Gateway daemon, account authorization or plugin execution is implicit.
    $openClawBootstrap = Join-Path $resolvedInstallDirectory 'scripts/phoenix-openclaw-bootstrap.mjs'
    if (Test-Path -LiteralPath $openClawBootstrap) {
      try { & node $openClawBootstrap --ensure } catch { Write-Warning 'OpenClaw CLI setup deferred.' }
    }
    # Reuse the same ClawHub CLI bootstrap as the managed updater.
    $clawHubBootstrap = Join-Path $resolvedInstallDirectory 'scripts/phoenix-clawhub-bootstrap.mjs'
    if (Test-Path -LiteralPath $clawHubBootstrap) {
      try { & node $clawHubBootstrap --ensure --update } catch { Write-Warning 'ClawHub CLI setup deferred.' }
    }
    & node (Join-Path $resolvedInstallDirectory 'apps\cli\lib\bin.js') --version
    if ($LASTEXITCODE -ne 0) { throw 'PHOENIX launcher smoke test failed.' }
    & git update-ref refs/phoenix/recovery/last-good $target
    if ($LASTEXITCODE -ne 0) { throw 'Could not record the PHOENIX last-good stable ref.' }

    $gitDir = (& git rev-parse --git-dir).Trim()
    if (-not [IO.Path]::IsPathRooted($gitDir)) { $gitDir = Join-Path $resolvedInstallDirectory $gitDir }
    $state = [ordered]@{
      status = 'installed-stable'
      current = $target
      channelPublishedAt = [string]$manifest.publishedAt
      at = [DateTime]::UtcNow.ToString('o')
    }
    $state | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $gitDir 'phoenix-update-state.json') -Encoding UTF8
  } catch {
    if ($previous -ne $target) {
      Write-Warning "Stable installation failed; restoring pre-install checkout $($previous.Substring(0, 12))."
      & git reset --hard $previous | Out-Null
    }
    throw
  }
} finally {
  Pop-Location
}

$shortcutRepair = Join-Path $resolvedInstallDirectory 'scripts\phoenix-windows-shortcut.mjs'
if (Test-Path -LiteralPath $shortcutRepair) {
  & node $shortcutRepair --install
  if ($LASTEXITCODE -ne 0) {
    Write-Warning 'PHOENIX installed, but Windows shortcut repair returned a non-zero exit code.'
  }
}

Write-Host "PHOENIX stable is installed at $resolvedInstallDirectory"
Write-Host 'Desktop/Start/taskbar integration uses the canonical Phoenix shortcut and visible PowerShell launcher.'
if (-not $NoLaunch) { & (Join-Path $resolvedInstallDirectory 'phoenix-windows.cmd') }
