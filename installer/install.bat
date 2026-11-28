@echo off
:: AI OS Kernel Installer - Auto-run script
:: This script extracts and runs the AI OS Kernel Installer GUI

setlocal enabledelayedexpansion

set "SCRIPT_DIR=%~dp0"
set "ZIP_FILE=%SCRIPT_DIR%AI-OS-Kernel-Installer-1.0.0-portable.zip"
set "EXE_FILE=%SCRIPT_DIR%AI-OS-Kernel-Installer-1.0.0.exe"
set "EXTRACT_DIR=%SCRIPT_DIR%temp_extract"

:: Check if EXE exists (preferred method)
if exist "%EXE_FILE%" (
    echo Starting AI OS Kernel Installer GUI...
    echo.
    "%EXE_FILE%"
    goto :end
)

:: Check if ZIP exists (alternative)
if exist "%ZIP_FILE%" (
    echo Extracting AI OS Kernel Installer...
    powershell -Command "Expand-Archive -Path '%ZIP_FILE%' -DestinationPath '%EXTRACT_DIR%' -Force" >nul

    if exist "%EXTRACT_DIR%\AI-OS-Kernel-Installer.exe" (
        echo.
        echo Starting AI OS Kernel Installer GUI...
        echo.
        "%EXTRACT_DIR%\AI-OS-Kernel-Installer.exe"
    )

    timeout /t 3 /nobreak >nul
    if exist "%EXTRACT_DIR%" rmdir /s /q "%EXTRACT_DIR%"
    goto :end
)

echo Error: Installer files not found.
echo Please run build-portable.bat first to create the installer.
echo.
echo Available files:
dir /b "%SCRIPT_DIR%*" 2>nul
pause
exit /b 1

:end
echo.
echo Installation complete.
pause