# One-time setup of a Scout cloud runner (Windows Server 2022), run as SYSTEM
# through `az vm run-command create`:
#   -MachineJson   {"api","runner","token"} -- pass as a PROTECTED parameter
#   -SupervisorB64 base64 of runner/supervisor.mjs
# Installs Node 20, writes C:\ProgramData\ScoutRunner (SYSTEM/Administrators
# only), and registers the supervisor as a SYSTEM task that starts at boot.
# Safe to run again: it replaces the supervisor and restarts it.
param(
  [Parameter(Mandatory = $true)][string]$MachineJson,
  [Parameter(Mandatory = $true)][string]$SupervisorB64
)
$ErrorActionPreference = 'Stop'
$root = 'C:\ProgramData\ScoutRunner'
$node = 'C:\Program Files\nodejs\node.exe'

if (-not (Test-Path $node)) {
  $msi = Join-Path $env:TEMP 'node.msi'
  Invoke-WebRequest -UseBasicParsing 'https://nodejs.org/dist/v20.18.1/node-v20.18.1-x64.msi' -OutFile $msi
  Start-Process msiexec.exe -Wait -ArgumentList '/i', $msi, '/qn', '/norestart'
  Remove-Item $msi
}

New-Item -ItemType Directory -Force -Path $root, "$root\orgs", "$root\users" | Out-Null
icacls $root /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' /grant:r 'Administrators:(OI)(CI)F' | Out-Null
# orgs\<user> gets that user's read access per folder (supervisor.mjs); the
# users can traverse to it but not list its siblings.
icacls "$root" /grant 'Users:(X)' | Out-Null
icacls "$root\orgs" /grant 'Users:(X)' | Out-Null

[System.IO.File]::WriteAllText("$root\machine.json", $MachineJson)
[System.IO.File]::WriteAllBytes("$root\supervisor.mjs", [Convert]::FromBase64String($SupervisorB64))

# Workspace users run Scout Web as a scheduled (batch) task: they join this
# group, and the group -- only -- may log on as a batch job.
if (-not (Get-LocalGroup -Name 'ScoutRunners' -ErrorAction SilentlyContinue)) {
  New-LocalGroup -Name 'ScoutRunners' -Description 'Scout Web cloud runner workspaces' | Out-Null
}
$groupSid = (Get-LocalGroup -Name 'ScoutRunners').SID.Value
$inf = Join-Path $env:TEMP 'rights.inf'
secedit /export /cfg $inf /areas USER_RIGHTS | Out-Null
$lines = Get-Content $inf
$batch = $lines | Where-Object { $_ -like 'SeBatchLogonRight*' }
if (-not $batch) {
  $members = '*S-1-5-32-544,*S-1-5-32-551,*S-1-5-32-559'
} else {
  $members = ($batch -split '=', 2)[1].Trim()
}
if ($members -notlike "*$groupSid*") {
  $members = "$members,*$groupSid"
  $out = @('[Unicode]', 'Unicode=yes', '[Version]', 'signature="$CHICAGO$"', 'Revision=1', '[Privilege Rights]', "SeBatchLogonRight = $members")
  Set-Content -Path $inf -Value $out -Encoding Unicode
  secedit /configure /db (Join-Path $env:TEMP 'rights.sdb') /cfg $inf /areas USER_RIGHTS | Out-Null
}
Remove-Item $inf -ErrorAction SilentlyContinue

$task = 'ScoutRunnerSupervisor'
Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$root\supervisor.mjs`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName $task
Start-Sleep -Seconds 5
Get-ScheduledTask -TaskName $task | Select-Object -ExpandProperty State
& $node --version
