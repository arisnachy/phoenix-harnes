# Opt-in boot task. Uses the existing PHOENIX Host; never binds publicly.
[CmdletBinding(SupportsShouldProcess)]
param([ValidateRange(1024,65535)][int]$Port=8080,[switch]$Install)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$node=(Get-Command node.exe -CommandType Application).Source
$script=Join-Path $root 'scripts\phoenix-server.mjs'
$name='PHOENIX Private Server'
if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw 'Server entry is missing' }
if (-not $Install) {
  [pscustomobject]@{Task=$name;Trigger='AtStartup';Host='127.0.0.1';Port=$Port;Node=$node;Root=$root;Applied=$false}
  return
}
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'Existing task found; inspect or remove it explicitly before replacement.' }
if (-not $PSCmdlet.ShouldProcess($name,'Register private server boot task')) { return }
$cred=Get-Credential -Message 'Use a dedicated non-admin Windows account with access to this prepared PHOENIX checkout and its own profile.'
if ($null -eq $cred) { throw 'Account authorization cancelled' }
$action=New-ScheduledTaskAction -Execute $node -Argument ('"'+$script+'" run '+$Port) -WorkingDirectory $root
$trigger=New-ScheduledTaskTrigger -AtStartup
$settings=New-ScheduledTaskSettingsSet -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
# Password is passed only to Windows Task Scheduler, never printed or stored in PHOENIX.
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Limited -Description 'PHOENIX loopback-only server; authorized account' | Out-Null
Get-ScheduledTask -TaskName $name | Select-Object TaskName,State
