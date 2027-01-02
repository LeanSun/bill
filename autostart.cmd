@echo off
chcp 65001 >nul
title Qingzhang autostart setup
cd /d "%~dp0"

rem  Add / remove a Startup shortcut.
rem  Run this file to add; run "autostart.cmd uninstall" to remove.

call "%~dp0tools\find-node.cmd"
if errorlevel 1 (
  echo [x] Node.js 18+ not found. Install from https://nodejs.org
  echo.
  pause
  exit /b 1
)

"%QZ_NODE%" tools\autostart.mjs %*

echo.
pause
