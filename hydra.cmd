@echo off
rem hydra -p "<goal>" - one AutoHydra run without the dashboard.
node "%~dp0autohydra-vm\platform\cli.mjs" %*
