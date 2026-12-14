# AI OS Kernel - Write to USB (Run as Administrator)
# -Device accepts a drive letter (E: or E) or a disk number (2).
# The old version matched the argument against Get-Disk DevicePath
# (a \\.\PHYSICALDRIVE-style path), so the documented "-Device X:"
# could never find a disk. Default image is where the builder puts
# it: output\ai-os-kernel.img next to this script's folder.
# NOTE: balenaEtcher or Rufus (DD mode) is the recommended way to
# flash — see BOOT.md. This script is the no-extra-software fallback.
param(
    [Parameter(Mandatory=$true)]
    [string]$Device,

    [string]$Image = (Join-Path $PSScriptRoot "..\output\ai-os-kernel.img")
)

Write-Host "AI OS Kernel - USB Writer" -ForegroundColor Cyan
Write-Host "=============================" -ForegroundColor Cyan

if (-not (Test-Path $Image)) {
    Write-Error "Image not found: $Image"
    Write-Host "Run 'npm run build:usb' first to create it"
    exit 1
}

$disk = $null
if ($Device -match '^[A-Za-z]:?$') {
    $letter = $Device.TrimEnd(':').ToUpper()
    $partition = Get-Partition -DriveLetter $letter -ErrorAction SilentlyContinue
    if ($partition) { $disk = Get-Disk -Number $partition.DiskNumber }
} elseif ($Device -match '^\d+$') {
    $disk = Get-Disk -Number ([int]$Device) -ErrorAction SilentlyContinue
}
if (-not $disk) {
    Write-Error "Device not found: $Device (use a drive letter like E: or a disk number)"
    Write-Host "Available disks:" -ForegroundColor Yellow
    Get-Disk | Format-Table Number, FriendlyName, Size, BusType
    exit 1
}
$imageBytes = (Get-Item $Image).Length
if ($imageBytes -gt $disk.Size) {
    Write-Error "Image is $imageBytes bytes but disk $($disk.Number) is only $($disk.Size) bytes. Use a bigger USB stick."
    exit 1
}

if ($disk.IsBoot -or $disk.IsSystem) {
    Write-Error "Disk $($disk.Number) ($($disk.FriendlyName)) is a boot/system disk. Refusing to erase it."
    exit 1
}
if ($disk.BusType -ne 'USB' -and $disk.BusType -ne 'SD') {
    Write-Warning "Disk $($disk.Number) is on bus type $($disk.BusType), not USB/SD. Double-check this is really your USB stick."
    $confirmBus = Read-Host "Type 'YES' to continue anyway"
    if ($confirmBus -ne 'YES') { Write-Host "Cancelled."; exit 0 }
}

Write-Warning "THIS WILL ERASE ALL DATA ON DISK $($disk.Number) ($($disk.FriendlyName))"
$confirm = Read-Host "Type 'YES' to continue"
if ($confirm -ne 'YES') {
    Write-Host "Cancelled."
    exit 0
}

# Dismount the TARGET disk's volumes so the write is not blocked.
$disk | Get-Partition | ForEach-Object {
    try { Dismount-Volume -Partition $_ -ErrorAction SilentlyContinue } catch {}
}

# Stream the image in 4 MB chunks instead of loading the whole
# ~2 GB image into RAM with ReadAllBytes.
Write-Host "Writing image to $($disk.DevicePath)..."
$inStream = [System.IO.File]::OpenRead((Resolve-Path $Image).Path)
$outStream = [System.IO.File]::OpenWrite($disk.DevicePath)
try {
    $buffer = New-Object byte[] (4MB)
    while (($read = $inStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $outStream.Write($buffer, 0, $read)
    }
    $outStream.Flush()
} finally {
    $inStream.Close()
    $outStream.Close()
}

Write-Host "`n✅ Done! USB is ready to boot." -ForegroundColor Green
Write-Host "Insert into target PC, boot from USB (F12/F2/Del for boot menu)."