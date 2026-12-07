# Execute only in the ephemeral GitHub-hosted Windows PR runner, never on a
# developer machine: the real installer writes HKCU and can close Phoenix.exe.
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_EVENT_NAME -ne 'pull_request' -or $env:PHOENIX_AUTO_UPDATE -ne '0' -or
    $env:EXPECTED_CANDIDATE_SHA -notmatch '^[0-9a-f]{40}$') {
  throw 'Native installer smoke requires an isolated GitHub-hosted Windows PR job and an exact candidate SHA.'
}

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$actualSha = & git -C $repo rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $actualSha -cne $env:EXPECTED_CANDIDATE_SHA) {
  throw 'Windows installer smoke did not receive the exact PR candidate.'
}
$setup = (Resolve-Path (Join-Path $repo 'dist/installer/Phoenix-Windows-Setup.exe')).Path
$payload = (Resolve-Path (Join-Path $repo 'dist/phoenix-desktop')).Path
$sandbox = Join-Path (Resolve-Path $env:RUNNER_TEMP).Path ('Phoenix installer smoke ' + [Guid]::NewGuid())
$program = Join-Path $sandbox 'Program'
$env:DSH_HOME = Join-Path $sandbox 'Synthetic profile'
New-Item -ItemType Directory -Path $sandbox | Out-Null

function Install-Candidate([string]$phase) {
  $log = Join-Path $sandbox "$phase.log"
  $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/DIR=`"$program`"", "/LOG=`"$log`"")
  $process = Start-Process -FilePath $setup -ArgumentList $arguments -PassThru -Wait
  if ($process.ExitCode -ne 0) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 60 | Write-Host }
    throw "$phase installer exited with code $($process.ExitCode)."
  }
  $registry = Get-ItemProperty 'HKCU:\Software\Phoenix AI\Phoenix'
  if ($registry.InstallLocation -ine $program -or $registry.ExecutablePath -ine (Join-Path $program 'Phoenix.exe')) {
    throw "$phase did not register the isolated candidate executable."
  }
  foreach ($relativePath in @('Phoenix.exe', 'runtime-seed.zip', 'runtime-tools/node/node.exe', 'runtime-tools/git/cmd/git.exe')) {
    $expected = (Get-FileHash -LiteralPath (Join-Path $payload $relativePath)).Hash
    $installed = (Get-FileHash -LiteralPath (Join-Path $program $relativePath)).Hash
    if ($installed -cne $expected) { throw "$phase installed the wrong payload for $relativePath." }
  }
}

Install-Candidate 'Fresh'
New-Item -ItemType Directory -Path $env:DSH_HOME | Out-Null
$fixture = Join-Path $env:DSH_HOME 'ci-profile-preservation.txt'
Set-Content -LiteralPath $fixture -Value "Synthetic profile for $actualSha" -Encoding UTF8
$before = (Get-FileHash -LiteralPath $fixture).Hash
Install-Candidate 'Reinstall'
if ((Get-FileHash -LiteralPath $fixture).Hash -cne $before) { throw 'Reinstall changed the synthetic profile fixture.' }
Write-Host "Native fresh installation and same-version reinstall passed for $actualSha."
