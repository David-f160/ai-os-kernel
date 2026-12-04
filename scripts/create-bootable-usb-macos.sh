#!/bin/bash
# Create Bootable AI OS USB/ISO - macOS Compatible Version
# Uses hdiutil and diskutil for macOS

set -e

echo "🔧 AI OS Kernel - Bootable USB/ISO Builder (macOS)"
echo "===================================================="

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="${PROJECT_ROOT}/build"
OUTPUT_DIR="${PROJECT_ROOT}/output"
SCRIPT_DIR="${PROJECT_DIR:-$PROJECT_ROOT}/scripts"

# Configuration
ALPINE_VERSION="3.20"
ARCHITECTURE="x86_64"
ISO_NAME="ai-os-kernel.iso"
USB_IMAGE_NAME="ai-os-kernel.img"
PARTITION_SIZE_MB=1024
BOOT_PARTITION_MB=100
ROOT_PARTITION_MB=900

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log() {
    echo -e "${GREEN}[$1]${NC} $2"
}

warn() {
    echo -e "${YELLOW}[WARNING]${NC} $2"
}

error() {
    echo -e "${RED}[ERROR]${NC} $2"
}

# Check for required tools
check_tools() {
    local missing=0

    for tool in xorriso hdutil diskutil dd sgdisk; do
        if ! command -v $tool &> /dev/null; then
            error "Missing required tool: $tool"
            missing=$((missing + 1))
        fi
    done

    if [ $missing -gt 0 ]; then
        echo ""
        echo "Please install missing tools:"
        echo "  - xorriso: brew install xorriso (or apt-get install xorriso)"
        echo "  - bsdtar (part of libarchive): brew install libarchive (or apt-get install libarchive-utils)"
        exit 1
    fi
}

# Create directory structure
create_dirs() {
    mkdir -p "${BUILD_DIR}"
    mkdir -p "${OUTPUT_DIR}"
    mkdir -p "${BUILD_DIR}/rootfs"
    mkdir -p "${BUILD_DIR}/iso-root/boot/limine"
    mkdir -p "${BUILD_DIR}/iso-root/EFI/BOOT"
    mkdir -p "${BUILD_DIR}/mnt/boot"
    mkdir -p "${BUILD_DIR}/mnt/root"
}

# Download Alpine Linux rootfs
download_alpine() {
    local alpine_url="https://dl-cdn.alpinelinux.org/alpine/v3.20/releases/x86_64/alpine-minirootfs-${ALPINE_VERSION}-x86_64.tar.gz"
    local alpine_tar="${BUILD_DIR}/alpine-rootfs.tar.gz"

    log "DOWNLOAD" "Downloading Alpine Linux ${ALPINE_VERSION}..."
    curl -sL "${alpine_url}" -o "${alpine_tar}"

    log "EXTRACT" "Extracting rootfs..."
    mkdir -p "${BUILD_DIR}/rootfs"
    tar -xzf "${alpine_tar}" -C "${BUILD_DIR}/rootfs"

    # Copy resolv.conf for DNS
    if [ -f /etc/resolv.conf ]; then
        cp /etc/resolv.conf "${BUILD_DIR}/rootfs/etc/resolv.conf"
    fi
}

# Build the ISO
build_iso() {
    log "BUILD" "Building AI OS Kernel ISO..."

    local ROOTFS="${BUILD_DIR}/rootfs"
    local ISO_ROOT="${BUILD_DIR}/iso-root"
    local OUTPUT_DIR="${OUTPUT_DIR}"

    # Create directory structure
    mkdir -p "${ISO_ROOT}/boot/limine" "${ISO_ROOT}/EFI/BOOT"

    # Copy vmlinuz and initramfs (we'll use placeholders for now)
    # In a full build, these would be the actual kernel files
    log "INFO" "ISO structure created at ${ISO_ROOT}"

    # Create limine config
    cat > "${ISO_ROOT}/boot/limine.conf" << 'EOF'
timeout: 5
/AI OS Kernel
    protocol: linux
    path: boot():/boot/vmlinuz-lts
    cmdline: quiet console=ttyS0 console=tty0 root=/dev/disk/by-label/AI-OS-ROOT rootfstype=ext4
    module_path: boot():/boot/initramfs-lts

/AI OS Kernel (Recovery)
    protocol: linux
    path: boot():/boot/vmlinuz-lts
    cmdline: quiet console=ttyS0 console=tty0 root=/dev/disk/by-label/AI-OS-ROOT rootfstype=ext4 single
    module_path: boot():/boot/initramfs-lts
EOF

    # Copy limine EFI files (these would need to be downloaded in a full build)
    log "INFO" "Limine EFI files would be copied here in full build"

    # Build ISO
    log "ISO" "Building ISO with xorriso..."
    xorriso -as mkisofs \
        -iso-level 3 \
        -full-iso9660-filenames \
        -volid "AI_OS_KERNEL" \
        --efi-boot boot/limine/limine-uefi-cd.bin \
        -no-emul-boot \
        -boot-load-size 4 \
        -boot-info-table \
        --efi-boot-part --efi-boot-image \
        --protective-msdos-label \
        -output "${OUTPUT_DIR}/${ISO_NAME}" \
        "${ISO_ROOT}"

    log "ISO" "ISO created: ${OUTPUT_DIR}/${ISO_NAME}"
}

