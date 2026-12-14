# AI OS Boot System — build it, flash it, boot it

AI OS can boot for real from a USB stick, like an actual OS: the image
is Alpine Linux + the Limine bootloader + Node.js + this app, with the
app auto-starting as a service at boot. This page is the honest
version of what that means, what was verified, and what is not done.

**What you get when it boots:** a text console on the PC itself (tty1
auto-logs in as root — see the warning below) that first prints a
**welcome banner**: the dashboard address with this PC's actual LAN
IP (e.g. `http://192.168.1.42:3000/`), whether the AI backend is
Demo (mock), local, or cloud, how to add a free API key, the
trusted-network warning, and how to shut down (`poweroff`). Run
`ai-os-welcome` any time to see it again. There is **no graphical
desktop on the booted image yet** — the dashboard is a web page you
open from another device (phone/laptop) on the same network. Real
hardware has **not** been tested by us — only in QEMU (below). Only
you can test it on your actual PC.

## Boot image secrets (read this first)

Every image the builder creates generates **fresh random**
`AI_OS_MASTER_KEY` / `AI_OS_ENCRYPTION_KEY` values at build time,
stored root-only at `/etc/ai-os/secrets.env` inside the image. There
is **no hard-coded default key or password** anywhere in the image,
and no real API keys are baked in — you add your own keys after
booting, through the dashboard's API Keys panel.

- The console root password is **random per image**: printed once at
  the end of the build and saved (mode 0600) to
  `output/ai-os-kernel.root-password.txt` next to the image. That
  file is gitignored — never commit or share it.
- **tty1 auto-logs in as root with no password prompt.** That is a
  deliberate convenience for a first boot on your own machine, and it
  means anyone with physical access to the booted PC is root. On
  first boot run `passwd` to set your own password, and remove the
  `-n -l /bin/sh` flags from the tty1 line in `/etc/inittab` to get a
  normal login prompt before using it on a network you don't trust.
  Note `sshd` is also enabled; the random root password is what
  protects it until you change it. (The tty1 line now runs
  `/usr/local/bin/ai-os-console`, which prints the welcome banner
  and then starts the shell; removing the `-n -l ...` flags still
  gives a normal login prompt, and `ai-os-welcome` still works
  after you log in.)
- To rotate the app secrets on a booted system: edit
  `/etc/ai-os/secrets.env` as root, restart the `ai-os-kernel`
  service, and re-add any API keys (keys encrypted under the old
  master key cannot be decrypted).

## Verified boot (QEMU)

The ISO and USB image were built with `npm run build:usb` and booted
in QEMU on 2026-12-04, and re-built and re-booted on 2026-12-14
(BIOS and UEFI — see the build notes in the repo history):

- Limine menu → Linux (Alpine LTS kernel) → OpenRC → `ai-os-kernel`
  service starts → `GET /api/health` returns `{"status":"healthy",...}`
  and the dashboard is served at `http://<ip>:3000/`.
- Without Ollama or a cloud key configured, AI answers are **mock
  replies, labelled as mock** in the dashboard/API. For real answers,
  add a free cloud key in the API Keys panel, or point `OLLAMA_HOST`
  at a machine running Ollama with a model pulled.
- First boot in a VM takes a minute or two. The USB image needs a
  **2 GB or larger stick** (the image itself is about 2 GB; the exact
  size is printed at the end of your build).
- Boot with **Secure Boot off** (the kernel is not signed), in either
  BIOS or UEFI mode. Both are in the image.

That QEMU verification is real, but it is not the same as your PC:
real WiFi cards, GPUs, and firmware quirks are untested. If it
doesn't boot on your hardware, that is new information, not a
surprise the docs hid from you.

## David: exact steps on Windows

### 1. Build the image (needs WSL2)

One-time setup if you don't have WSL2: PowerShell as Administrator →
`wsl --install` → restart → open Ubuntu once and create your Linux
user.

Then, in the project folder on Windows:

```powershell
npm run build:usb:windows
```

