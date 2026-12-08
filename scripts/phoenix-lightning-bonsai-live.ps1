# PHOENIX Lightning: isolated native Bonsai live trial (Windows PowerShell 5.1+).
# No installer, no weight changes, no modification to Ollama or PHOENIX settings.
[CmdletBinding()]
param(
    [ValidateSet(20480,32768,65536)][int]$Context = 20480,
    [ValidateSet(64,128,256)][int]$Microbatch = 64,
    [ValidateRange(1024,65535)][int]$Port = 61633
)
$ErrorActionPreference = 'Stop'
$runner = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\lib\ollama\llama-server.exe'
$root = if ($env:OLLAMA_MODELS) { $env:OLLAMA_MODELS } else { Join-Path $env:USERPROFILE '.ollama\models' }
$digest = '64a5183b44921bdb5ac4a6f5f92007821d6ebe5c66997d3c147fd214ab9433d4'
$model = Join-Path $root ('blobs\sha256-' + $digest)
if (!(Test-Path -LiteralPath $runner -PathType Leaf)) { throw 'Tested Ollama native runner not found.' }
if (!(Test-Path -LiteralPath $model -PathType Leaf)) { throw 'Exact tested Bonsai artifact not found; no model will be downloaded.' }
if ((Get-FileHash -LiteralPath $model -Algorithm SHA256).Hash.ToLowerInvariant() -ne $digest) { throw 'Model digest mismatch.' }
$helpText = (& $runner --help 2>&1 | Out-String)
$spacing = if ($helpText -match '--checkpoint-min-step\b') { '--checkpoint-min-step' } elseif ($helpText -match '--checkpoint-every-n-tokens\b') { '--checkpoint-every-n-tokens' } else { throw 'Checkpoint spacing not supported.' }
foreach ($flag in @('--batch-size','--ubatch-size','--ctx-checkpoints','--cache-ram','--alias','--api-key','--host','--port','--ctx-size','--parallel','--threads','--threads-batch','--n-gpu-layers','--jinja')) {
    if ($helpText -notmatch ([regex]::Escape($flag) + '\b')) { throw "Required native flag unavailable: $flag" }
}
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw 'Port already in use; select another port.' }
try { $resident = Invoke-RestMethod 'http://127.0.0.1:11434/api/ps' -TimeoutSec 3 } catch { $resident = $null }
if ($resident -and @($resident.models).Count -gt 0) { throw 'Unload resident Ollama models before this trial (ollama ps / ollama stop MODEL). No process was stopped.' }
$free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1KB
$minimum = 4GB + ($Context * 32768)
if ($free -lt $minimum) { throw "Not enough free RAM for isolated trial. Free GiB: $([math]::Round($free / 1GB,2)); required: $([math]::Round($minimum / 1GB,2))." }
$logs = Join-Path $env:LOCALAPPDATA ('PHOENIX-Lightning\trial-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -Path $logs -ItemType Directory -Force | Out-Null
$stdout = Join-Path $logs 'runner.stdout.log'
$stderr = Join-Path $logs 'runner.stderr.log'
$key = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$alias = 'bonsai-2-4b-lightning'
$url = "http://127.0.0.1:$Port"
$headers = @{Authorization="Bearer $key"}
$argv = @('--model',('"' + $model + '"'),'--host','127.0.0.1','--port',"$Port",
    '--alias',$alias,'--api-key',$key,'--ctx-size',"$Context",'--parallel','1',
    '--threads','8','--threads-batch','8','--n-gpu-layers','0',
    '--batch-size','1024','--ubatch-size',"$Microbatch",'--ctx-checkpoints','16',
    $spacing,'8192','--cache-ram','512','--jinja')
$process = $null
try {
    $process = Start-Process -FilePath $runner -ArgumentList $argv -WorkingDirectory (Split-Path $runner) -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr -WindowStyle Hidden
    $deadline = (Get-Date).AddSeconds(120)
    $ready = $false
    while ((Get-Date) -lt $deadline) {
        $process.Refresh()
        if ($process.HasExited) { throw "Runner exited; see $stderr" }
        try {
            $models = Invoke-RestMethod "$url/v1/models" -Headers $headers -TimeoutSec 3
            if (@($models.data | Where-Object { $_.id -eq $alias }).Count -eq 1) { $ready = $true; break }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    if (!$ready) { throw "Runner readiness not confirmed; see $stderr" }
    $evidence = Get-Content -LiteralPath $stderr -Raw
    foreach ($pattern in @("n_ctx\s*=\s*$Context\b","n_batch\s*=\s*1024\b","n_ubatch\s*=\s*$Microbatch\b","max\s*=\s*16,\s*min spacing\s*=\s*8192","size limit:\s*512\s*MiB")) {
        if ($evidence -notmatch $pattern) { throw "Effective runner profile not verified ($pattern); see $stderr" }
    }
    Write-Host ''
    Write-Host 'PHOENIX LIGHTNING: effective native profile verified.' -ForegroundColor Green
    Write-Host 'In PHOENIX: Settings > Models > Add a custom provider.'
    Write-Host 'Provider ID: bonsai-lightning'
    Write-Host 'Display name: Bonsai Lightning (Experimental)'
    Write-Host "Base URL: $url/v1"
    Write-Host 'Protocol: openai-completions'
    Write-Host "API key (this session only): $key"
    Write-Host "Model ID: $alias"
    Write-Host "Context window: $Context"
    Write-Host "Max tokens: $($Context - 1) (total context still applies)"
    Write-Host "Logs: $logs"
    Write-Host 'Keep this window open. Switch back to the original model before stopping.'
    Write-Host 'Press Q here to stop only this experimental runner.'
    while (!$process.HasExited) {
        if ([Console]::KeyAvailable -and [Console]::ReadKey($true).Key -eq [ConsoleKey]::Q) { break }
        Start-Sleep -Milliseconds 300
        $process.Refresh()
    }
    if ($process.HasExited -and $process.ExitCode -ne 0) { throw "Runner exited with code $($process.ExitCode); see $stderr" }
} finally {
    if ($process) {
        $process.Refresh()
        if (!$process.HasExited) { Stop-Process -Id $process.Id -ErrorAction SilentlyContinue }
        $process.Dispose()
    }
}
