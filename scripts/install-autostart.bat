@echo off
rem === Install MyROG Launcher to run at Windows startup ===
set "TARGET=%~dp0start-launcher.bat"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LNK=%STARTUP%\MyROG Launcher.lnk"
if not exist "%TARGET%" (
  echo [MyROG] start-launcher.bat not found next to this script.
  pause
  exit /b 1
)
powershell -NoProfile -Command "$ws=New-Object -ComObject WScript.Shell; $sc=$ws.CreateShortcut(%LNK%); $sc.TargetPath=%TARGET%; $sc.WindowStyle=7; $sc.Description=MyROG Launcher; $sc.Save()"
if errorlevel 1 (
  echo [MyROG] Failed to create the startup shortcut.
) else (
  echo [MyROG] Installed: %LNK%
  echo The launcher will start (minimized + kiosk window) every time you sign in.
)
echo.
pause