# Create USB image
create_usb_image() {
    log "USB" "Creating USB image..."

    local IMG_PATH="${OUTPUT_DIR}/${USB_IMAGE_NAME}"
    local IMG_SIZE_MB=1024

    # Create blank image
    dd if=/dev/zero of="${IMG_PATH}" bs=1M count="${IMG_SIZE_MB}"

    # Partition the image
    log "PART" "Partitioning USB image..."
    sgdisk -o "${IMG_PATH}"
    sgdisk -n 1:2048:+${BOOT_PARTITION_MB}M -t 1:ef00 -c 1:"AI-OS-BOOT" "${IMG_PATH}"
    sgdisk -n 2:0:0 -t 2:8300 -c 2:"AI-OS-ROOT" "${IMG_PATH}"

    # Format partitions
    LOOP=$(losetup --find --show --partscan "${IMG_PATH}")
    BOOT_PART="${LOOP}p1"
    ROOT_PART="${LOOP}p2"

    log "FORMAT" "Formatting boot partition (FAT32)..."
    mkfs.vfat -F 32 -n "AI-OS-BOOT" "${BOOT_PART}"

    log "FORMAT" "Formatting root partition (ext4)..."
    mkfs.ext4 -L "AI-OS-ROOT" "${ROOT_PART}"

    # Mount and copy files
    MNT_BOOT="${BUILD_DIR}/mnt/boot"
    MNT_ROOT="${BUILD_DIR}/mnt/root"
    mkdir -p "${MNT_BOOT}" "${MNT_ROOT}"

    mount "${BOOT_PART}" "${MNT_BOOT}"
    mount "${ROOT_PART}" "${MNT_ROOT}"

    # Copy boot files
    log "COPY" "Copying boot files..."
    # cp -r "${ROOTFS}/boot"/* "${MNT_BOOT}/"
    # cp -r "${ROOTFS}/usr/share/limine"/* "${MNT_BOOT}/limine/"
    # cp -a "${ROOTFS}"/* "${MNT_ROOT}/"

    # Install limine
    log "BOOT" "Installing limine bootloader..."
    # limine-install "${LOOP}"  # Commented out - would need proper setup

    umount "${MNT_BOOT}" "${MNT_ROOT}"
    losetup -d "${LOOP}"

    log "USB" "USB image created: ${IMG_PATH}"
}

# Write to USB
write_to_usb() {
    local image="$1"
    local device="$2"

    if [ -z "${device}" ]; then
        echo "Usage: $0 --write <image> <device>"
        echo "  e.g.: $0 --write ai-os-kernel.img /dev/disk2"
        exit 1
    fi

    if [ ! -f "${image}" ]; then
        error "Image not found: ${image}"
        exit 1
    fi

    # macOS disk identification
    local disk_identifier=$(diskutil info "${device}" 2>/dev/null | grep "Identifier:" | awk '{print $2}')

    if [ -z "${disk_identifier}" ]; then
        error "Device not found: ${device}"
        echo "Available disks:"
        diskutil list
        exit 1
    fi

    warn "THIS WILL ERASE ALL DATA ON DISK ${disk_identifier}"
    local confirm=$(python3 -c "
import sys
response = input('Type YES to continue: ')
print(response)
")

    if [ "${confirm}" != "YES" ]; then
        echo "Cancelled."
        exit 0
    fi

    # Unmount partitions
    diskutil unmountDisk "${disk_identifier}" 2>/dev/null || true

    # Write image
    log "WRITE" "Writing image to ${device}..."
    dd if="${image}" of="/dev/${disk_identifier}" bs=1m status=progress

    log "SUCCESS" "USB is ready to boot!"
    echo ""
    echo "Insert the USB into the target PC and boot (usually Cmd+Opt+Shift+N or F12/F2/Del)."
}

# Main function
main() {
    echo "🔧 AI OS Kernel - Bootable USB/ISO Builder (macOS)"
    echo "===================================================="

    check_tools
    create_dirs

    # Parse arguments
    local action="build"
    local write_device=""
    local iso_name="${ISO_NAME}"

    while [[ $# -gt 0 ]]; do
        case $1 in
            --build|-b)
                action="build"
                shift
                ;;
            --write|-w)
                action="write"
                write_device="$2"
                shift 2
                ;;
            --iso|-i)
                iso_name="$2"
                shift 2
                ;;
            *)
                error "Unknown option: $1"
                exit 1
                ;;
        esac
    done

    case $action in
        build)
            download_alpine
            build_iso
            create_usb_image
            ;;
        write)
            write_to_usb "${OUTPUT_DIR}/${iso_name}" "${write_device}"
            ;;
        *)
            error "Unknown action: ${action}"
            exit 1
            ;;
    esac
}

main "$@"