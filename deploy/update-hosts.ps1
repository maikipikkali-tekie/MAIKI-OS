# Points maiki.internal at the VM. Without -Address it uses the VM's current Default Switch address (it changes when
# Windows restarts; the name <vm>.mshome.net always follows it). With -Address it writes that fixed address (see
# fix-vm-network.ps1). keep-vm-on.ps1 runs this at start-up and every 10 minutes (as SYSTEM).
#   & "E:\MAIKI OS\maiki-os\deploy\update-hosts.ps1" [-Address 192.168.200.10]       (as Administrator)
param([string]$VmName = "maikios", [string]$SiteName = "maiki.internal", [string]$Address = "",
      [string]$HostsFile = (Join-Path $env:SystemRoot "System32\drivers\etc\hosts"))
$ErrorActionPreference = "Stop"
$hosts = $HostsFile
if ($Address) {
  $parsed = $null
  if (-not [System.Net.IPAddress]::TryParse($Address, [ref]$parsed) -or $parsed.AddressFamily -ne "InterNetwork") { throw "Not an IPv4 address: $Address" }
  $ip = $parsed.ToString()
} else {
  try { $ip = (Resolve-DnsName "$VmName.mshome.net" -Type A -ErrorAction Stop | Where-Object IPAddress | Select-Object -First 1).IPAddress }
  catch { "The VM ($VmName.mshome.net) is not reachable now; nothing changed."; return }
}
$line = "$ip $SiteName"
$pattern = '^\s*\S+\s+' + [regex]::Escape($SiteName) + '\s*$'
# Other programs (Tailscale for Windows, antivirus) open the hosts file for a moment now and then: read and write it
# again after a short pause rather than fail (reading it again keeps any lines they added meanwhile)
for ($try = 1; ; $try++) {
  try {
    $lines = @(Get-Content $hosts -ErrorAction Stop)
    if ($lines -contains $line) { "Already right: $line"; return }
    $kept = @($lines | Where-Object { $_ -notmatch $pattern })
    # keep a copy of the last good file; Set-Content would empty the file first and leave it empty if the write then
    # fails, while WriteAllText only replaces the content once it has the file open
    if ((Get-Item $hosts).Length -gt 0) { Copy-Item $hosts "$hosts.maiki-backup" -Force -ErrorAction Stop }
    [System.IO.File]::WriteAllText($hosts, ((@($kept) + $line) -join "`r`n") + "`r`n", [System.Text.Encoding]::ASCII)
    break
  } catch {
    # only "in use" is worth waiting for; anything else (no Administrator rights, ...) stops at once
    $ex = $_.Exception; while ($ex.InnerException -and $ex -isnot [System.IO.IOException]) { $ex = $ex.InnerException }
    if ($ex -isnot [System.IO.IOException]) { throw }
    if ($try -ge 10) { throw "The hosts file stayed in use by another program; run this again in a minute. ($($_.Exception.Message))" }
    Start-Sleep -Milliseconds 500
  }
}
"Updated: $line"
