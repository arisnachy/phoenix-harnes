# Opt-in boot-time task. Requires a pre-provisioned dedicated limited local
# account with read/execute access to the checkout and private data/key ACLs.
# Never changes network exposure or installs under SYSTEM.
[CmdletBinding(SupportsShouldProcess=$true)]
param(
  [Parameter(Mandatory=$true)][ValidateSet('Install','Status','Uninstall')][string]$Action,
  [string]$ConfigPath,
  [string]$RunAsUser
)
$ErrorActionPreference='Stop'
$name='PHOENIX Server Experimental'
$marker='PHOENIX experimental server boot task; managed by phoenix-server-windows-task.ps1'
$existing=Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if($existing -and $existing.Description -ne $marker){throw 'Task name is already owned by another installation'}
if($Action -eq 'Status'){
  if($existing){$existing | Select-Object TaskName,State; Get-ScheduledTaskInfo -TaskName $name -TaskPath '\'}
  else{Write-Output 'Not installed'}
  return
}
if($Action -eq 'Uninstall'){
  if($existing -and $PSCmdlet.ShouldProcess($name,'Remove owned boot task')){
    Stop-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false
  }
  return
}
if($existing){throw 'Owned task already exists; uninstall before replacing'}
if(!$ConfigPath -or !$RunAsUser){throw 'ConfigPath and a dedicated local RunAsUser are required'}
if($RunAsUser -notmatch '^[^\\]+\\[^\\]+$'){throw 'Use COMPUTERNAME\dedicated-user'}
$parts=$RunAsUser.Split('\')
if($parts[0] -ne $env:COMPUTERNAME){throw 'Only a local dedicated user is supported'}
$user=Get-LocalUser -Name $parts[1]
if(!$user.Enabled -or $user.SID.Value -match '-(500|501|503|504)$'){throw 'Dedicated enabled non-built-in account required'}
$admins=Get-LocalGroupMember -SID 'S-1-5-32-544'
if($admins.SID.Value -contains $user.SID.Value){throw 'Do not run PHOENIX as a local administrator'}
$current=[Security.Principal.WindowsIdentity]::GetCurrent()
if($current.User.Value -eq $user.SID.Value){throw 'Use a separate limited server account'}
$config=(Resolve-Path -LiteralPath $ConfigPath).Path
$launcher=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'phoenix-server-windows-launch.ps1')).Path
if($config -match '[\r\n"]' -or $launcher -match '[\r\n"]'){throw 'Unsupported path'}
$cfg=Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
if($cfg.bind -and $cfg.bind -ne '127.0.0.1'){throw 'Experimental task must use loopback'}
$exe=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$taskAction=New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -NonInteractive -File "'+$launcher+'" -ConfigPath "'+$config+'"') -WorkingDirectory (Split-Path $launcher)
$trigger=New-ScheduledTaskTrigger -AtStartup
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
if($PSCmdlet.ShouldProcess($name,'Register boot task for dedicated local user')){
  $credential=Get-Credential -UserName $RunAsUser -Message 'Dedicated PHOENIX Windows account (not the PHOENIX app login)'
  if(!$credential -or $credential.UserName -ne $RunAsUser){throw 'Dedicated account confirmation required'}
  try{
    Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $taskAction -Trigger $trigger -Settings $settings -Description $marker -User $RunAsUser -Password $credential.GetNetworkCredential().Password -RunLevel Limited -ErrorAction Stop | Out-Null
  }finally{$credential=$null}
  Write-Output 'Boot task registered. Test with Start-ScheduledTask under a supervised installation.'
}
