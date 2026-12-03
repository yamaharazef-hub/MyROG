@echo off
rem === MyROG Launcher — start server + open kiosk window ===
cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo [MyROG] Node.js was not found on PATH.
  echo Install it from https://nodejs.org ^(LTS^) and run this file again.
  pause
  exit /b 1
)

rem start the server hidden
start "MyROG Server" /min cmd /c "node server.js"

rem wait for the server to come up
:waitloop
ping -n 2 127.0.0.1 >nul
curl -s -o nul http://localhost:8383/api/health
if errorlevel 1 goto waitloop

rem open an app-style (chromeless) window — Edge on ROG Ally
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" (
  start "" "%EDGE%" --app=http://localhost:8383 --window-size=1280,800
) else (
  start "" http://localhost:8383
)
exit /b 0
