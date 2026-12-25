# Stops the AutoHydra desktop VM when the app dies without a clean quit.
# Started hidden by vm-watchdog.mjs through a short-lived launcher; it outlives
# AutoHydra on purpose. A clean quit writes the marker file after stopping the
# VM, so this script then exits without running docker.
param(
  [int]$WatchPid = 0,
  [string]$WatchName = '',
  [string]$Docker = 'docker',
  [string]$Container = 'autohydra-vm',
  [string]$Marker = '',
  [string]$LogFile = '',
  [int]$PollMs = 750
)
$ErrorActionPreference = 'SilentlyContinue'

function Write-WatchdogLog([string]$Line) {
  if (-not $LogFile) { return }
  try {
    $stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    Add-Content -LiteralPath $LogFile -Value "[$stamp] $Line" -Encoding UTF8
  } catch { }
}

if ($WatchPid -le 0) { exit 0 }
$delay = [Math]::Max(100, $PollMs)
Write-WatchdogLog "watching pid $WatchPid ($WatchName)"
while ($true) {
  $running = Get-Process -Id $WatchPid -ErrorAction SilentlyContinue
  if (-not $running) { break }
  if ($WatchName -and $running.ProcessName -ne $WatchName) { break }
  Start-Sleep -Milliseconds $delay
}

if ($Marker -and (Test-Path -LiteralPath $Marker)) {
  Remove-Item -LiteralPath $Marker -Force -ErrorAction SilentlyContinue
  Write-WatchdogLog 'app closed cleanly; the VM was already stopped'
  exit 0
}

Write-WatchdogLog 'app is gone; stopping the VM'
try {
  $stop = Start-Process -FilePath $Docker -ArgumentList @('stop', '-t', '5', $Container) -WindowStyle Hidden -PassThru
  if ($stop) {
    if (-not $stop.WaitForExit(30000)) {
      try { $stop.Kill() } catch { }
      Write-WatchdogLog 'docker stop timed out'
    } elseif ($stop.ExitCode -eq 0) {
      Write-WatchdogLog 'VM stopped'
    } else {
      Write-WatchdogLog "docker stop exited $($stop.ExitCode)"
    }
  }
} catch {
  Write-WatchdogLog "docker stop failed: $($_.Exception.Message)"
}
exit 0
