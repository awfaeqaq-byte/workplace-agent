@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
call scripts\node.cmd scripts\local.mjs --assistant %*
if errorlevel 1 (
 pause
 exit /b 1
)
exit /b 0
