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
# Safety checks: refuse anything that is not a block device, refuse
# the disk the system booted from, and refuse non-removable disks
# unless --force is given. The old script's only protection was the
# YES prompt — a typo like /dev/sda could wipe the system disk.
if [ ! -b "$DEVICE" ]; then
    echo "Error: $DEVICE is not a block device."
    exit 1
fi
ROOT_DEV=$(findmnt -n -o SOURCE / 2>/dev/null | sed 's/[0-9]*$//')
if [ -n "$ROOT_DEV" ] && [ "$(readlink -f "$DEVICE")" = "$(readlink -f "$ROOT_DEV")" ]; then
    echo "Error: $DEVICE is the disk this system booted from. Refusing to erase it."
    exit 1
fi
DEV_NAME=$(basename "$(readlink -f "$DEVICE")")
if [ -f "/sys/block/$DEV_NAME/removable" ] && [ "$(cat "/sys/block/$DEV_NAME/removable")" != "1" ] && [ "$3" != "--force" ]; then
    echo "Error: $DEVICE does not look like a removable USB device."
    echo "If you are sure, re-run with --force as the third argument."
    exit 1
fi
if findmnt -n -o TARGET "$DEVICE" 2>/dev/null | grep -qE '^/(home)?$'; then
    echo "Error: $DEVICE (or a partition on it) is mounted as a system filesystem."
    exit 1
fi

echo "⚠️  THIS WILL ERASE ALL DATA ON $DEVICE"
read -p "Type 'YES' to continue: " confirm
if [ "$confirm" != "YES" ]; then
    echo "Cancelled."
    exit 0
fi

# Unmount any mounted partitions
for part in "${DEVICE}"*; do
    umount "$part" 2>/dev/null || true
done

# Write image
echo "Writing image..."
sudo dd if="$IMAGE" of="$DEVICE" bs=4M status=progress conv=fsync

echo ""
echo "✅ Done! USB is ready to boot."
echo "Insert into target PC, boot from USB (F12/F2/Del for boot menu)."