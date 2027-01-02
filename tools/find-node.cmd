@echo off
rem ============================================================
rem  Qingzhang ledger - locate a usable Node.js (>= 18)
rem
rem  Double-clicked .cmd files only see the system PATH, so a node
rem  bundled with WorkBuddy (not on PATH) would be missed and the
rem  launcher would wrongly report "Node.js 18+ not found".
rem
rem  Output: sets QZ_NODE to the full path of node.exe (and puts its
rem  folder first on PATH so npm/npx/child "node" work too).
rem  Exits with errorlevel 1 when no suitable node is found.
rem  Keep this file pure ASCII + CRLF (cmd truncates multi-byte lines).
rem ============================================================

set "QZ_NODE="

rem 0) manual override (handy for testing / unusual installs)
if defined LEDGER_NODE call :try "%LEDGER_NODE%"

rem 1) node already on PATH
if not defined QZ_NODE for /f "delims=" %%I in ('where node 2^>nul') do if not defined QZ_NODE call :try "%%~I"

rem 2) usual install locations
if not defined QZ_NODE call :try "%ProgramFiles%\nodejs\node.exe"
if not defined QZ_NODE call :try "%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined QZ_NODE call :try "%APPDATA%\nvm\current\node.exe"
if not defined QZ_NODE call :try "%LOCALAPPDATA%\Volta\bin\node.exe"
if not defined QZ_NODE call :try "%USERPROFILE%\scoop\apps\nodejs\current\node.exe"
if not defined QZ_NODE call :try "%USERPROFILE%\scoop\apps\nodejs-lts\current\node.exe"

rem 3) node bundled with WorkBuddy (newest version folder first)
if not defined QZ_NODE for /f "delims=" %%D in ('dir /b /ad /o-n "%USERPROFILE%\.workbuddy\binaries\node\versions" 2^>nul') do if not defined QZ_NODE call :try "%USERPROFILE%\.workbuddy\binaries\node\versions\%%D\node.exe"

if not defined QZ_NODE exit /b 1

for %%I in ("%QZ_NODE%") do set "PATH=%%~dpI;%PATH%"
exit /b 0

:try
if defined QZ_NODE goto :eof
if not exist "%~1" goto :eof
"%~1" -e "process.exit(Number(process.versions.node.split('.')[0])>=18?0:1)" >nul 2>nul
if errorlevel 1 goto :eof
set "QZ_NODE=%~1"
goto :eof
