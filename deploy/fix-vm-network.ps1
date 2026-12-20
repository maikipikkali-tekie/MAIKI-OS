# Gives the test VM working internet and a fixed address. Run in PowerShell as Administrator:
#   & "E:\MAIKI OS\maiki-os\deploy\fix-vm-network.ps1"            fix it (safe to run again)
#   & "E:\MAIKI OS\maiki-os\deploy\fix-vm-network.ps1" -DryRun    only show what it finds and would do
#
# Why: a Hyper-V network whose NAT uses the same range as the home network (for example 192.168.100.0/24 with the
# router at 192.168.100.1) breaks the VM's way out: its traffic leaves, the answers never come back. This moves that
# network to a range nothing else uses, gives the VM a second network card on it, and points maiki.internal at the
# VM's fixed address. Inside the VM, deploy/vm-static-ip.sh then sets that address. A record goes to fix-vm-network.log.
param([string]$VmName = "maiki", [string]$Switch = "InternalNet", [string]$Prefix = "192.168.200",
      [string]$OldNat = "InternalNat", [string]$NatName = "MaikiNat", [switch]$DryRun)
$ErrorActionPreference = "Stop"
if ($Prefix -notmatch '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$' -or @($Matches[1..3] | Where-Object { [int]$_ -gt 255 }).Count) { throw "-Prefix must look like 192.168.200" }
$gateway = "$Prefix.1"; $vmIp = "$Prefix.10"; $range = "$Prefix.0/24"
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$admin = $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin -and -not $DryRun) { throw "Open PowerShell as Administrator and run this again (or add -DryRun to only look)." }

