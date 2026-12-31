@echo off
chcp 65001 >nul
title 轻账 · 本地服务 (勿关此窗口)
cd /d "%~dp0"

rem ============================================================
rem  轻账 · 本机部署启动器
rem  双击即可。窗口保持打开 = 服务在跑；关窗口 = 服务停止。
rem  下面几行是全部可调项，改完保存再双击。
rem ============================================================

set "PORT=8787"
set "HOST=0.0.0.0"

rem 允许哪些页面跨域访问这份数据。
rem 用本机地址打开记的账不需要跨域；只有从 GitHub Pages 那个线上站
rem 连回本机时才需要，所以要留 https://leansun.github.io。
set "ALLOWED_ORIGINS=https://leansun.github.io,https://wbapp-h8twhqhcyxbvgz2dyfhkvj.app.workbuddy.host"

rem 数据放哪。留空 = server\data（口令、密钥、state.json、备份都在里面）
set "LEDGER_DATA="

rem 想自己定口令就填这里；留空 = 首次运行自动生成并写入 password.txt
set "LEDGER_PASSWORD="

rem ===== 数据存在 GitHub 私有仓库（推荐，所有设备只需口令登录）=====
rem 在这里填一个有 bill-data 仓库 Contents 读写权限的 GitHub 令牌；
rem 令牌只留在本机这个脚本里，不会发给任何浏览器。
rem 留空 = 数据存在本机 server\data（不连仓库）。
set "GITHUB_TOKEN="
set "GH_OWNER=LeanSun"
set "GH_REPO=bill-data"
set "GH_BRANCH=main"

rem ===== 手机 / 外网访问开关 =====
rem 改成 1 = 额外开一条 Cloudflare 临时公网隧道，窗口里会打印一个
rem https://xxxx.trycloudflare.com 地址，手机 / 外网打开它就能记账，
rem 数据仍存你上面的 GitHub 私有仓库（或 server\data），不需要改路由器。
rem 首次使用会自动下载 cloudflared（约 40 MB）到 server\bin\，之后秒开。
rem 0 = 只在本机 / 同一 WiFi 局域网用（窗口里会显示局域网地址）。
set "TUNNEL=0"

rem ============================================================

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [x] 没找到 node。装一个 Node 18 以上版本再来：https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not "%LEDGER_DATA%"=="" set "LEDGER_DATA=%LEDGER_DATA%"
if not "%LEDGER_PASSWORD%"=="" set "LEDGER_PASSWORD=%LEDGER_PASSWORD%"

echo.
echo   轻账 · 本地服务
echo   站点   http://127.0.0.1:%PORT%
echo   手机   http://本机局域网IP:%PORT%  ^(见下面启动日志或 ipconfig^)
echo   口令   %~dp0server\data\password.txt
if defined GITHUB_TOKEN echo   数据   GitHub 私有仓库 %GH_OWNER%/%GH_REPO% ^(令牌只在本机^)
if not defined GITHUB_TOKEN echo   数据   本机 server\data
echo.
echo   关闭此窗口即停止服务。
echo.

rem 服务起来后自动打开浏览器（2 秒后，避免抢在监听前）
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:%PORT%/'"

if "%TUNNEL%"=="1" (
  echo   公网   开启 Cloudflare 临时隧道，地址见下方输出
  echo.
  node tools\serve-public.mjs
) else (
  node server\server.js
)

echo.
echo   服务已停止。按任意键关闭。
pause >nul
