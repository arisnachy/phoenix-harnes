# Launch the experimental server under the current, dedicated Windows account.
# Intended for a supervised foreground run or a separately provisioned task.
# Does not register a service, modify firewall rules, or expose the personal Host.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$ConfigPath
)
$ErrorActionPreference = 'Stop'
$cfg = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$node = (Get-Command node.exe -ErrorAction Stop).Source
$version = & $node --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.(\d+)\.') { throw 'Node version unavailable' }
$major = [int]$Matches[1]
$minor = [int]$Matches[2]
if (($major -eq 22 -and $minor -lt 19) -or ($major -ne 22 -and $major -lt 24)) { throw 'Node 22.19+ or 24+ required' }
foreach ($key in @('data','origin','tlsKey','tlsCert')) {
  if ([string]::IsNullOrWhiteSpace([string]$cfg.$key)) { throw "Missing configuration field: $key" }
}
$origin = [Uri]$cfg.origin
if (!$origin.IsAbsoluteUri -or $origin.Scheme -ne 'https') { throw 'HTTPS origin required' }
$env:PHOENIX_SERVER_DATA = (Resolve-Path -LiteralPath $cfg.data).Path
$env:PHOENIX_SERVER_ORIGIN = [string]$cfg.origin
$env:PHOENIX_SERVER_TLS_KEY = (Resolve-Path -LiteralPath $cfg.tlsKey).Path
$env:PHOENIX_SERVER_TLS_CERT = (Resolve-Path -LiteralPath $cfg.tlsCert).Path
$env:PHOENIX_SERVER_BIND = '127.0.0.1'
if ($cfg.bind -and $cfg.bind -ne '127.0.0.1') { throw 'Network binding is disabled in this experimental Windows launcher' }
Remove-Item Env:PHOENIX_SERVER_LOCAL_MODEL,Env:PHOENIX_SERVER_LOCAL_COST,Env:PHOENIX_SERVER_GPU_UUID -ErrorAction SilentlyContinue
if ($cfg.localModel) {
  if (!$cfg.localCost) { throw 'Explicit localCost required for experimental local inference' }
  $env:PHOENIX_SERVER_LOCAL_MODEL = [string]$cfg.localModel
  $env:PHOENIX_SERVER_LOCAL_COST = ConvertTo-Json -InputObject $cfg.localCost -Compress
  if ($cfg.gpuUuid) { $env:PHOENIX_SERVER_GPU_UUID = [string]$cfg.gpuUuid }
}
& $node (Join-Path $root 'scripts/phoenix-server-gateway.mjs')
exit $LASTEXITCODE
