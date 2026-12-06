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
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0autohydra-vm\desktop\make-shortcut.ps1"
if errorlevel 1 (
  echo.
  echo The build succeeded, but the shortcut could not be created.
  exit /b 1
)
echo.
echo Built: %CD%\dist\AutoHydra.exe
endlocal
