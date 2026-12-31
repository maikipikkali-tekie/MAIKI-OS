# Creates the media server VM ("maiki-media") next to the app VM on this Hyper-V PC. See docs/media-server.md.
# Run in PowerShell as Administrator:
#   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1"             create it, start the Ubuntu installer
#                                                                   (run it again after installing: adds the data disk)
#   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1" -DryRun     only show what it finds and would do
#   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1" -Reinstall  start over: wipes the VM's disks (asks first) and
#                                                                   boots the Ubuntu installer again
#   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1" -PinAppVm   also fix the app VM's network card IDs (asks first:
#                                                                   the app VM is switched off for about a minute)
#
# The VM: generation 2, 2 processors, memory 1.5 GB at start then 1 to 2 GB as needed (dynamic, so it gives memory
# back to this PC when idle; it only starts when this PC has enough free), a 20 GB system disk and a 100 GB data disk
# (both grow as they fill, in E:\VMs\maiki-media). The data disk is added only once Ubuntu is installed, so the
# installer shows one disk and Ubuntu cannot land on the wrong one. Card 1 on MaikiLAN (the home network: cameras,
# camera alarms, internet), card 2 on InternalNet (this PC only: 192.168.200.11, set inside the VM by
# deploy/media-box/setup.sh). Both cards get a fixed ID (MAC address), so a router reservation for the home-network
# card never goes stale. It starts by itself when this PC starts. A record goes to create-media-vm.log next to this
# script.
param([string]$Name = "maiki-media", [string]$Root = "E:\VMs", [string]$Iso = "E:\VMs\ubuntu.iso", [int]$MemoryGB = 2,
      [int]$SystemGB = 20, [int]$DataGB = 100, [string]$LanSwitch = "MaikiLAN", [string]$InternalSwitch = "InternalNet",
      [string]$AppVm = "maiki", [switch]$PinAppVm, [switch]$Reinstall, [switch]$DryRun)
$ErrorActionPreference = "Stop"
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$admin = $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin -and -not $DryRun) { throw "Open PowerShell as Administrator and run this again (or add -DryRun to only look)." }