That installs the build tools inside WSL2 (it will ask for your WSL
sudo password), then runs the same builder Linux uses. It downloads
Alpine Linux and packages, so give it several minutes and an internet
connection. When it finishes you will have, in the project's
`output\` folder:

| File | What it is |
|---|---|
| `ai-os-kernel.img` | Raw USB disk image, ~2 GB — **this is what you flash** |
| `ai-os-kernel.iso` | Bootable ISO, ~1.4 GB — for VirtualBox/VMware/QEMU or DVD |
| `ai-os-kernel.root-password.txt` | This image's random root password — keep it private |

The exact sizes are printed at the end of the build. If the build
fails, the error says which tool is missing; on Ubuntu/WSL2 the fix
is `sudo apt-get install -y xorriso gdisk dosfstools e2fsprogs mtools gcc make openssl nodejs npm`.

On Linux/macOS the build is just `npm run build:usb` (needs root for
the chroot mounts: `sudo npm run build:usb` if it complains).

### 2. Flash it to a USB stick — ⚠️ the stick gets wiped

Use a stick you don't need the contents of: **everything on it is
erased**, and afterwards Windows will say the stick needs formatting
(don't — it now contains Linux partitions Windows can't read).

**balenaEtcher (easiest):** install from balena.io/etcher → *Flash
from file* → pick `output\ai-os-kernel.img` → *Select target* → pick
your USB stick (double-check the size/name so it's not another
drive) → *Flash*. Ignore any Windows "format this drive" popups.

**Rufus:** install from rufus.ie → Device: your USB stick → Boot
selection: `output\ai-os-kernel.img` → when Rufus asks, choose
**DD Image mode** (not ISO mode) → START → OK to the wipe warning.

Fallback without extra software, PowerShell as Administrator, with
your stick's actual drive letter (check in File Explorer first):

```powershell
.\scripts\write-usb.ps1 -Device E:
```

It refuses boot/system disks and asks you to type `YES`. On
Linux/macOS: `sudo ./scripts/write-usb.sh /dev/sdX` (replace `sdX`
with your stick — `lsblk` shows which; it refuses the disk you
booted from and non-removable disks).

### 3. Boot your PC from it

1. Plug the stick in, restart, and open the boot menu (often F12,
   F11, F8, or Esc — it flashes on screen at startup; on many ASUS
   boards it's F8).
2. Pick the USB stick (the UEFI entry if both are listed).
3. If it goes straight to Windows or errors about Secure Boot, enter
   BIOS setup (often Del or F2), turn **Secure Boot off**, and try
   again. Your Windows install is not touched — AI OS runs entirely
   from the stick, and removing the stick and rebooting returns you
   to Windows exactly as before.
4. Expect: Limine menu (5-second countdown) → Linux boot text →
   OpenRC service lines → the AI OS welcome banner on tty1 (with
   the dashboard address) → a root shell prompt (auto-login, no
   password). Give it a minute or two on first boot; the banner
   waits briefly for the network/service so the address it prints
   is the real one.

### 4. Reach the dashboard

The dashboard is at **`http://<the-PC's-IP>:3000/`** from another
device on the same network (phone or laptop browser). The welcome
banner on the booted console prints that address for you; run
`ai-os-welcome` to see it again (it also re-checks the AI backend
state). Manual checks still work:

```sh
ip addr        # look for inet 192.168.x.x on eth0 / wlan0
curl http://localhost:3000/api/health   # confirms the service is up
```

The service binds all interfaces on the booted image (that is how
you reach the dashboard from your phone), and first-run key
endpoints are open until you set an API key — so first boot only on
your home network, and set the key and root password promptly.
Wired ethernet should come up by DHCP automatically. WiFi joining
from the console is **not verified on real hardware** — NetworkManager
and iwd are in the image, but if WiFi doesn't connect, plug in a
cable for the first test and treat WiFi as an open item. Then, on
first boot: run `passwd`, and add your API key in the dashboard's
API Keys panel if you want real (non-mock) AI answers.

Changes you make on the USB image (password, keys, layout) persist
on the stick. The ISO is different: it boots with a temporary overlay,
so changes are **lost on reboot** — the ISO is for trying it in a VM.

## Known limits (honest list)

- **Real hardware untested by us.** QEMU BIOS + UEFI boot is verified;
  your PC's firmware, WiFi card, and GPU are not. Secure Boot must be
  off.
- **No desktop/GUI on the booted image.** Console (with the welcome
  banner) + web dashboard only. The dashboard needs another
  device's browser (or `curl`). A kiosk browser on the booted PC
  was assessed and deliberately not added yet: even a lightweight
  stack (Xorg/Wayland + a browser such as Chromium/Firefox, or a
  WebKit shell) adds hundreds of MB to the image, needs GPU/display
  drivers that vary per PC, and a modern browser engine is one of
  the heaviest things you can run on a weak PC — the opposite of
  this OS's "must not lag weak PCs" rule — while the dashboard
  itself is a ~76 KB page (served gzipped, ~17 KB) that a phone
  already in your pocket renders for free. It also could not be
  verified on real display hardware from our build VM, so shipping
  it would mean shipping an untested boot path. Revisit when it can
  be tested on real hardware and kept optional/lightweight.
- **AI answers are mock** until you add a cloud API key or run Ollama
  somewhere reachable. No keys are included in the image.
