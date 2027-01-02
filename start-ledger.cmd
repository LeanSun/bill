@echo off
chcp 65001 >nul
title Qingzhang ledger server
cd /d "%~dp0"

rem ============================================================
rem  Qingzhang ledger - local server launcher (double-click to run)
rem  Config lives in ledger.local.env (local only, never uploaded to GitHub).
rem  Keep this window open = server is running; close it = server stops.
rem ============================================================

call "%~dp0tools\find-node.cmd"
if errorlevel 1 (
  echo.
  echo  [x] Node.js 18+ not found.
  echo      Checked PATH, common install folders and the bundled copy.
  echo      Install it from https://nodejs.org then run this file again.
  echo.
  pause
  exit /b 1
)

"%QZ_NODE%" tools\start.mjs

echo.
echo  Server stopped. Press any key to close.
pause >nul
