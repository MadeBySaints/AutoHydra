<#
  Checks a packaged AutoHydra end to end: the payload holds what it must and nothing private,
  the app starts without Node on PATH, and the window loads the dashboard.

    verify-installer.ps1 -AppDir dist\win-unpacked          # an unpacked build, installs nothing
    verify-installer.ps1 -Installer dist\AutoHydra-Setup-x.exe   # CI only: installs and uninstalls

  The app runs with its own user data folder, on its own ports, with Docker autostart off.
#>
param(
  [string]$AppDir,
  [string]$Installer,
  [string]$WorkDir = (Join-Path ([IO.Path]::GetTempPath()) 'autohydra-verify'),
  [int]$PlatformPort = 18791,
  [int]$VmPort = 18790
)
$ErrorActionPreference = 'Stop'

function Assert-That([bool]$Condition, [string]$What) {
  if (-not $Condition) { throw "FAILED: $What" }
  Write-Host "ok   $What"
}
function Get-StatusCode([string]$Url, [hashtable]$Headers = @{}) {
  (Invoke-WebRequest -Uri $Url -Headers $Headers -SkipHttpErrorCheck -TimeoutSec 10).StatusCode
}

if ($Installer) {
  # A per-user NSIS install replaces any copy with the same appId, so keep this off real machines.
  if ($env:CI -ne 'true') { throw '-Installer is for CI. Locally, use -AppDir with an unpacked build.' }
  $setup = Start-Process -FilePath (Resolve-Path $Installer) -ArgumentList '/S' -Wait -PassThru
  Assert-That ($setup.ExitCode -eq 0) 'silent per-user install exits 0'
  $AppDir = Join-Path $env:LOCALAPPDATA 'Programs\autohydra-desktop'
}
$AppDir = (Resolve-Path $AppDir).Path
$exe = Join-Path $AppDir 'AutoHydra.exe'
$res = Join-Path $AppDir 'resources'
Assert-That (Test-Path $exe) "AutoHydra.exe exists in $AppDir"

foreach ($file in 'app.asar', 'platform\server.mjs', 'platform\ui.html', 'platform\request-guard.mjs',
                  'platform\node_modules\pg\package.json', 'server\server.mjs', 'mcp\server.mjs',
                  'Dockerfile', '.dockerignore', 'entrypoint.sh', 'start-viewer.sh') {
  Assert-That (Test-Path (Join-Path $res $file)) "payload has $file"
}
$private = Get-ChildItem $res -Recurse -Force | Where-Object {
  $_.Name -match '^(\.env(\..*)?|secrets\.json|connections\.enc|vault\.key.*|platform\.json|.*\.log)$' -or
  $_.FullName -match '\\platform\\(data|workspaces)(\\|$)'
}
Assert-That (-not $private) "payload has no .env, keys, store, logs or data folder $($private.FullName -join ', ')"
foreach ($sh in 'entrypoint.sh', 'start-viewer.sh') {
  Assert-That (-not ([IO.File]::ReadAllText((Join-Path $res $sh)).Contains("`r"))) "$sh has LF line endings"
}

if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force }
$userData = New-Item -ItemType Directory -Force (Join-Path $WorkDir 'user-data')
$overrides = @{
  PLATFORM_PORT = "$PlatformPort"; VM_API_PORT = "$VmPort"; VM_API_URL = "http://127.0.0.1:$VmPort"
  VM_CONTAINER = 'autohydra-verify-absent'; PLATFORM_AUTOSTART_DOCKER = '0'; PLATFORM_NO_VM = '1'
  PATH = "$env:SystemRoot\System32;$env:SystemRoot"
}
$saved = @{}
foreach ($key in $overrides.Keys) { $saved[$key] = [Environment]::GetEnvironmentVariable($key) }
$app = $null
try {
  foreach ($key in $overrides.Keys) { [Environment]::SetEnvironmentVariable($key, $overrides[$key]) }
  Assert-That (-not (Get-Command node -ErrorAction SilentlyContinue)) 'Node is not on the PATH the app gets'
  $app = Start-Process -FilePath $exe -ArgumentList "--user-data-dir=`"$userData`"" -WorkingDirectory $WorkDir -PassThru
  foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }

  $log = Join-Path $userData 'logs\app.log'
  $loaded = $false
  foreach ($i in 1..90) {
    if ((Test-Path $log) -and (Select-String -Path $log -Pattern 'dashboard loaded' -Quiet)) { $loaded = $true; break }
    if ($app.HasExited) { break }
    Start-Sleep -Seconds 1
  }
  if (-not $loaded -and (Test-Path (Split-Path $log))) {
    Get-ChildItem (Split-Path $log) | ForEach-Object { Write-Host "---- $($_.Name)"; Get-Content $_.FullName -Tail 40 }
  }
  Assert-That $loaded 'the app window loaded the dashboard'

  $base = "http://127.0.0.1:$PlatformPort"
  $page = Invoke-WebRequest -Uri "$base/" -TimeoutSec 10
  Assert-That ($page.StatusCode -eq 200 -and $page.Content -match 'AutoHydra') 'control UI is served'
  Assert-That ((Get-StatusCode "$base/api/state") -eq 200) '/api/state answers'
  Assert-That ((Get-StatusCode "http://127.0.0.1:$VmPort/health") -eq 200) 'VM control API answers'
  Assert-That ((Get-StatusCode "$base/api/state" @{ Origin = 'https://evil.example' }) -eq 403) 'platform refuses a foreign Origin'
  Assert-That ((Get-StatusCode "http://127.0.0.1:$VmPort/health" @{ Origin = 'https://evil.example' }) -eq 403) 'VM API refuses a foreign Origin'
  Assert-That (Test-Path (Join-Path $userData 'data')) 'app data went to the isolated folder'
}
finally {
  foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
  if ($app -and -not $app.HasExited) {
    & "$env:SystemRoot\System32\taskkill.exe" /PID $app.Id /T /F | Out-Null
    $app.WaitForExit(15000) | Out-Null
  }
}

if ($Installer) {
  $uninstaller = Join-Path $AppDir 'Uninstall AutoHydra.exe'
  Assert-That (Test-Path $uninstaller) 'uninstaller exists'
  Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait
  foreach ($i in 1..60) { if (-not (Test-Path $exe)) { break }; Start-Sleep -Seconds 1 }
  Assert-That (-not (Test-Path $exe)) 'silent uninstall removes the app'
}
Write-Host 'All checks passed.'
$global:LASTEXITCODE = 0