- **tty1 root auto-login + sshd enabled** (see secrets section).
  Change the password on first boot; don't leave it on an untrusted
  network as-is.
- **WiFi on real hardware unverified**; wired DHCP is the tested path
  (in QEMU). The dashboard's WiFi widget does not join networks for
  you on the booted image yet.
- The image is ~2 GB and does not auto-expand to fill a bigger stick;
  the extra space is unused for now.
- This is Alpine Linux + Node + this app — a real bootable system,
  but not a from-scratch kernel, and not a Windows replacement. It
  doesn't install to your hard drive; it runs from the stick.

## How the build works (short version)

One builder: `scripts/build-bootable-simple.js` (`npm run build:usb`;
on Windows `npm run build:usb:windows` runs it inside WSL2). The
other `create-bootable-usb*` / `build-usb.js` files are thin aliases
that delegate to it — there used to be several drifting copies of the
build, and the copies are how unbootable images happened.

1. Downloads Alpine 3.20 minirootfs + Limine 12.11.3 (cached in
   `downloads/`, size-checked so a truncated download is re-fetched).
2. Installs packages into the rootfs from the build host with
   apk-tools-static: OpenRC + alpine-base, Node.js (Alpine's musl
   build — the nodejs.org tarball cannot run on musl), linux-lts,
   firmware, NetworkManager/iwd, sshd.
3. Copies `src/` + `configs/default.json` only (never your
   `configs/keys.enc`, master key, layout, or panels) to
   `/opt/ai-os-kernel`, installs production deps, generates the
   per-image secrets and random root password, writes the OpenRC
   service (no `need net` — the app binds all interfaces and works
   offline with the mock backend) and runlevel links, and installs
   the first-boot welcome banner (`src/boot/ai-os-welcome.sh` →
   `/usr/local/bin/ai-os-welcome`, run on tty1 via `ai-os-console`
   before the auto-login shell, plus a static `/etc/motd` pointer
   for ssh/other ttys).
4. Builds the initramfs (with the overlay module the ISO needs).
5. ISO: full rootfs on the ISO (label `AI_OS_KERNEL`), booted with
   `overlaytmpfs=yes` for a writable temporary overlay; Limine BIOS +
   UEFI El Torito entries via xorriso.
6. USB image: GPT with 100 MB FAT32 ESP (`AI-OS-BOOT`, Limine +
   kernel + initramfs under `/boot/`, `EFI/BOOT/BOOTX64.EFI`), ext4
   root (`AI-OS-ROOT`), and a BIOS boot partition for Limine's BIOS
   install. Built loop-free (mtools + `mkfs.ext4 -d`) when loop
   devices aren't available, e.g. in containers/WSL2.
7. Verifies both outputs exist and are plausibly sized before
   printing BUILD COMPLETE, then prints the root password once.

Partition layout of the USB image:

```
GPT:  [BIOS boot 1MB] [ESP 100MB FAT32 AI-OS-BOOT] [ext4 root AI-OS-ROOT]
```

## Troubleshooting

- **Black screen / straight to Windows:** Secure Boot off; pick the
  USB entry in the boot menu; try the other entry (UEFI vs legacy)
  if both appear.
- **Limine menu but kernel panic about root:** the stick may not have
  flashed fully — re-flash with Etcher/Rufus DD mode and verify.
- **Boots to a shell but dashboard unreachable:** on the console,
  `curl http://localhost:3000/api/health`. If that works, it's
  networking: check `ip addr` has a 192.168.x.x address, use wired
  ethernet, and make sure your phone/laptop is on the same network.
  If curl fails, `rc-service ai-os-kernel status` and
  `rc-service ai-os-kernel restart`.
- **Forgot the root password:** it's in
  `output/ai-os-kernel.root-password.txt` from the build — but tty1
  auto-logs in anyway, so you can just run `passwd` there.
- **Windows wants to format the stick:** expected; click Cancel.
  To reclaim the stick later, reformat it in Windows Disk Management
  (delete the partitions, create a new volume).

## Test in a VM first (optional)

```bash
# ISO, BIOS
qemu-system-x86_64 -cdrom output/ai-os-kernel.iso -m 2G -netdev user,id=n0,hostfwd=tcp::3000-:3000 -device e1000,netdev=n0
# USB image, BIOS (persistent)
qemu-system-x86_64 -drive file=output/ai-os-kernel.img,format=raw -m 2G -netdev user,id=n0,hostfwd=tcp::3000-:3000 -device e1000,netdev=n0
```

Then open http://localhost:3000/ on the host. UEFI needs OVMF
firmware (`-bios /usr/share/OVMF/OVMF_CODE_4M.fd` on Ubuntu).
