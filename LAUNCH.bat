@echo off
title AI OS Kernel Launcher
color 0A

echo.
echo  🤖 AI OS Kernel - Starting...
echo ================================
echo.

cd /d "%~dp0"

echo 🔍 Checking dependencies...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo ❌ Node.js not found! Please install Node.js first.
    pause
    exit /b 1
)

echo 📦 Checking npm packages...
if not exist "node_modules" (
    echo Installing dependencies...
    npm install
)

echo.
echo 🚀 Starting AI OS Kernel...
start "" http://localhost:3001/src/ui/dashboard.html
npm start

pause