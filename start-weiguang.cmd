@echo off
rem Double-click to start Weiguang on the desktop
cd /d "%~dp0"
start "" "node_modules\electron\dist\electron.exe" electron\main.cjs
