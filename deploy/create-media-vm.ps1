# Creates the media server VM ("maiki-media") next to the app VM on this Hyper-V PC. See docs/media-server.md.
# Run in PowerShell as Administrator:
#   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1"             create it (safe to run again)
#   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1" -DryRun     only show what it finds and would do
#   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1" -PinAppVm   also fix the app VM's network card IDs (asks first:
#                                                                   the app VM is switched off for about a minute)
#
# The VM: generation 2, 2 processors, 2 GB memory, a 20 GB system disk and a 100 GB data disk (both grow as they fill,
# in E:\VMs\maiki-media). Card 1 on MaikiLAN (the home network: cameras, camera alarms, internet), card 2 on
# InternalNet (this PC only: 192.168.200.11, set inside the VM by deploy/media-box/setup.sh). Both cards get a fixed
# ID (MAC address), so a router reservation for the home-network card never goes stale. It starts by itself when
# this PC starts. A record goes to create-media-vm.log next to this script.
param([string]$Name = "maiki-media", [string]$Root = "E:\VMs", [string]$Iso = "E:\VMs\ubuntu.iso", [int]$MemoryGB = 2,
      [int]$SystemGB = 20, [int]$DataGB = 100, [string]$LanSwitch = "MaikiLAN", [string]$InternalSwitch = "InternalNet",
      [string]$AppVm = "maiki", [switch]$PinAppVm, [switch]$DryRun)
$ErrorActionPreference = "Stop"
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$admin = $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin -and -not $DryRun) { throw "Open PowerShell as Administrator and run this again (or add -DryRun to only look)." }

