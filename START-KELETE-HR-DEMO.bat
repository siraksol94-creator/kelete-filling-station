@echo off
title Kelete - PAYROLL DEMO
cd /d "%~dp0"
echo ============================================
echo   Kelete - branch payroll and HQ approval
echo   DEMO DATA ONLY, your real data is untouched
echo ============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js is not installed. Get the LTS version from https://nodejs.org
  pause
  exit /b 1
)
if not exist "backend\node_modules\better-sqlite3\build\Release\better_sqlite3.node" (
  echo [X] Packages are not installed yet. Run START-KELETE.bat once first.
  pause
  exit /b 1
)
:check
node ops\hr-demo\free-port.js
set STATE=%errorlevel%
if "%STATE%"=="3" goto screens
if not "%STATE%"=="0" (
  echo.
  echo [!] Another Kelete server is still running. Close its black window
  echo     ^(leave the FRONTEND window open^), then press a key here.
  pause
  goto check
)
echo [1/2] Starting the demo server...
start "Kelete PAYROLL DEMO - close to stop" cmd /k "node ops\hr-demo\hr-demo.js"
:screens
node -e "require('http').get('http://localhost:3000',()=>process.exit(0)).on('error',()=>process.exit(1))"
if errorlevel 1 (
  echo [2/2] Starting the screens, about a minute the first time...
  start "Kelete FRONTEND (port 3000) - close to stop" cmd /k "cd /d "%~dp0frontend" && set BROWSER=none&& set REACT_APP_API_URL=/api&& npm start"
) else (
  echo [2/2] The screens are already running
)
node -e "const h=require('http');let n=0;const again=()=>{if(++n>240)process.exit(1);setTimeout(t,1000)};function t(){h.get('http://localhost:3000',()=>h.get('http://localhost:5303/api/health',()=>process.exit(0)).on('error',again)).on('error',again)}t()"
start "" http://lumumba.localhost:3000/hr
echo.
echo  Branch HR:    http://lumumba.localhost:3000   hr@test.local
echo  Head Office:  http://localhost:3000           hq@test.local
echo  Accounts:     http://localhost:3000           accounts@test.local
echo  HQ's own HR:  http://localhost:3000           hqhr@test.local
echo  Password for all four: Test1234!
echo.
echo  To start the demo data over: node ops\hr-demo\hr-demo.js --reset
echo.
pause
