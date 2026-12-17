@echo off
title ApiPilot

cd /d "%~dp0"

rem Some host processes (Electron-based editors / terminals) inject these two env vars.
rem They make electron run in pure Node mode and fail to start; clear them here.
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="

if not exist "node_modules\electron\dist\electron.exe" (
  echo [ApiPilot] dependencies missing, running npm install ...
  call npm install
  if errorlevel 1 (
    echo [ApiPilot] npm install failed, check network and retry.
    pause
    exit /b 1
  )
)

echo [ApiPilot] starting ...
start "" "node_modules\electron\dist\electron.exe" "%~dp0."
exit /b 0
