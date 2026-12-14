$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$exe = Join-Path $env:LOCALAPPDATA 'Programs\autohydra-desktop\AutoHydra.exe'
if (-not (Test-Path $exe)) {
  throw "Installed app not found at $exe. Run build-desktop.cmd first."
}

$shell = New-Object -ComObject WScript.Shell
$shortcutPaths = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'AutoHydra.lnk'),
  (Join-Path $projectRoot 'AutoHydra.lnk')
)

foreach ($shortcutPath in $shortcutPaths) {
  $shortcut = $shell.CreateShortcut($shortcutPath)
  $shortcut.TargetPath = $exe
  $shortcut.Arguments = ''
  $shortcut.WorkingDirectory = Split-Path -Parent $exe
  $shortcut.IconLocation = "$exe,0"
  $shortcut.Description = 'AutoHydra'
  $shortcut.Save()
  Write-Output "Shortcut: $shortcutPath"
}
