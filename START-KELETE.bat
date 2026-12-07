@echo off
title Kelete - Local Launcher
cd /d "%~dp0"

echo ============================================
echo   Kelete Filling Station - local launcher
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js is not installed. Get the LTS version from https://nodejs.org
  pause
  exit /b 1
)

rem ---- 1. Backend dependencies (first run only) ----
if not exist "backend\node_modules\better-sqlite3\build\Release\better_sqlite3.node" (
  echo [1/4] Installing backend packages - first run only, takes a minute...
  pushd backend
  call npm install --no-audit --no-fund
  call npm rebuild better-sqlite3 bcrypt --ignore-scripts=false
  popd
) else (
  echo [1/4] Backend packages OK
)

rem ---- 2. Frontend dependencies (first run only) ----
if not exist "frontend\node_modules\react-scripts" (
  echo [2/4] Installing frontend packages - first run only, takes a few minutes...
  pushd frontend
  call npm install --no-audit --no-fund
  popd
) else (
  echo [2/4] Frontend packages OK
)

rem ---- 3. Local settings file (created once, with random secrets) ----
if not exist "backend\.env" (
  echo [3/4] Creating backend\.env with random secrets...
  node -e "const c=require('crypto');require('fs').writeFileSync('backend/.env',['# Local development only - never commit this file.','PORT=5303','TENANT_PORT=5303','JWT_SECRET='+c.randomBytes(48).toString('hex'),'ADMIN_PASSWORD='+c.randomBytes(9).toString('base64url'),'# Keep this local copy away from the live VPS (keletezm.com)','VPS_URL=http://127.0.0.1:9','KELETE_FUEL_SYNC=off',''].join('\n'))"
) else (
  echo [3/4] backend\.env OK
)

rem ---- 4. Start both servers in their own windows ----
echo [4/4] Starting servers...
rem  0 = nothing running, 1 = the TEST backend (START-KELETE-TEST.bat), 2 = this normal one
node -e "require('http').get('http://localhost:5303/api/settings/business/public',r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>{let n='';try{n=JSON.parse(b).business_name}catch(e){};process.exit(n==='KELETE TEST DATA'?1:2)})}).on('error',()=>process.exit(0))"
set STATE=%errorlevel%
if "%STATE%"=="1" (
  echo.
  echo [X] The TEST backend is running. Close the "Kelete TEST BACKEND" window,
  echo     then run this again to get back to your real data.
  echo.
  pause
  exit /b 1
)
if "%STATE%"=="0" (
  start "Kelete BACKEND (port 5303) - close to stop" cmd /k "cd /d "%~dp0backend" && node server.js"
) else (
  echo       Backend already running - not starting another
)
node -e "require('http').get('http://localhost:3000',()=>process.exit(0)).on('error',()=>process.exit(1))"
if errorlevel 1 (
  start "Kelete FRONTEND (port 3000) - close to stop" cmd /k "cd /d "%~dp0frontend" && set BROWSER=none&& set REACT_APP_API_URL=/api&& npm start"
) else (
  echo       Frontend already running - not starting another
)

echo.
echo Waiting for the app to come up (the first start can take ~1 minute)...
node -e "const h=require('http');let n=0;(function t(){h.get('http://localhost:3000',r=>{process.exit(0)}).on('error',()=>{if(++n>180)process.exit(1);setTimeout(t,1000)})})()"

start "" http://localhost:3000
echo.
echo  App:      http://localhost:3000
echo  Backend:  http://localhost:5303/api/health
echo.
echo  To stop: close the two "Kelete" windows.
echo.
pause
