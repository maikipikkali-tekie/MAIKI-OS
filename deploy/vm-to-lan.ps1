# Connects the test VM straight to the home router, like any other device, so its internet does not depend on Windows'
# own NAT (which can stop working after a power cut). Run in PowerShell as Administrator:
#   & "E:\MAIKI OS\maiki-os\deploy\vm-to-lan.ps1"           connect it (safe to run again)
#   & "E:\MAIKI OS\maiki-os\deploy\vm-to-lan.ps1" -DryRun   only show what it would do
#   & "E:\MAIKI OS\maiki-os\deploy\vm-to-lan.ps1" -Undo     put the VM's card back on the Default Switch
#
# The PC's own network drops for some seconds while Windows sets this up. If the PC has no internet afterwards, the change
# is taken back. The VM's second card (192.168.200.10, only reachable from this PC) is not touched.
# Afterwards, inside the VM: sudo bash maiki-os/deploy/vm-static-ip.sh
param([string]$VmName = "maiki", [string]$Switch = "MaikiLAN", [string]$OldSwitch = "Default Switch", [switch]$DryRun, [switch]$Undo)
$ErrorActionPreference = "Stop"
function Test-Internet {
  foreach ($ip in "1.1.1.1", "8.8.8.8") {
    $c = New-Object System.Net.Sockets.TcpClient
    try { if ($c.ConnectAsync($ip, 443).Wait(3000) -and $c.Connected) { return $true } } catch { } finally { $c.Close() }
  }
  $false
}
function Find-WiredCard {
  $route = Get-NetRoute -DestinationPrefix 0.0.0.0/0 -AddressFamily IPv4 -ErrorAction SilentlyContinue | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
  if (-not $route) { throw "This PC has no internet connection now. Nothing was changed." }
  $card = Get-NetAdapter -InterfaceIndex $route.InterfaceIndex
  if (-not $card.HardwareInterface -or "$($card.PhysicalMediaType)" -ne "802.3") { throw "The internet of this PC comes through '$($card.Name)', which is not a network cable. Nothing was changed." }
  $card
}
if ($DryRun) {
  $card = Find-WiredCard
  "This PC has internet: $(Test-Internet)"
  "WOULD: create the switch '$Switch' on '$($card.Name)' ($($card.InterfaceDescription)), shared with this PC"
  "WOULD: move the card of the VM '$VmName' from '$OldSwitch' to '$Switch'"
  "Dry run: nothing was changed."
  return
}
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Open PowerShell as Administrator and run this again (or add -DryRun to only look)." }

function Move-Card([string]$From, [string]$To) {
  foreach ($c in @(Get-VMNetworkAdapter -VMName $VmName | Where-Object SwitchName -eq $From)) {
    "DOING: move the VM's card '$($c.Name)' from '$From' to '$To'"
    Connect-VMNetworkAdapter -VMNetworkAdapter $c -SwitchName $To
  }
}
$sw = Get-VMSwitch | Where-Object Name -eq $Switch
if ($Undo) {
  if (-not $sw) { "Nothing to undo."; return }
  Move-Card $Switch $OldSwitch
  "DOING: remove the switch '$Switch' (this PC's network drops for some seconds)"
  Remove-VMSwitch -Name $Switch -Force
  "Done: the VM is back on '$OldSwitch'."
  return
}

$cards = @(Get-VMNetworkAdapter -VMName $VmName)
if (-not ($cards | Where-Object { $_.SwitchName -in $OldSwitch, $Switch })) { throw "The VM '$VmName' has no card on '$OldSwitch' or '$Switch'. Nothing was changed." }
if ($sw -and "$($sw.SwitchType)" -ne "External") { throw "There is already a '$Switch' switch of another kind ($($sw.SwitchType)). Nothing was changed." }
if ($sw) { "Already set: the switch '$Switch'" }
else {
  $card = Find-WiredCard
  if (-not (Test-Internet)) { throw "This PC has no internet now, so the result could not be checked. Nothing was changed." }
  "DOING: create the switch '$Switch' on '$($card.Name)' (this PC's network drops for some seconds)"
  $ok = $false
  try {
    New-VMSwitch -Name $Switch -NetAdapterName $card.Name -AllowManagementOS $true | Out-Null
    for ($i = 0; $i -lt 20 -and -not $ok; $i++) { Start-Sleep -Seconds 3; $ok = Test-Internet }
  } finally {
    if (-not $ok) {
      "This PC did not get its internet back: taking the change back."
      Get-VMSwitch | Where-Object Name -eq $Switch | Remove-VMSwitch -Force
    }
  }
  if (-not $ok) { throw "The switch was removed again; the VM was not touched." }
  "This PC has its internet back."
}
Move-Card $OldSwitch $Switch
"VM cards now: " + ((Get-VMNetworkAdapter -VMName $VmName | ForEach-Object { "$($_.Name) on '$($_.SwitchName)'" }) -join "; ")
"Done on Windows. Now run vm-static-ip.sh inside the VM (see DEPLOY.md, 'VM has no internet?')."
