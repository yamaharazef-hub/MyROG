@echo off
rem ===================================================================
rem  Manual test helper — same thing the Rainmeter skin's ▶ buttons do:
rem     launch-game.bat <gameId>
rem  Prints the API response so you can verify the launch worked.
rem ===================================================================
curl -s -X POST "http://localhost:8383/api/games/%~1/launch"
echo.