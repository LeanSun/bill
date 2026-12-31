@echo off
chcp 65001 >nul
title Qingzhang ledger server
cd /d "%~dp0"

rem ============================================================
rem  Qingzhang ledger - local server launcher (double-click to run)
rem  Config lives in ledger.local.env (local only, never uploaded to GitHub).
rem  Keep this window open = server is running; close it = server stops.
rem ============================================================

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [x] Node.js 18+ not found. Install from https://nodejs.org
  echo.
  pause
  exit /b 1
)

node tools\start.mjs

echo.
echo  Server stopped. Press any key to close.
pause >nul
