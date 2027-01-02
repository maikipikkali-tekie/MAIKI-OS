# Gives the media server VM ("maiki-media") a fixed amount of memory (default 2 GB). See docs/media-server.md.
# Run in PowerShell as Administrator:
#   & "E:\MAIKI OS\maiki-os\deploy\set-media-vm-memory.ps1"            fixed 2 GB (shuts the VM down for about a minute)
#   & "E:\MAIKI OS\maiki-os\deploy\set-media-vm-memory.ps1" -DryRun    only show what it finds and would do
#   & "E:\MAIKI OS\maiki-os\deploy\set-media-vm-memory.ps1" -MemoryGB 3
#
# Why fixed: with dynamic memory (1 to 2 GB) Hyper-V gave the box only ~0.9 GB when this PC was busy, so it used swap
# and films lagged while they were read from disk. A fixed amount is always there. Films, the relay and live TV stop
# while the VM restarts; everything on it starts again by itself (Docker restarts the containers).
param([string]$Name = "maiki-media", [int]$MemoryGB = 2, [string]$BoxIp = "192.168.200.11", [switch]$DryRun)
$ErrorActionPreference = "Stop"

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Write-Host "Run this in PowerShell as Administrator (right-click PowerShell, Run as administrator)." -ForegroundColor Red; exit 1 }

$vm = Get-VM -Name $Name
$mem = Get-VMMemory -VMName $Name
$want = [int64]$MemoryGB * 1GB
Write-Host ("{0}: {1}, memory now {2:N0} MB assigned (dynamic: {3}, start {4:N0} MB, min {5:N0} MB, max {6:N0} MB)" -f `
  $Name, $vm.State, ($vm.MemoryAssigned / 1MB), $mem.DynamicMemoryEnabled, ($mem.Startup / 1MB), ($mem.Minimum / 1MB), ($mem.Maximum / 1MB))

if (-not $mem.DynamicMemoryEnabled -and $mem.Startup -eq $want) { Write-Host "Already a fixed $MemoryGB GB. Nothing to do." -ForegroundColor Green; exit 0 }

# this PC must be able to give the memory, counting what the VM already holds
$os = Get-CimInstance Win32_OperatingSystem
$freeMB = [math]::Floor($os.FreePhysicalMemory / 1KB) + [math]::Floor($vm.MemoryAssigned / 1MB)
$needMB = $MemoryGB * 1024 + 512
Write-Host ("This PC can give about {0:N0} MB (free now plus what the VM holds); {1:N0} MB is needed with a margin." -f $freeMB, $needMB)
if ($freeMB -lt $needMB) { Write-Host "Not enough free memory now. Close some programs (or stop other VMs), then run this again." -ForegroundColor Red; exit 1 }

if ($DryRun) { Write-Host "Dry run: would shut $Name down, set a fixed $MemoryGB GB, and start it again."; exit 0 }

Write-Host "Shutting $Name down cleanly (films, the relay and live TV stop for about a minute)..."
if ($vm.State -eq "Running") { Stop-VM -Name $Name }   # a clean shutdown through the VM's integration services
Set-VMMemory -VMName $Name -DynamicMemoryEnabled $false -StartupBytes $want
Start-VM -Name $Name

Write-Host "Waiting for the box to answer at $BoxIp..."
$deadline = (Get-Date).AddMinutes(3)
while ((Get-Date) -lt $deadline -and -not (Test-Connection -ComputerName $BoxIp -Count 1 -Quiet)) { Start-Sleep -Seconds 3 }
$after = Get-VM -Name $Name
if (Test-Connection -ComputerName $BoxIp -Count 1 -Quiet) {
  Write-Host ("Done: {0} is {1} with a fixed {2:N0} MB, and answers at {3}." -f $Name, $after.State, ($after.MemoryAssigned / 1MB), $BoxIp) -ForegroundColor Green
} else {
  Write-Host ("{0} is {1} with {2:N0} MB but does not answer at {3} yet. Give it a minute, then check it in Hyper-V Manager." -f $Name, $after.State, ($after.MemoryAssigned / 1MB), $BoxIp) -ForegroundColor Yellow
}
