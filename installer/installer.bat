@echo off
setlocal

:: AI OS Kernel Installer - Auto-run script
:: This script extracts and runs the AI OS Kernel Installer GUI

set "SCRIPT_DIR=%~dp0"
set "ZIP_FILE=%SCRIPT_DIR%AI-OS-Kernel-Installer-1.0.0-portable.zip"
set "EXTRACT_DIR=%SCRIPT_DIR%extracted_installer"

if not exist "%ZIP_FILE%" (
    echo Error: ZIP file not found: %ZIP_FILE%
    echo Please run build-portable.bat first to create the installer.
    pause
    exit /b 1
)

echo Extracting AI OS Kernel Installer...
powershell -Command "Expand-Archive -Path '%ZIP_FILE%' -DestinationPath '%EXTRACT_DIR%' -Force"

if errorlevel 1 (
    echo Failed to extract the installer.
    pause
    exit /b 1
)

echo.
echo Starting AI OS Kernel Installer GUI...
echo.

"%EXTRACT_DIR%\AI-OS-Kernel-Installer.exe"

:: Cleanup after installer closes
if exist "%EXTRACT_DIR%" (
    rmdir /s /q "%EXTRACT_DIR%"
)

endlocal