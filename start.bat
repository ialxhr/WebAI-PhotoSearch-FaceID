@echo off
cd /d "%~dp0"
where npm >nul 2>nul || (echo Install Node.js LTS from https://nodejs.org and run this file again & pause & exit /b 1)
if not exist node_modules\.package-lock.json call npm install || (pause & exit /b 1)
call download-models.bat || (echo Model download failed, run start.bat again & pause & exit /b 1)
call npx vite --open
pause
