@echo off
title Kelete - TEST launcher
cd /d "%~dp0"

echo ============================================
echo   Kelete - TEST DATABASE (not your real data)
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

rem ---- 1. Build the test database the first time ----
if not exist "test-data\kelete.db" (
  echo [1/3] Building the test database...
  node ops\test-db\make-test-db.js
  if errorlevel 1 ( pause & exit /b 1 )
) else (
  echo [1/3] Test database found. To start it over: node ops\test-db\make-test-db.js --reset
)

rem ---- 2. Backend on the test data (the normal one must be closed) ----
rem  0 = nothing running, 1 = the TEST backend, 2 = the NORMAL backend
node -e "require('http').get('http://localhost:5303/api/settings/business/public',r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>{let n='';try{n=JSON.parse(b).business_name}catch(e){};process.exit(n==='KELETE TEST DATA'?1:2)})}).on('error',()=>process.exit(0))"
set STATE=%errorlevel%
if "%STATE%"=="2" (
  echo.
  echo [X] Your NORMAL Kelete backend is running. Close the "Kelete BACKEND" window,
  echo     then run this again. The two cannot run at the same time.
  echo.
  pause
  exit /b 1
)
if "%STATE%"=="1" (
  echo [2/3] Test backend already running
) else (
  echo [2/3] Starting the test backend...
  start "Kelete TEST BACKEND" cmd /k "%~dp0ops\test-db\run-test-backend.cmd"
)

rem ---- 3. Frontend (shared with the normal app) ----
node -e "require('http').get('http://localhost:3000',()=>process.exit(0)).on('error',()=>process.exit(1))"
if errorlevel 1 (
  echo [3/3] Starting the frontend...
  start "Kelete FRONTEND (port 3000) - close to stop" cmd /k "cd /d "%~dp0frontend" && set BROWSER=none&& set REACT_APP_API_URL=/api&& npm start"
) else (
  echo [3/3] Frontend already running
)

echo.
echo Waiting for the app (the first start can take ~1 minute)...
node -e "const h=require('http');let n=0;(function t(){h.get('http://localhost:3000',r=>{h.get('http://localhost:5303/api/health',()=>process.exit(0)).on('error',()=>{if(++n>180)process.exit(1);setTimeout(t,1000)})}).on('error',()=>{if(++n>180)process.exit(1);setTimeout(t,1000)})})()"

rem shop.localhost reaches this computer like localhost, but the app treats it
rem as a branch, not head office, so the till behaves as it does in a branch.
start "" http://shop.localhost:3000
echo.
type "test-data\LOGINS.txt"
echo.
echo  When done: close the "Kelete TEST BACKEND" window.
echo  Your real data is untouched; START-KELETE.bat goes back to it.
echo.
pause
