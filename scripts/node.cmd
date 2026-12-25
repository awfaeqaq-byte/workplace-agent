@echo off
setlocal
cd /d "%~dp0.."
set "NEXUS_NODE=node.exe"
if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "NEXUS_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if exist "%~dp0..\.runtime\node.exe" set "NEXUS_NODE=%~dp0..\.runtime\node.exe"
"%NEXUS_NODE%" -e "let [a,b]=process.versions.node.split('.').map(Number);process.exit(a>24||a===24&&b>=2?0:1)" >nul 2>&1
if errorlevel 1 (
 echo This folder needs Node.js 24.2 or later. Use the complete Windows package.
 exit /b 1
)
"%NEXUS_NODE%" %*
exit /b %errorlevel%
