# PHOENIX optional Strata 0.2.23 integration (Windows PowerShell 5.1+).
# Status is read-only; Install and Launch require explicit action.
[CmdletBinding()]
param(
    [ValidateSet('Status','Install','Plan','Launch','SelfTest')][string]$Action = 'Status',
    [ValidateSet('Auto','SQ-10','SQ-15','SQ-20','IQ3_S','UD-Q4_K_XL')][string]$Model = 'Auto',
    [ValidateSet('quality','speed')][string]$Preference = 'quality',
    [ValidateSet('quick','thorough','skip')][string]$Tune = 'quick',
    [switch]$AllowDiskTier,
    [ValidateRange(1024,262144)][int]$Context = 8192,
    [ValidateRange(1024,65535)][int]$Port = 18080
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$release = 'https://github.com/Niko1221/Strata/releases/download/v0.2.23'
$installerHash = '231b6323ecd99b42ac645056a9c5d162b2e1610ad6d4a8956b24de996c86dde9'

function Select-Model([double]$totalMiB, [double]$freeMiB, [double]$ramMiB) {
    # Conservative starting candidates, not a guarantee of model fit.
    # Strata's own placement plan and measured drafting policy are authoritative.
    if ($ramMiB -lt 4096) { return $null }
    if ($totalMiB -ge 24000 -and $freeMiB -ge 22000) { return 'SQ-20' }
    if ($totalMiB -ge 16000 -and $freeMiB -ge 15000) { return 'SQ-15' }
    if ($totalMiB -ge 12000 -and $freeMiB -ge 10800) { return 'SQ-10' }
    return $null
}

if ($Action -eq 'SelfTest') {
    if ((Select-Model 24576 23000 8192) -ne 'SQ-20') { throw '24 GiB profile' }
    if ((Select-Model 16384 15500 8192) -ne 'SQ-15') { throw '16 GiB profile' }
    if ((Select-Model 12288 11500 8192) -ne 'SQ-10') { throw '12 GiB profile' }
    if ($null -ne (Select-Model 2048 1900 16000)) { throw 'Small GPU should not auto-select' }
    if ($null -ne (Select-Model 24576 5000 16000)) { throw 'Busy GPU should not auto-select' }
    if ($null -ne (Select-Model 24576 23000 1024)) { throw 'RAM pressure should not auto-select' }
    Write-Output 'Strata policy self-test passed'
    return
}
if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'This helper supports Windows only.' }
$arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($arch -ne 'AMD64' -or -not $env:LOCALAPPDATA) { throw 'Windows x64 and LOCALAPPDATA are required.' }
# Use a dedicated data directory. Never update/remove a user-owned Strata installation.
$root = Join-Path $env:LOCALAPPDATA 'PHOENIX\strata-v0.2.23'
$cli = Join-Path $root 'terminal\current\bin\strata.cmd'
$ramMiB = $null; $totalRamMiB = $null; $diskFreeGiB = $null
try {
    $os = Get-CimInstance Win32_OperatingSystem
    $ramMiB = [math]::Floor($os.FreePhysicalMemory / 1024)
    $totalRamMiB = [math]::Floor($os.TotalVisibleMemorySize / 1024)
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))
    $diskFreeGiB = [math]::Round($drive.AvailableFreeSpace / 1GB,2)
} catch {}
$gpus = @()
$paths = @((Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'))
if ($env:ProgramFiles) { $paths += (Join-Path $env:ProgramFiles 'NVIDIA Corporation\NVSMI\nvidia-smi.exe') }
$smi = $paths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if ($smi) {
    try {
        $lines = & $smi '--query-gpu=index,name,memory.total,memory.free' '--format=csv,noheader,nounits' 2>$null
        if ($LASTEXITCODE -eq 0) {
            foreach ($line in $lines) {
                $fields = $line -split ',\s*',4
                if ($fields.Count -eq 4 -and $fields[0] -match '^\d+$' -and $fields[2] -match '^\d+$' -and $fields[3] -match '^\d+$') {
                    $gpus += [pscustomobject]@{ index=[int]$fields[0]; name=$fields[1]; totalMiB=[int]$fields[2]; freeMiB=[int]$fields[3] }
                }
            }
        }
    } catch {}
}
$gpu = $gpus | Sort-Object freeMiB -Descending | Select-Object -First 1
$recommended = if ($gpu -and $null -ne $ramMiB) { Select-Model $gpu.totalMiB $gpu.freeMiB $ramMiB } else { $null }
$chosen = if ($Model -eq 'Auto') { $recommended } elseif ($Model -eq 'IQ3_S') { 'GSQ-RCO-IQ3_S' } else { $Model }
$nativePlan = $null
$terminalRoot = Join-Path $root 'terminal\current'
$python = Join-Path $terminalRoot 'python\python.exe'
if ($Action -ne 'Install' -and $gpu -and $null -ne $ramMiB -and $null -ne $totalRamMiB -and (Test-Path -LiteralPath $python -PathType Leaf)) {
    $planModel = if ($Model -eq 'IQ3_S') { 'GSQ-RCO-IQ3_S' } else { $Model }
    $planArgs = @('-I',(Join-Path $PSScriptRoot 'phoenix-strata-placement.py'),'--terminal-root',$terminalRoot,
        '--vram-mib',"$($gpu.freeMiB)",'--ram-mib',"$totalRamMiB",'--free-ram-mib',"$ramMiB",
        '--context',"$Context",'--model',$planModel,'--preference',$Preference)
    if ($AllowDiskTier) { $planArgs += '--allow-disk' }
    $json = & $python @planArgs
    if ($LASTEXITCODE -ne 0) { throw 'Native Strata placement planner failed; no launch.' }
    $nativePlan = ($json | Out-String) | ConvertFrom-Json
    $chosen = if ($nativePlan.eligible) { $nativePlan.selected.model } else { $null }
}
if ($Action -eq 'Status') {
    [pscustomobject]@{
        version='0.2.23'; installed=(Test-Path -LiteralPath $cli -PathType Leaf)
        freeRamMiB=$ramMiB; nvidiaGpus=$gpus; suggestedModel=$chosen; totalRamMiB=$totalRamMiB; diskFreeGiB=$diskFreeGiB; placementEstimate=$nativePlan; preference=$Preference; tune=$Tune
        drafting='auto (engine measured)'; context=$Context
        baseURL="http://127.0.0.1:$Port/v1"
        note='No automatic candidate does not imply unsupported hardware. AMD/Intel/hybrid need an explicit model and upstream plan.'
    } | ConvertTo-Json -Depth 5
    return
}
$envNames = @('STRATA_DATA_DIR','STRATA_FEED','STRATA_NO_PATH','STRATA_INSTALL_TEST_TRUST','STRATA_UPDATE_TRUSTED_KEYS','STRATA_PYTHON')
$prior = @{}
foreach ($name in $envNames) { $prior[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
try {
    $env:STRATA_DATA_DIR = $root
    $env:STRATA_FEED = $release
    $env:STRATA_NO_PATH = '1'
    Remove-Item Env:STRATA_INSTALL_TEST_TRUST -ErrorAction SilentlyContinue
    Remove-Item Env:STRATA_UPDATE_TRUSTED_KEYS -ErrorAction SilentlyContinue
    Remove-Item Env:STRATA_PYTHON -ErrorAction SilentlyContinue
    if ($Action -eq 'Install') {
        if (Test-Path -LiteralPath $cli -PathType Leaf) { Write-Output "Strata terminal already installed: $cli"; return }
        $temp = Join-Path ([IO.Path]::GetTempPath()) ("phoenix-strata-" + [Guid]::NewGuid().ToString('N') + '.ps1')
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -UseBasicParsing -Uri "$release/install.ps1" -OutFile $temp -TimeoutSec 120
            if ((Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash.ToLowerInvariant() -ne $installerHash) { throw 'Strata installer checksum mismatch; no execution.' }
            # Upstream installer checks its archive hash and signed release feed.
            & $temp
            if (-not (Test-Path -LiteralPath $cli -PathType Leaf)) { throw 'Strata terminal not found after install.' }
            Write-Output "Installed verified Strata terminal: $cli"
        } finally { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
        return
    }
    if (-not (Test-Path -LiteralPath $cli -PathType Leaf)) { throw 'Run this helper with -Action Install first.' }
    if ($gpu -and $null -eq $nativePlan) { throw 'Measured NVIDIA placement requires the pinned planner.' }
    if (-not $chosen) { throw 'No safe placement at requested context. Inspect Status.' }
    if ($nativePlan -and $nativePlan.selected.expertSsdGB -gt 0.05 -and -not $AllowDiskTier) { throw 'Disk tier requires explicit AllowDiskTier.' }
    if ($nativePlan -and $nativePlan.selected.expertSsdGB -gt 0.05 -and ($null -eq $diskFreeGiB -or $diskFreeGiB -lt 5)) { throw 'Insufficient measured disk headroom.' }
    if ($nativePlan) { Write-Output ($nativePlan | ConvertTo-Json -Depth 6) }
    # Local-only, single request slot, no forced draft/turbo, no automatic restart.
    # A launch can download GB of model/engine data, so Plan never launches.
    $argsList = @('launch','--family','inkling-2-mini','--model',$chosen,'--context',"$Context",'--parallel','1','--drafting','auto','--tune',$Tune,'--access','local','--port',"$Port")
    if ($gpu -and $nativePlan) { $argsList += @('--gpu',"$($gpu.index)") }
    if ($Action -eq 'Plan') {
        & $cli @argsList --plan
        if ($LASTEXITCODE -ne 0) { throw "Strata plan failed ($LASTEXITCODE)." }
        return
    }
    & $cli @argsList --plan
    if ($LASTEXITCODE -ne 0) { throw "Strata plan failed ($LASTEXITCODE); not launching." }
    & $cli @argsList --yes --no-tui
    if ($LASTEXITCODE -ne 0) { throw "Strata launch failed ($LASTEXITCODE); existing server was not forcibly restarted." }
    Write-Output "Configure PHOENIX custom provider strata at http://127.0.0.1:$Port/v1 using the exact advertised model, actual context and any configured key."
} finally {
    foreach ($name in $envNames) { [Environment]::SetEnvironmentVariable($name,$prior[$name],'Process') }
}
