@echo off
chcp 65001 >nul
setlocal
set "NODE=node"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
"%NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) < 22 ? 1 : 0)" >nul 2>&1
if errorlevel 1 goto need_node
"%NODE%" "%~dp0scripts\install-skill.mjs" %*
set "RESULT=%ERRORLEVEL%"
echo.
if "%RESULT%"=="0" (
  echo 安装完成！重开 AI 编程助手对话后即可使用 research-trail-sync 同步技能。
) else (
  echo 安装未完成，请查看上方提示信息。
)
pause
exit /b %RESULT%

:need_node
echo 未找到 Node.js 22 或更高版本。
echo 请下载 Windows 便携包，或从 https://nodejs.org/ 安装 Node.js 后重试。
pause
exit /b 1
