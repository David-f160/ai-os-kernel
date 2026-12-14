#!/bin/bash
# Legacy entry point — delegates to the one maintained builder
# (scripts/build-bootable-simple.js, `npm run build:usb`). This file
# used to contain a second, stale copy of the whole build that could
# not produce a booting image; see BOOT.md.
set -e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
echo "Legacy alias — running scripts/build-bootable-simple.js"
exec node "$ROOT/scripts/build-bootable-simple.js" "$@"
