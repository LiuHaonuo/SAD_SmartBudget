@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules\express\package.json (
  call npm.cmd ci --no-audit --no-fund
  if errorlevel 1 goto failed
)
if not exist node_modules\.cache\build-temp mkdir node_modules\.cache\build-temp
set "TEMP=%CD%\node_modules\.cache\build-temp"
set "TMP=%TEMP%"
if not exist client\dist\index.html (
  call npm.cmd run build
  if errorlevel 1 goto failed
)
set "PORT=3001"
echo SmartBudget - http://127.0.0.1:3001/
call npm.cmd start
if not errorlevel 1 exit /b 0
:failed
pause
exit /b 1
