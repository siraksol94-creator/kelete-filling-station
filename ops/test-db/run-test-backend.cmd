@echo off
rem Runs the backend on the TEST database in <repo>\test-data (see make-test-db.js).
rem Started by START-KELETE-TEST.bat; close its window to stop it.
title Kelete TEST BACKEND (port 5303) - close to stop
set "ROOT=%~dp0..\.."
set "TD=%ROOT%\test-data"
set "DB_PATH=%TD%\kelete.db"
set "MASTER_DB_PATH=%TD%\master.db"
set "TENANTS_DIR=%TD%\tenants"
set "UPLOADS_DIR=%TD%\uploads"
set "CHAT_FILES_DIR=%TD%\chat-files"
set "KELETE_BACKUP_DIR=%TD%\backups"
set /p JWT_SECRET=<"%TD%\jwt-secret"
rem Nothing may reach the live VPS from test data.
set "VPS_URL=http://127.0.0.1:9"
set "CB_ACTIVATE_URL=http://127.0.0.1:9/activate"
set "KELETE_FUEL_SYNC=off"
set "PORT=5303"
echo.
echo   *** TEST DATABASE: %TD% ***
echo   Logins and barcodes: %TD%\LOGINS.txt
echo.
cd /d "%ROOT%\backend"
node server.js
