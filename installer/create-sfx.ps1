$zipPath = "dist/AI-OS-Kernel-Installer-1.0.0-portable.zip"
$sfxPath = "dist/AI-OS-Kernel-Installer-1.0.0.exe"
$sfxModule = "C:\Program Files\7-Zip\7z.sfx"

if (-not (Test-Path $sfxModule)) {
    $sfxModule = "C:\Program Files (x86)\7-Zip\7z.sfx"
}

if (-not (Test-Path $sfxModule)) {
    Write-Error "7-Zip not found. Please install 7-Zip."
    exit 1
}

Write-Host "Creating SFX..."
& cmd /c "copy /b `"$sfxModule`" + `"$zipPath`" `"$sfxPath`""

if ($LASTEXITCODE -eq 0) {
    Write-Host "SFX created successfully: $sfxPath"
} else {
    Write-Error "Failed to create SFX"
    exit 1
}