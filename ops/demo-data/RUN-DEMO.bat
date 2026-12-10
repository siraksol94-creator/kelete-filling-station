@echo off
REM Kelete with two weeks of DEMO data — for trying the app on this PC only.
REM   ops\demo-data\RUN-DEMO.bat fuel    the filling station (Kelete Lumumba Road)
REM   ops\demo-data\RUN-DEMO.bat shop    the grocery shop    (Kelete Mini Mart)
REM   ops\demo-data\RUN-DEMO.bat hq      Head Office, with both as its branches
REM Run it from the project folder. It never touches any other database.
REM Sign in: admin@kelete.test / Kelete2026!
setlocal
cd /d "%~dp0..\.."
set KIND=%1
if "%KIND%"=="" set KIND=fuel
if not "%KIND%"=="fuel" if not "%KIND%"=="shop" if not "%KIND%"=="hq" (
  echo Use: RUN-DEMO.bat fuel   or   RUN-DEMO.bat shop   or   RUN-DEMO.bat hq
  exit /b 1
)
set NEED=demo-data\%KIND%.db
if "%KIND%"=="hq" set NEED=demo-data\hq\hq.db
if not exist "%NEED%" (
  echo Making the demo data first ^(about a minute^)...
  call node ops\demo-data\make-demo-data.js
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
echo Starting the %KIND% demo. Close all its windows to stop.
if "%KIND%"=="hq" (
  start "Kelete DEMO HQ SERVER" cmd /k "cd backend && set TENANT_PORT=5304&& set DB_PATH=%CD%\demo-data\hq\hq.db&& set MASTER_DB_PATH=%CD%\demo-data\hq\master.db&& set TENANTS_DIR=%CD%\demo-data\hq\tenants&& set UPLOADS_DIR=%CD%\demo-data\hq\uploads&& node server-tenant.js"
  start "Kelete DEMO HQ LINK" cmd /k "node ops\demo-data\hq-proxy.js 5303 5304"
  set SIDE=hq
) else (
  start "Kelete DEMO BACKEND (%KIND%)" cmd /k "cd backend && set PORT=5303&& set DB_PATH=%CD%\demo-data\%KIND%.db&& set UPLOADS_DIR=%CD%\demo-data\%KIND%-files\uploads&& npm start"
  set SIDE=branch
)
timeout /t 6 >nul
start "Kelete DEMO SCREENS" cmd /k "cd frontend && set REACT_APP_KELETE_DEMO=%SIDE%&& npm start"
echo.
echo  Browser: http://localhost:3000   Sign in: admin@kelete.test / Kelete2026!
echo  Staff (same password): manager@kelete.test, john@ / mary@ / peter@ / ruth@kelete.test (fuel)
echo                         esther@ / moses@kelete.test (shop)
echo  HQ: use "View" at the top to open Lumumba Road or the Mini Mart.
echo  To make the data again: node ops\demo-data\make-demo-data.js --replace
echo.
pause
