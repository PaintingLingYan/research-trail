@echo off
chcp 65001 >nul
setlocal
set "NODE=node"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
"%NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) < 22 ? 1 : 0)" >nul 2>&1
if errorlevel 1 goto need_node
"%NODE%" "%~dp0scripts\launch.mjs"
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%

:need_node
echo 未找到 Node.js 22 或更高版本。
echo 请下载 Windows 便携包，或从 https://nodejs.org/ 安装 Node.js 后重试。
pause
exit /b 1
