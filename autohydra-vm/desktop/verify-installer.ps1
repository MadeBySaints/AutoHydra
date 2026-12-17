<#
  Checks a packaged AutoHydra end to end: the payload holds what it must and nothing private,
  the app starts without Node on PATH, the window loads the dashboard, and the local APIs
  refuse callers that have no token.

    verify-installer.ps1 -AppDir dist\win-unpacked              # an unpacked build, installs nothing
    verify-installer.ps1 -Installer dist\AutoHydra-Setup-x.exe  # CI only: installs and uninstalls
    verify-installer.ps1 -Installer <new> -UpgradeFrom <old>    # CI only: installs <old>, uses it,
                                                                # then installs <new> over it

  The app runs with its own user data folder, on its own ports, with Docker autostart off.
#>
param(
  [string]$AppDir,
  [string]$Installer,
  [string]$UpgradeFrom,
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
function Install-App([string]$Path) {
  $setup = Start-Process -FilePath (Resolve-Path $Path) -ArgumentList '/S' -Wait -PassThru
  Assert-That ($setup.ExitCode -eq 0) "silent per-user install of $(Split-Path $Path -Leaf) exits 0"
}
function Stop-App($Process) {
  if ($Process -and -not $Process.HasExited) {
    & "$env:SystemRoot\System32\taskkill.exe" /PID $Process.Id /T /F | Out-Null
    $Process.WaitForExit(15000) | Out-Null
  }
}
function Hide-App {
  $script:app.Refresh()
  Assert-That ($script:app.CloseMainWindow()) 'asked the app window to close'
  Assert-That (-not $script:app.WaitForExit(5000)) 'closing the window left the app running in the tray'
}
function Start-App {
  $overrides = @{
    PLATFORM_PORT = "$PlatformPort"; VM_API_PORT = "$VmPort"; VM_API_URL = "http://127.0.0.1:$VmPort"
    VM_CONTAINER = 'autohydra-verify-absent'; PLATFORM_AUTOSTART_DOCKER = '0'; PLATFORM_NO_VM = '1'
    PATH = "$env:SystemRoot\System32;$env:SystemRoot"
  }
  $saved = @{}
  foreach ($key in $overrides.Keys) { $saved[$key] = [Environment]::GetEnvironmentVariable($key) }
  $log = Join-Path $userData 'logs\app.log'
  if (Test-Path $log) { Remove-Item $log -Force }
  try {
    foreach ($key in $overrides.Keys) { [Environment]::SetEnvironmentVariable($key, $overrides[$key]) }
    Assert-That (-not (Get-Command node -ErrorAction SilentlyContinue)) 'Node is not on the PATH the app gets'
    $script:app = Start-Process -FilePath $exe -ArgumentList "--user-data-dir=`"$userData`"" -WorkingDirectory $WorkDir -PassThru
  }
  finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
  }
  $loaded = $false
  foreach ($i in 1..90) {
    if ((Test-Path $log) -and (Select-String -Path $log -Pattern 'dashboard loaded' -Quiet)) { $loaded = $true; break }
    if ($script:app.HasExited) { break }
    Start-Sleep -Seconds 1
  }
  if (-not $loaded -and (Test-Path (Split-Path $log))) {
    Get-ChildItem (Split-Path $log) | ForEach-Object { Write-Host "---- $($_.Name)"; Get-Content $_.FullName -Tail 40 }
  }
  Assert-That $loaded 'the app window loaded the dashboard'
}

if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force }
$userData = (New-Item -ItemType Directory -Force (Join-Path $WorkDir 'user-data')).FullName
$app = $null
$base = "http://127.0.0.1:$PlatformPort"
$vm = "http://127.0.0.1:$VmPort"

try {
  if ($Installer) {
    # A per-user NSIS install replaces any copy with the same appId, so keep this off real machines.
    if ($env:CI -ne 'true') { throw '-Installer is for CI. Locally, use -AppDir with an unpacked build.' }
    $AppDir = Join-Path $env:LOCALAPPDATA 'Programs\autohydra-desktop'
    $exe = Join-Path $AppDir 'AutoHydra.exe'
    if ($UpgradeFrom) {
      Install-App $UpgradeFrom
      $oldVersion = (Get-Item $exe).VersionInfo.ProductVersion
      Start-App
      $body = @{ name = 'upgrade-canary'; goal = 'created by the older version' } | ConvertTo-Json
      $made = Invoke-WebRequest -Uri "$base/api/tasks" -Method Post -Body $body -ContentType 'application/json' -SkipHttpErrorCheck
      Assert-That ($made.StatusCode -lt 300) "$oldVersion saved a task"
      # Left running on purpose: most people will run the new installer with the app open.
      Install-App $Installer
      Assert-That ($app.WaitForExit(30000)) 'the installer closed the running older app'
      $newVersion = (Get-Item $exe).VersionInfo.ProductVersion
      Assert-That ($newVersion -ne $oldVersion) "upgraded in place from $oldVersion to $newVersion"
      $app = $null
    }
    else {
      Install-App $Installer
    }
  }
  $AppDir = (Resolve-Path $AppDir).Path
  $exe = Join-Path $AppDir 'AutoHydra.exe'
  $res = Join-Path $AppDir 'resources'
  Assert-That (Test-Path $exe) "AutoHydra.exe exists in $AppDir"

  foreach ($file in 'app.asar', 'icon.ico', 'platform\server.mjs', 'platform\ui.html', 'platform\request-guard.mjs',
                    'platform\local-auth.mjs', 'platform\node_modules\pg\package.json', 'server\server.mjs',
                    'mcp\server.mjs', 'Dockerfile', '.dockerignore', 'entrypoint.sh', 'start-viewer.sh') {
    Assert-That (Test-Path (Join-Path $res $file)) "payload has $file"
  }
  $private = Get-ChildItem $res -Recurse -Force | Where-Object {
    $_.Name -match '^(\.env(\..*)?|secrets\.json|connections\.enc|vault\.key.*|platform\.json|local-auth\.json|.*\.token|.*\.log)$' -or
    $_.FullName -match '\\platform\\(data|workspaces)(\\|$)'
  }
  Assert-That (-not $private) "payload has no .env, keys, tokens, store, logs or data folder $($private.FullName -join ', ')"
  foreach ($sh in 'entrypoint.sh', 'start-viewer.sh') {
    Assert-That (-not ([IO.File]::ReadAllText((Join-Path $res $sh)).Contains("`r"))) "$sh has LF line endings"
  }

  Start-App
  $data = Join-Path $userData 'data'
  Assert-That (Test-Path $data) 'app data went to the isolated folder'
  if ($UpgradeFrom) {
    Assert-That (Select-String -Path (Join-Path $data 'platform.json') -Pattern 'upgrade-canary' -Quiet) 'the task saved by the older version is still there'
  }

  $cli = @{ 'x-autohydra-token' = (Get-Content (Join-Path $data 'cli.token') -Raw).Trim() }
  $client = @{ 'x-autohydra-token' = (Get-Content (Join-Path $data 'vm-client.token') -Raw).Trim() }
  Assert-That ((Get-StatusCode "$base/") -eq 401) 'dashboard refuses a caller with no token'
  Assert-That ((Get-StatusCode "$base/api/state") -eq 401) 'platform API refuses a caller with no token'
  Assert-That ((Get-StatusCode "$base/api/state" @{ 'x-autohydra-token' = 'wrong' }) -eq 401) 'platform API refuses a wrong token'
  Assert-That ((Get-StatusCode "$vm/health") -eq 401) 'VM control API refuses a caller with no token'
  Assert-That ((Get-StatusCode "$vm/") -eq 401) 'VM viewer page refuses a caller with no token'
  Assert-That ((Get-StatusCode "$base/api/state" $cli) -eq 200) 'the hydra CLI token works'
  Assert-That ((Get-StatusCode "$base/api/scripts" $cli) -eq 403) 'the hydra CLI token is limited to CLI routes'
  Assert-That ((Get-StatusCode "$vm/health" $client) -eq 200) 'the MCP client token works'
  Assert-That ((Get-StatusCode "$vm/" $client) -eq 403) 'the MCP client token cannot open the viewer page'
  Assert-That ((Get-StatusCode "$base/api/state" ($cli + @{ Origin = 'https://example.com' })) -eq 403) 'a foreign Origin is refused even with a token'
  Assert-That (-not (Test-Path (Join-Path $data 'local-auth.json'))) 'launch tokens are not written to disk'

  # Closing the window only hides the app; --quit is how a script ends it.
  Hide-App
  Assert-That ((Get-StatusCode "$base/api/state" $cli) -eq 200) 'the platform keeps answering while the app is in the tray'
  Start-Process -FilePath $exe -ArgumentList "--user-data-dir=`"$userData`"", '--quit' -WorkingDirectory $WorkDir
  Assert-That ($app.WaitForExit(30000)) 'AutoHydra.exe --quit quits the app from the tray'
  Assert-That (Select-String -Path (Join-Path $userData 'logs\app.log') -Pattern 'quitting; stopping services' -Quiet) '--quit stopped the services'

  if ($Installer) {
    Start-App
    Hide-App
    Install-App $Installer
    Assert-That ($app.WaitForExit(30000)) 'the installer closed the app sitting in the tray'
    Start-App
    Hide-App
  }

  if ($Installer) {
    # Still sitting in the tray: the uninstaller has to close it itself.
    $uninstaller = Join-Path $AppDir 'Uninstall AutoHydra.exe'
    Assert-That (Test-Path $uninstaller) 'uninstaller exists'
    Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait
    foreach ($i in 1..60) { if (-not (Test-Path $exe)) { break }; Start-Sleep -Seconds 1 }
    Assert-That (-not (Test-Path $exe)) 'silent uninstall removes the app'
    Assert-That ($app.WaitForExit(30000)) 'the uninstaller closed the app sitting in the tray'
  }
}
finally {
  Stop-App $app
}

Write-Host 'All checks passed.'
$global:LASTEXITCODE = 0
