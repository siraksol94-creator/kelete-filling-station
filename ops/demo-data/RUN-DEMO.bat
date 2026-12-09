@echo off
REM Kelete with two weeks of DEMO data — for trying the app on this PC only.
REM   ops\demo-data\RUN-DEMO.bat fuel    the filling station (Kelete Lumumba Road)
REM   ops\demo-data\RUN-DEMO.bat shop    the grocery shop    (Kelete Mini Mart)
REM Run it from the project folder. It never touches any other database.
REM Sign in: admin@kelete.test / Kelete2026!
setlocal
cd /d "%~dp0..\.."
set KIND=%1
if "%KIND%"=="" set KIND=fuel
if not "%KIND%"=="fuel" if not "%KIND%"=="shop" (
  echo Use: RUN-DEMO.bat fuel   or   RUN-DEMO.bat shop
  exit /b 1
)
if not exist "demo-data\%KIND%.db" (
  echo Making the demo data first ^(about a minute^)...
  call node ops\demo-data\make-demo-data.js
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
echo Starting the %KIND% demo. Close both windows to stop.
start "Kelete DEMO BACKEND (%KIND%)" cmd /k "cd backend && set PORT=5303&& set DB_PATH=%CD%\demo-data\%KIND%.db&& set UPLOADS_DIR=%CD%\demo-data\%KIND%-files\uploads&& npm start"
timeout /t 6 >nul
start "Kelete DEMO SCREENS" cmd /k "cd frontend && npm start"
echo.
echo  Browser: http://localhost:3000   Sign in: admin@kelete.test / Kelete2026!
echo  Staff (same password): manager@kelete.test, john@ / mary@ / peter@ / ruth@kelete.test (fuel)
echo                         esther@ / moses@kelete.test (shop)
echo  To make the data again: node ops\demo-data\make-demo-data.js --replace
echo.
pause