$log = Join-Path $PSScriptRoot "create-media-vm.log"
if (-not $DryRun) { Start-Transcript -Path $log -Append | Out-Null }
function Step([string]$Text, [scriptblock]$Do) { if ($DryRun) { "WOULD: $Text" } else { "DOING: $Text"; & $Do } }
function Quiet([scriptblock]$Read) { try { & $Read } catch { $null } }
# Memory: start with enough for the Ubuntu installer, shrink when idle, grow to -MemoryGB when busy.
$startBytes = 1536MB; $minBytes = 1GB; $maxBytes = [int64]$MemoryGB * 1GB
if ($maxBytes -lt $startBytes) { $maxBytes = $startBytes }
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

  # ---- start over: wipe the disks and boot the installer again (asks first)
  if ($Reinstall) {
    if ($admin -and -not $vm) { throw "There is no VM '$Name' to reinstall: run this without -Reinstall to create it." }
    if ($DryRun) { "WOULD ASK, then: shut '$Name' down, take every disk but the system disk off, delete $dataDisk, and boot the Ubuntu installer" }
    else {
      $answer = Read-Host "Reinstall '$Name': everything on it is wiped ($dataDisk is deleted, the installer rewrites the system disk). Type yes to go on"
      if ($answer -ne "yes") { "Stopped: nothing was changed."; return }
      if ("$($vm.State)" -ne "Off") { Step "shut '$Name' down" { Stop-VM -Name $Name -Force } }
      foreach ($d in @(Get-VMHardDiskDrive -VMName $Name | Where-Object { $_.Path -ne $sysDisk })) {
        Step "take the disk $($d.Path) off '$Name'" { Remove-VMHardDiskDrive -VMHardDiskDrive $d }
      }
      if (Test-Path $dataDisk) { Step "delete $dataDisk (the old install)" { Remove-Item -LiteralPath $dataDisk } }
      if (-not @(Get-VMHardDiskDrive -VMName $Name | Where-Object { $_.Path -eq $sysDisk }).Count) {
        Step "put the system disk back on ($sysDisk)" {
          if (-not (Test-Path $sysDisk)) { New-VHD -Path $sysDisk -SizeBytes ($SystemGB * 1GB) -Dynamic | Out-Null }
          Add-VMHardDiskDrive -VMName $Name -Path $sysDisk
        }
      }
      $vm = Get-VM -Name $Name
    }
  }

  if ($vm) {
    "VM '$Name' is already there ($($vm.State)): only what is missing is added."
    if (-not $vm.DynamicMemoryEnabled) {
      if ("$($vm.State)" -eq "Off") {
        Step "switch '$Name' to dynamic memory (1.5 GB at start, 1 to $MemoryGB GB as needed)" {
          Set-VM -Name $Name -DynamicMemory -MemoryStartupBytes $startBytes -MemoryMinimumBytes $minBytes -MemoryMaximumBytes $maxBytes
        }
      } else { "(Memory stays fixed at $([math]::Round($vm.MemoryStartup / 1GB, 1)) GB: shut '$Name' down and run this again to make it dynamic.)" }
    }
  }
  else {
    Step "create VM '$Name' (gen 2, memory 1.5 GB at start then 1 to $MemoryGB GB as needed, 2 processors, $SystemGB GB system disk) on '$LanSwitch'" {
      New-VM -Name $Name -Generation 2 -MemoryStartupBytes $startBytes -Path $Root -NewVHDPath $sysDisk -NewVHDSizeBytes ($SystemGB * 1GB) -SwitchName $LanSwitch | Out-Null
      Set-VM -Name $Name -ProcessorCount 2 -DynamicMemory -MemoryStartupBytes $startBytes -MemoryMinimumBytes $minBytes -MemoryMaximumBytes $maxBytes -AutomaticCheckpointsEnabled $false -AutomaticStartAction Start -AutomaticStartDelay 60 -AutomaticStopAction ShutDown
      Set-VMFirmware -VMName $Name -SecureBootTemplate MicrosoftUEFICertificateAuthority   # lets Ubuntu boot with Secure Boot on
      Rename-VMNetworkAdapter -VMName $Name -NewName "Home network"
    }
  }

  # Is Ubuntu still to be installed? A new VM, a reinstall, or a system disk that was never written (a few MB).
  $sysUsed = if ($admin -and $vm -and (Test-Path $sysDisk)) { (Get-VHD -Path $sysDisk).FileSize } else { 0 }
  $installing = (-not $vm) -or $Reinstall -or ($sysUsed -lt 512MB)

  # ---- the data disk (films, uploads, recordings): its own disk, so a full one never stops the system.
  # Added only after Ubuntu is installed, so the installer cannot put the system on it. Works while the VM runs.
  $hasData = $admin -and $vm -and @(Get-VMHardDiskDrive -VMName $Name | Where-Object { $_.Path -eq $dataDisk }).Count
  $addedData = $false
  if ($installing) { "(The $DataGB GB data disk is added when you run this again after installing Ubuntu.)" }
  elseif (-not $hasData) {
    Step "add the $DataGB GB data disk ($dataDisk, grows as it fills)" {
      if (-not (Test-Path $dataDisk)) { New-VHD -Path $dataDisk -SizeBytes ($DataGB * 1GB) -Dynamic | Out-Null }
      Add-VMHardDiskDrive -VMName $Name -ControllerType SCSI -Path $dataDisk
    }
    $addedData = -not $DryRun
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

  # ---- the installer disc: in and first while installing, out once Ubuntu is on the system disk
  $state = if ($vm -and -not $DryRun) { "$((Get-VM -Name $Name).State)" } elseif ($vm) { "$($vm.State)" } else { "Off" }
  if ($installing) {
    Step "put the Ubuntu installer in and boot from it first" {
      $dvd = @(Get-VMDvdDrive -VMName $Name)
      if (-not $dvd.Count) { Add-VMDvdDrive -VMName $Name -Path $Iso }
      elseif (-not $dvd[0].Path) { Set-VMDvdDrive -VMDvdDrive $dvd[0] -Path $Iso }
      if ((Get-VM -Name $Name).State -eq "Off") { Set-VMFirmware -VMName $Name -FirstBootDevice (Get-VMDvdDrive -VMName $Name)[0] }
    }
  } else {
    $loaded = if ($admin -and $vm) { @(Get-VMDvdDrive -VMName $Name | Where-Object { $_.Path }) } else { @() }
    if ($loaded.Count) { Step "take the Ubuntu installer out" { foreach ($d in $loaded) { Set-VMDvdDrive -VMDvdDrive $d -Path $null } } }
    if ($admin -and $vm -and $state -eq "Off") {
      Step "boot from the system disk first" { Set-VMFirmware -VMName $Name -FirstBootDevice (Get-VMHardDiskDrive -VMName $Name | Where-Object { $_.Path -eq $sysDisk })[0] }
    }
  }

  # ---- start it. Safe to run again: a VM that is off is started.
  $startedNow = $false
  if ($state -eq "Running") { Step "open the VM's window (it is already running)" { vmconnect.exe localhost $Name } }
  elseif ($state -ne "Off") { "'$Name' is ${state}: wait until it is Running or Off and run this again." }
  else {
    $freeBytes = [int64](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1KB
    $needBytes = $startBytes + 512MB
    "Free memory on this PC: $([math]::Round($freeBytes / 1GB, 1)) GB ('$Name' needs $([math]::Round($startBytes / 1GB, 1)) GB to start, plus room to spare)"
    if ($freeBytes -lt $needBytes) {
      $msg = "Not enough free memory to start '$Name' ($([math]::Round($freeBytes / 1GB, 1)) GB free, $([math]::Round($needBytes / 1GB, 1)) GB needed). Close some browser tabs or programs and run this again: the VM is kept as it is."
      if ($DryRun) { "WOULD STOP: $msg" } else { throw $msg }
    }
    Step "start the VM and open its window" { Start-VM -Name $Name; vmconnect.exe localhost $Name }
    $startedNow = -not $DryRun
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
  if ($installing -and -not $DryRun) {
    "Next, in the window:"
    "  1. Install Ubuntu Server: tick 'Install OpenSSH server', choose your own user name and password. Only the"
    "     $SystemGB GB system disk is shown: install onto it."
    "  2. When it has restarted, run this script again: it adds the $DataGB GB data disk and takes the installer out."
  } elseif ($addedData) {
    "The data disk is on. Next: copy the code onto the box and run deploy/media-box/setup.sh (see docs/media-server.md)."
  }
  if (-not $DryRun -and $admin) {
    "Disks now:"
    Get-VMHardDiskDrive -VMName $Name | ForEach-Object { "  $($_.ControllerType) $($_.ControllerNumber):$($_.ControllerLocation)  $($_.Path)" }
    "Card IDs now:"
    Get-VMNetworkAdapter -VMName $Name | ForEach-Object { "  $Name  $($_.Name) on '$($_.SwitchName)'  $($_.MacAddress)  fixed=$(-not $_.DynamicMacAddressEnabled)" }
  }
} finally { if (-not $DryRun) { Stop-Transcript | Out-Null } }