$log = Join-Path $PSScriptRoot "fix-vm-network.log"
if (-not $DryRun) { Start-Transcript -Path $log -Append | Out-Null }
function Step([string]$Text, [scriptblock]$Do) { if ($DryRun) { "WOULD: $Text" } else { "DOING: $Text"; & $Do } }
function Net24([string]$Ip) { ($Ip -split '\.')[0..2] -join '.' }
function Quiet([scriptblock]$Read) { try { & $Read } catch { $null } }
try {
  # ---- what is there now
  "== Now, $(Get-Date -Format s)"
  $ips = @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' })
  $ips | Format-Table InterfaceAlias, IPAddress, PrefixLength -AutoSize | Out-String -Width 200
  $nats = @(Quiet { Get-NetNat -ErrorAction Stop })
  "NATs: " + $(if ($nats.Count) { ($nats | ForEach-Object { "$($_.Name) $($_.InternalIPInterfaceAddressPrefix)" }) -join "; " } else { "none" })
  $sw = Quiet { Get-VMSwitch -Name $Switch -ErrorAction Stop }
  $vmCards = @(Quiet { Get-VMNetworkAdapter -VMName $VmName -ErrorAction Stop })
  if ($admin) {
    "Switch '$Switch': " + $(if ($sw) { $sw.SwitchType } else { "missing" })
    "VM '$VmName' network cards: " + (($vmCards | ForEach-Object { "$($_.Name) on '$($_.SwitchName)' mac $($_.MacAddress)" }) -join "; ")
  } else { "(Switch and VM details need Administrator.)" }
  $ifAlias = "vEthernet ($Switch)"

  # ---- the new range must be free everywhere else on this PC
  $clash = @($ips | Where-Object { $_.InterfaceAlias -ne $ifAlias -and (Net24 $_.IPAddress) -eq $Prefix })
  if ($clash.Count) { throw "$range is already used by '$($clash[0].InterfaceAlias)'. Run again with another -Prefix, e.g. 192.168.201." }
  $lan = @($ips | Where-Object { $_.InterfaceAlias -notlike 'vEthernet*' } | ForEach-Object { Net24 $_.IPAddress })

  # ---- Windows keeps only one NAT of this kind: the old one goes, anything unexpected stops us
  foreach ($n in $nats) {
    if ($n.Name -eq $NatName) { continue }
    if ($n.Name -ne $OldNat) { throw "There is another NAT, '$($n.Name)' ($($n.InternalIPInterfaceAddressPrefix)), that this script does not know. Nothing was changed. Remove it yourself (Remove-NetNat -Name '$($n.Name)') if it is not needed, then run this again." }
    $why = if ($lan -contains (Net24 ($n.InternalIPInterfaceAddressPrefix -replace '/.*$', ''))) { " (it clashes with your home network)" } else { "" }
    Step "remove the NAT '$($n.Name)' $($n.InternalIPInterfaceAddressPrefix)$why" { Remove-NetNat -Name $n.Name -Confirm:$false }
  }

  # ---- the switch, and Windows' own address on it
  if (-not $sw) {
    if ($admin) { Step "create the internal switch '$Switch'" { New-VMSwitch -Name $Switch -SwitchType Internal | Out-Null } }
    else { "(Whether '$Switch' exists needs Administrator; it would be created if missing.)" }
  } elseif ($sw.SwitchType -ne "Internal") { throw "'$Switch' is a $($sw.SwitchType) switch, not Internal. Nothing more was changed; run with -Switch <another name>." }
  $onSwitch = @($ips | Where-Object InterfaceAlias -eq $ifAlias)
  foreach ($a in $onSwitch | Where-Object { $_.IPAddress -ne $gateway }) {
    Step "remove the address $($a.IPAddress) from '$ifAlias'" { Remove-NetIPAddress -InterfaceAlias $ifAlias -IPAddress $a.IPAddress -Confirm:$false }
  }
  if (-not ($onSwitch | Where-Object IPAddress -eq $gateway)) {
    Step "give '$ifAlias' the address $gateway/24 (the VM's gateway)" { New-NetIPAddress -InterfaceAlias $ifAlias -IPAddress $gateway -PrefixLength 24 | Out-Null }
  } else { "Already set: $gateway on '$ifAlias'" }
  if (-not ($nats | Where-Object { $_.Name -eq $NatName -and $_.InternalIPInterfaceAddressPrefix -eq $range })) {
    if ($nats | Where-Object Name -eq $NatName) { Step "remove the NAT '$NatName' with the old range" { Remove-NetNat -Name $NatName -Confirm:$false } }
    Step "create the NAT '$NatName' for $range" { New-NetNat -Name $NatName -InternalIPInterfaceAddressPrefix $range | Out-Null }
  } else { "Already set: NAT $NatName $range" }

  # ---- the VM's second network card on that switch
  if ($admin) {
    $card = $vmCards | Where-Object SwitchName -eq $Switch | Select-Object -First 1
    if ($card) { "Already set: the VM has a card on '$Switch' (mac $($card.MacAddress))" }
    else {
      Step "add a network card on '$Switch' to the VM '$VmName'" {
        try { Add-VMNetworkAdapter -VMName $VmName -SwitchName $Switch -Name "Maiki fixed address" }
        catch {
          "The VM must be off to add a card: shutting it down cleanly (the app starts again with it)."
          Stop-VM -Name $VmName
          Add-VMNetworkAdapter -VMName $VmName -SwitchName $Switch -Name "Maiki fixed address"
          Start-VM -Name $VmName
          "Started again. Give it a minute before connecting."
        }
      }
    }
  }

  # ---- maiki.internal -> the fixed address
  if ($DryRun) { "WOULD: point maiki.internal at $vmIp in the hosts file" }
  else { & (Join-Path $PSScriptRoot "update-hosts.ps1") -Address $vmIp }

  ""
  if ($DryRun) { "Dry run: nothing was changed." }
  else {
    "Done on Windows. Now, in normal PowerShell, set the address inside the VM:"
    "  scp E:\VMs\maiki.tgz pikkali@maikios.mshome.net:"
    "  ssh -t pikkali@maikios.mshome.net `"tar xzf maiki.tgz && sudo bash maiki-os/deploy/vm-static-ip.sh $vmIp`""
    "If you use keep-vm-on.ps1, run it again with  -VmAddress $vmIp  so its task keeps this address."
  }
} finally { if (-not $DryRun) { Stop-Transcript | Out-Null } }
