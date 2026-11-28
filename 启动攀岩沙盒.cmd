@echo off
setlocal
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js is required to run this sandbox.
  pause
  exit /b 1
)
node "%~dp0server.js" --port=0 --open
if errorlevel 1 pause
