@echo off
title ApiPilot Mock Server

cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="

echo [Mock] starting on port 8899
echo [Mock] account admin / password 123456, token TTL 60s
echo [Mock] close this window to stop
echo.
node mock-server.js
pause
