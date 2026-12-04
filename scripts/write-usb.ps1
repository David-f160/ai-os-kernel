# AI OS Kernel - Write to USB (Run as Administrator)
param(
    [Parameter(Mandatory=$true)]
    [string]$Device,

    [string]$Image = "ai-os-kernel.img"
)

Write-Host "AI OS Kernel - USB Writer" -ForegroundColor Cyan
Write-Host "=============================" -ForegroundColor Cyan

if (-not (Test-Path $Image)) {
    Write-Error "Image not found: $Image"
    Write-Host "Run 'npm run build:usb' first to create it"
    exit 1
}

$disk = Get-Disk | Where-Object { $_.DevicePath -like "*$Device*" }
if (-not $disk) {
    Write-Error "Device not found: $Device"
    Write-Host "Available disks:" -ForegroundColor Yellow
    Get-Disk | Format-Table Number, FriendlyName, Size, DevicePath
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