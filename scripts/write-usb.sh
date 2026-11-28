#!/bin/bash
# AI OS Kernel - Write to USB (Linux/macOS)
# Usage: sudo ./write-usb.sh /dev/sdX [image.img]

set -e

IMAGE="${2:-ai-os-kernel.img}"
DEVICE="$1"

if [ -z "$DEVICE" ]; then
    echo "Usage: $0 /dev/sdX [image.img]"
    echo "Available disks:"
    lsblk -d -o NAME,SIZE,MODEL,TRAN
    exit 1
fi

if [ ! -f "$IMAGE" ]; then
    echo "Image not found: $IMAGE"
    echo "Run 'npm run build:usb' first to create it"
    exit 1
fi

echo "AI OS Kernel - USB Writer"
echo "========================="
echo "Device: $DEVICE"
echo "Image:  $IMAGE"
echo ""
echo "⚠️  THIS WILL ERASE ALL DATA ON $DEVICE"
read -p "Type 'YES' to continue: " confirm
if [ "$confirm" != "YES" ]; then
    echo "Cancelled."
    exit 0
fi

# Unmount any mounted partitions
for part in ${DEVICE}*; do
    umount "$part" 2>/dev/null || true
done

# Write image
echo "Writing image..."
sudo dd if="$IMAGE" of="$DEVICE" bs=4M status=progress conv=fsync

echo ""
echo "✅ Done! USB is ready to boot."
echo "Insert into target PC, boot from USB (F12/F2/Del for boot menu)."