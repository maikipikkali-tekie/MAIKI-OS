# Keeps the test VM running, so the app stays on the internet. Run in PowerShell as Administrator:
#   & "E:\MAIKI OS\maiki-os\deploy\keep-vm-on.ps1"          start the VM with Windows; no sleep while plugged in;
#                                                           keep maiki.internal pointing at the VM (update-hosts.ps1)
#   & "E:\MAIKI OS\maiki-os\deploy\keep-vm-on.ps1" -VmAddress 192.168.200.10   the same, with the fixed address
#                                                           that fix-vm-network.ps1 gives the VM
#   & "E:\MAIKI OS\maiki-os\deploy\keep-vm-on.ps1" -Undo    put the earlier settings back
param([string]$Name = "maiki", [string]$VmHostName = "maikios", [string]$VmAddress = "", [switch]$Undo)
$ErrorActionPreference = "Stop"
if ($VmAddress -and -not ($VmAddress -as [ipaddress])) { throw "Not an address: $VmAddress" }
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Open PowerShell as Administrator and run this again." }
$saved = Join-Path $env:ProgramData "maiki-keep-vm-on.json"
$task = "Maiki OS - point maiki.internal at the VM"

# Minutes before the PC sleeps / hibernates while plugged in (0 = never). The last two numbers powercfg prints are plugged in, battery.
function Get-PluggedInMinutes([string]$Setting) {
  $hex = @(powercfg /query SCHEME_CURRENT SUB_SLEEP $Setting | Select-String -Pattern '0x([0-9a-fA-F]{8})\s*$' | ForEach-Object { $_.Matches[0].Groups[1].Value })
  if ($hex.Count -lt 2) { throw "Could not read the sleep setting $Setting." }
  [int]([Convert]::ToInt64($hex[-2], 16) / 60)
}
# How the VM behaves when Windows shuts down can only be changed while the VM is off.
function Set-StopAction([string]$Action) {
  if ((Get-VM -Name $Name).State -eq "Off") { Set-VM -Name $Name -AutomaticStopAction $Action; return }
  if ((Get-VM -Name $Name).AutomaticStopAction -ne $Action) { "When Windows shuts down, the VM is kept as it is now: $((Get-VM -Name $Name).AutomaticStopAction). To change that to $Action, shut the VM down and run this again." }
}

if ($Undo) {
  if (-not (Test-Path $saved)) { "Nothing to undo."; return }
  $was = Get-Content $saved -Raw | ConvertFrom-Json
  Set-VM -Name $Name -AutomaticStartAction $was.start -AutomaticStartDelay $was.delay
  Set-StopAction $was.stop
  powercfg /change standby-timeout-ac $was.sleep
  powercfg /change hibernate-timeout-ac $was.hibernate
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item $saved -Confirm:$false
  "The earlier settings are back."
  return
}

$vm = Get-VM -Name $Name
if (-not (Test-Path $saved)) {
  @{ start = "$($vm.AutomaticStartAction)"; delay = $vm.AutomaticStartDelay; stop = "$($vm.AutomaticStopAction)"
     sleep = (Get-PluggedInMinutes STANDBYIDLE); hibernate = (Get-PluggedInMinutes HIBERNATEIDLE) } | ConvertTo-Json | Out-File $saved -Encoding utf8
}
Set-VM -Name $Name -AutomaticStartAction Start -AutomaticStartDelay 30
Set-StopAction ShutDown
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
# maiki.internal follows the VM to its new address after every Windows restart (or is held at the fixed -VmAddress).
$script = Join-Path $PSScriptRoot "update-hosts.ps1"
$hostArgs = if ($VmAddress) { "-Address $VmAddress" } else { "-VmName $VmHostName" }
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`" $hostArgs"
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
$boot = New-ScheduledTaskTrigger -AtStartup; $boot.Delay = "PT2M"
Register-ScheduledTask -TaskName $task -Action $action -Trigger @($boot, $every) -User "SYSTEM" -RunLevel Highest -Force | Out-Null
if ($VmAddress) { & $script -Address $VmAddress } else { & $script -VmName $VmHostName }
"The VM now starts with Windows (no sign-in needed), and this PC does not sleep while plugged in."
"On a laptop, closing the lid can still put it to sleep. Undo everything with -Undo."
