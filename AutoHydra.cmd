@echo off
setlocal
set "APP=%~dp0autohydra-vm\desktop\dist\AutoHydra.exe"
if exist "%APP%" (
  start "" "%APP%"
  exit /b 0
)

echo No packaged build yet; starting the development version.
cd /d "%~dp0autohydra-vm\desktop"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing the AutoHydra desktop dependencies...
  call npm install
  if errorlevel 1 (
    echo.
    echo Install failed. Run "npm install" in autohydra-vm\desktop for details.
    pause
    exit /b 1
  )
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Preparing the Electron runtime...
  node -e "require('electron')"
  if errorlevel 1 (
    echo.
    echo Electron could not be prepared.
    pause
    exit /b 1
  )
)
start "" "node_modules\electron\dist\electron.exe" .
endlocal
