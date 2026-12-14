#!/bin/bash
# AI OS Kernel - Write to USB (Linux/macOS)
# Usage: sudo ./write-usb.sh /dev/sdX [image.img]

set -e

# Args: device [image] [--force] — --force may appear in any position
# after the device (it used to be checked only as $3, so omitting the
# image and passing --force as $2 made it look for an image named
# "--force"). Default image is where the builder actually puts it:
# output/ai-os-kernel.img (the old default, ./ai-os-kernel.img, never
# existed after a build).
DEVICE="$1"
IMAGE=""
FORCE=""
for arg in "${@:2}"; do
    if [ "$arg" = "--force" ]; then FORCE="--force"; else IMAGE="$arg"; fi
done
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="${IMAGE:-$SCRIPT_DIR/../output/ai-os-kernel.img}"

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
if [ -f "/sys/block/$DEV_NAME/removable" ] && [ "$(cat "/sys/block/$DEV_NAME/removable")" != "1" ] && [ "$FORCE" != "--force" ]; then
    echo "Error: $DEVICE does not look like a removable USB device."
    echo "If you are sure, re-run with --force."
    exit 1
fi
if findmnt -n -o TARGET "$DEVICE" 2>/dev/null | grep -qE '^/(home)?$'; then
    echo "Error: $DEVICE (or a partition on it) is mounted as a system filesystem."
    exit 1
fi

# Refuse a stick smaller than the image (dd would silently truncate).
if command -v blockdev >/dev/null 2>&1; then
    DEV_BYTES=$(blockdev --getsize64 "$DEVICE" 2>/dev/null || echo 0)
    IMG_BYTES=$(stat -c%s "$IMAGE" 2>/dev/null || stat -f%z "$IMAGE" 2>/dev/null || echo 0)
    if [ "$DEV_BYTES" -gt 0 ] && [ "$IMG_BYTES" -gt "$DEV_BYTES" ]; then
        echo "Error: image is $IMG_BYTES bytes but $DEVICE is only $DEV_BYTES bytes. Use a bigger USB stick."
        exit 1
    fi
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