# AI OS Kernel - Write to USB (Run as Administrator)
param(
    [Parameter(Mandatory=$true)]
    [string]$Device,

    [string]$Image = "ai-os-kernel.img",

    [string]$Credentials = ""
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

Write-Warning "THIS WILL ERASE ALL DATA ON DISK $($disk.Number) ($($disk.FriendlyName))"
$confirm = Read-Host "Type 'YES' to continue"
if ($confirm -ne 'YES') {
    Write-Host "Cancelled."
    exit 0
}

# Unmount any mounted partitions
$disk | Get-Partition | Get-Volume | Where-Object { $_.DriveLetter } | ForEach-Object {
    Write-Host "Dismounting $($_.DriveLetter):"
    Dismount-DiskImage -ImagePath $Image -ErrorAction SilentlyContinue
}

Write-Host "Writing image to $($disk.DevicePath)..."
$bytes = [System.IO.File]::ReadAllBytes($Image)
$stream = [System.IO.File]::OpenWrite($disk.DevicePath)
$stream.Write($bytes, 0, $bytes.Length)
$stream.Close()

Write-Host "`n✅ Image written! USB is ready to boot." -ForegroundColor Green

# Handle credentials if provided
if ($Credentials -and (Test-Path $Credentials)) {
    Write-Host "Copying credentials to USB..."
    try {
        # Give Windows time to recognize the new partitions
        Start-Sleep -Seconds 3

        # Get the new volumes on the disk
        $volumes = $disk | Get-Partition | Get-Volume | Where-Object { $_.DriveLetter }
        if ($volumes) {
            $targetDrive = $volumes[0].DriveLetter + ':'
            $destPath = "$targetDrive\ai-os-credentials.json"
            Copy-Item $Credentials -Destination $destPath -Force
            Write-Host "Credentials copied to $destPath" -ForegroundColor Green
        }
    } catch {
        Write-Warning "Could not copy credentials to USB (will work on first boot): $_"
    }
}

Write-Host "`n✅ Done! USB is ready to boot." -ForegroundColor Green
Write-Host "Insert into target PC, boot from USB (F12/F2/Del for boot menu)."