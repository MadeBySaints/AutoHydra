@echo off
setlocal
cd /d "%~dp0autohydra-vm\desktop"
echo Building the AutoHydra desktop app...
call npm run dist
if errorlevel 1 (
  echo.
  echo Build failed.
  exit /b 1
)
set "VERSION="
for /f %%v in ('node -p "require('./package.json').version"') do set "VERSION=%%v"
if not defined VERSION (
  echo.
  echo The build succeeded, but the version could not be read from package.json.
  exit /b 1
)
echo Installing AutoHydra %VERSION% ^(a running copy is closed first^)...
start "" /wait "%CD%\dist\AutoHydra-Setup-%VERSION%.exe" /S
if errorlevel 1 (
  echo.
  echo The build succeeded, but the installer failed.
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0autohydra-vm\desktop\make-shortcut.ps1"
if errorlevel 1 (
  echo.
  echo The build succeeded, but the shortcut could not be created.
  exit /b 1
)
echo.
echo Built and installed AutoHydra %VERSION%.
endlocal
