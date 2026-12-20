# Creates the rehearsal VM on a Windows PC with Hyper-V. Run in PowerShell as Administrator. See DEPLOY.md.
#Requires -RunAsAdministrator
param([string]$Name = "maiki", [string]$Root = "E:\VMs", [string]$Iso = "E:\VMs\ubuntu.iso", [int]$MemoryGB = 3)
$ErrorActionPreference = "Stop"
if (-not (Test-Path $Iso)) { throw "Ubuntu Server ISO not found at $Iso" }
if (Get-VM -Name $Name -ErrorAction SilentlyContinue) { throw "A VM called '$Name' already exists. Nothing was changed." }

$disk = Join-Path $Root "$Name\$Name.vhdx"
New-VM -Name $Name -Generation 2 -MemoryStartupBytes ($MemoryGB * 1GB) -Path $Root -NewVHDPath $disk -NewVHDSizeBytes 40GB -SwitchName "Default Switch" | Out-Null
Set-VM -Name $Name -ProcessorCount 2 -StaticMemory -AutomaticCheckpointsEnabled $false
Set-VMFirmware -VMName $Name -SecureBootTemplate MicrosoftUEFICertificateAuthority   # lets Ubuntu boot with Secure Boot on
Add-VMDvdDrive -VMName $Name -Path $Iso
# Disk first: it is empty now, so the installer starts; afterwards the installed system does.
Set-VMFirmware -VMName $Name -BootOrder (Get-VMHardDiskDrive -VMName $Name), (Get-VMDvdDrive -VMName $Name)
Start-VM -Name $Name
Write-Host "VM '$Name' is starting. Install Ubuntu in the window that opens (tick 'Install OpenSSH server')."
vmconnect.exe localhost $Name
