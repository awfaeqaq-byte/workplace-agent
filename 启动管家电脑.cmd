@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
call scripts\node.cmd scripts\local.mjs --computer %*
if errorlevel 1 (
 pause
 exit /b 1
)
exit /b 0