$log = Join-Path $PSScriptRoot "create-media-vm.log"
if (-not $DryRun) { Start-Transcript -Path $log -Append | Out-Null }
function Step([string]$Text, [scriptblock]$Do) { if ($DryRun) { "WOULD: $Text" } else { "DOING: $Text"; & $Do } }
function Quiet([scriptblock]$Read) { try { & $Read } catch { $null } }
# A fixed card ID in Hyper-V's own range (00-15-5D), made up once and then kept on the card.
function NewMac { "00155D" + (-join (1..3 | ForEach-Object { "{0:X2}" -f (Get-Random -Minimum 0 -Maximum 256) })) }
try {
  "== $(Get-Date -Format s): media server VM '$Name'"
  if (-not (Test-Path $Iso)) { throw "Ubuntu Server ISO not found at $Iso" }
  $drive = (Get-Item $Root).PSDrive
  $freeGB = [math]::Floor((Get-PSDrive $drive.Name).Free / 1GB)
  "Free on $($drive.Name): $freeGB GB (the disks start small and grow up to $($SystemGB + $DataGB) GB)"
  if ($freeGB -lt $SystemGB + 10) { throw "Only $freeGB GB free on $($drive.Name):. Make room first." }
  if ($freeGB -lt $SystemGB + $DataGB) { "WARNING: the disks may grow to $($SystemGB + $DataGB) GB, more than is free now. Watch the space on $($drive.Name):." }

  if (-not $admin) { "(Switches and VMs can only be read as Administrator: the steps below assume they are as expected.)" }
  else {
    foreach ($s in @($LanSwitch, $InternalSwitch)) {
      if (-not (Quiet { Get-VMSwitch -Name $s -ErrorAction Stop })) { throw "The Hyper-V switch '$s' is missing. It is made by vm-to-lan.ps1 ($LanSwitch) and fix-vm-network.ps1 ($InternalSwitch) for the app VM; run those first." }
    }
  }

  $dir = Join-Path $Root $Name
  $sysDisk = Join-Path $dir "$Name.vhdx"
  $dataDisk = Join-Path $dir "$Name-data.vhdx"
  $vm = if ($admin) { Quiet { Get-VM -Name $Name -ErrorAction Stop } } else { $null }

  if ($vm) { "VM '$Name' is already there ($($vm.State)): only what is missing is added." }
  else {
    Step "create VM '$Name' (gen 2, $MemoryGB GB, 2 processors, $SystemGB GB system disk) on '$LanSwitch'" {
      New-VM -Name $Name -Generation 2 -MemoryStartupBytes ($MemoryGB * 1GB) -Path $Root -NewVHDPath $sysDisk -NewVHDSizeBytes ($SystemGB * 1GB) -SwitchName $LanSwitch | Out-Null
      Set-VM -Name $Name -ProcessorCount 2 -StaticMemory -AutomaticCheckpointsEnabled $false -AutomaticStartAction Start -AutomaticStartDelay 60 -AutomaticStopAction ShutDown
      Set-VMFirmware -VMName $Name -SecureBootTemplate MicrosoftUEFICertificateAuthority   # lets Ubuntu boot with Secure Boot on
      Rename-VMNetworkAdapter -VMName $Name -NewName "Home network"
    }
  }

  # ---- the data disk (films, uploads, recordings): its own disk, so a full one never stops the system
  $hasData = $admin -and $vm -and @(Get-VMHardDiskDrive -VMName $Name | Where-Object { $_.Path -eq $dataDisk }).Count
  if (-not $hasData) {
    Step "add a $DataGB GB data disk ($dataDisk, grows as it fills)" {
      if (-not (Test-Path $dataDisk)) { New-VHD -Path $dataDisk -SizeBytes ($DataGB * 1GB) -Dynamic | Out-Null }
      Add-VMHardDiskDrive -VMName $Name -Path $dataDisk
    }
  }

  # ---- the second card, on the PC-only network
  $cards = if ($admin -and $vm) { @(Get-VMNetworkAdapter -VMName $Name) } else { @() }
  if (-not @($cards | Where-Object { $_.SwitchName -eq $InternalSwitch }).Count) {
    Step "add a second network card on '$InternalSwitch' (192.168.200.11, set inside the VM)" { Add-VMNetworkAdapter -VMName $Name -SwitchName $InternalSwitch -Name "This PC" }
  }

  # ---- fixed card IDs
  if (-not $DryRun) { $cards = @(Get-VMNetworkAdapter -VMName $Name) }
  foreach ($c in $cards) {
    if ($c.DynamicMacAddressEnabled) {
      $mac = if ($c.MacAddress -and $c.MacAddress -ne "000000000000") { $c.MacAddress } else { NewMac }
      Step "fix the ID of card '$($c.Name)' on '$($c.SwitchName)' at $mac" { Set-VMNetworkAdapter -VMNetworkAdapter $c -StaticMacAddress $mac }
    }
  }
  if ($DryRun -and -not $vm) { "WOULD: fix both new cards' IDs (made up in Hyper-V's range 00-15-5D)" }

  # ---- first start: the installer
  if (-not $vm) {
    Step "put the Ubuntu installer in, start the VM and open its window" {
      Add-VMDvdDrive -VMName $Name -Path $Iso
      Set-VMFirmware -VMName $Name -BootOrder (Get-VMHardDiskDrive -VMName $Name | Where-Object { $_.Path -eq $sysDisk }), (Get-VMDvdDrive -VMName $Name)
      Start-VM -Name $Name
      vmconnect.exe localhost $Name
    }
  }

  # ---- the app VM's card IDs (optional): needs it off for a moment
  if ($PinAppVm) {
    $app = if ($admin) { Quiet { Get-VM -Name $AppVm -ErrorAction Stop } } else { $null }
    $loose = if ($app) { @(Get-VMNetworkAdapter -VMName $AppVm | Where-Object { $_.DynamicMacAddressEnabled }) } else { @() }
    if ($DryRun) { "WOULD: switch '$AppVm' off, fix the IDs its cards have now (so its addresses stay the same), switch it on again" }
    elseif (-not $app) { "The app VM '$AppVm' was not found: nothing to fix." }
    elseif (-not $loose.Count) { "The app VM's card IDs are already fixed." }
    else {
      $answer = Read-Host "The app VM '$AppVm' will be switched off for about a minute (sign-ins stop meanwhile). Type yes to go on"
      if ($answer -ne "yes") { "Skipped: the app VM was not touched." }
      else {
        $wasOn = $app.State -eq "Running"
        if ($wasOn) { Step "shut down '$AppVm' cleanly" { Stop-VM -Name $AppVm } }
        foreach ($c in $loose) { Step "fix the ID of '$AppVm' card '$($c.Name)' at $($c.MacAddress)" { Set-VMNetworkAdapter -VMNetworkAdapter $c -StaticMacAddress $c.MacAddress } }
        if ($wasOn) { Step "start '$AppVm' again" { Start-VM -Name $AppVm } }
      }
    }
  }

  ""
  if (-not $DryRun -and -not $vm) {
    "Next, in the window that opened:"
    "  1. Install Ubuntu Server: tick 'Install OpenSSH server', choose your own user name and password, use the 20 GB disk"
    "     for the system (leave the 100 GB disk alone: setup.sh prepares it)."
    "  2. When it has restarted, sign in and run:  sudo bash setup.sh   (copy deploy/media-box onto it first; see docs/media-server.md)."
  }
  if (-not $DryRun -and $admin) {
    "Card IDs now:"
    Get-VMNetworkAdapter -VMName $Name | ForEach-Object { "  $Name  $($_.Name) on '$($_.SwitchName)'  $($_.MacAddress)  fixed=$(-not $_.DynamicMacAddressEnabled)" }
  }
} finally { if (-not $DryRun) { Stop-Transcript | Out-Null } }
