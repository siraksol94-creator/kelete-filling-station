@echo off
REM Rebuilds the TEST data with a full demo week (sales, pump shifts, cash
REM reports, HR) for showing the changes. Never touches the real data.
REM Close the "TEST BACKEND" window first, then run this, then START-KELETE-TEST.bat.
cd /d "%~dp0"
echo.
echo  1 = Fuel station demo (default)
echo  2 = Shop demo
set /p KIND=Which one? [1/2]:
if "%KIND%"=="2" (
  node ops\test-db\make-test-db.js --reset --demo --shop
) else (
  node ops\test-db\make-test-db.js --reset --demo
)
echo.
echo Done. Now run START-KELETE-TEST.bat and open http://shop.localhost:3000
pause
