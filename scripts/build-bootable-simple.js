#!/usr/bin/env node
/**
 * Simple Bootable Media Builder for AI OS Kernel
 * Downloads a pre-built minimal Linux and injects AI OS
 * Works on Linux/macOS/WSL2 - creates bootable ISO/USB
 */

import { mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync, rmSync, statSync, chmodSync } from 'fs';
import { randomBytes } from 'crypto';
import { join, resolve, dirname } from 'path';
import { execSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import https from 'https';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const BUILD_DIR = join(PROJECT_ROOT, 'build');
// Downloads are cached here (NOT in build/) so cleanBuild() never wipes
// them and a build does not re-download ~500 MB every time.
const DOWNLOADS_DIR = join(PROJECT_ROOT, 'downloads');
const OUTPUT_DIR = join(PROJECT_ROOT, 'output');
// Root password for the built image: generated fresh per image in
// main() (24 random hex chars) and used by configureSystem(). There
// used to be a hard-coded default here — it was public, so every
// image built from this repo shared the same root password.
let BUILD_ROOT_PASSWORD = null;
// Minimum plausible sizes (bytes) for a cached download. The repo once
// shipped a 0-byte build/limine.tar.gz, so existence alone is not proof
// a download is good — anything smaller is deleted and re-downloaded.
const MIN_DOWNLOAD_BYTES = {
  'alpine-rootfs.tar.gz': 2 * 1024 * 1024,
  'limine.tar.gz': 500 * 1024,
};

const CONFIG = {
  // Use Alpine Linux as base (small, secure, perfect for appliances)
  alpineVersion: '3.20.0',
  architecture: 'x86_64',

  // Output
  isoName: 'ai-os-kernel.iso',
  usbImageName: 'ai-os-kernel.img',

  // URLs
  alpineUrl: 'https://dl-cdn.alpinelinux.org/alpine/v3.20/releases/x86_64/alpine-minirootfs-3.20.0-x86_64.tar.gz',
  // Node.js now comes from Alpine's own nodejs package (20.15.1,
  // musl-native) — see prepareRootfs. The old nodejs.org tarball
  // was a glibc build that cannot run on musl: it failed at load
  // with "fcntl64: symbol not found" even with gcompat installed.
  // Limine 12.11.3 (verified 2026-12-04). The old v8.0.1 asset URL
  // 404s — that asset no longer exists. Binary releases are now
  // limine-binary.tar.gz; the host tool must be built with `make`.
  limineVersion: '12.11.3',
  limineUrl: 'https://github.com/limine-bootloader/limine/releases/download/v12.11.3/limine-binary.tar.gz',
};

function runCommand(cmd, options = {}) {
  console.log(`  $ ${cmd}`);
  try {
    const result = execSync(cmd, {
      cwd: PROJECT_ROOT,
      stdio: options.silent ? 'ignore' : 'inherit',
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 100,
      ...options
    });
    return result;
  } catch (error) {
    console.error(`  ✗ Command failed: ${cmd}`);
    if (!options.ignoreErrors) throw error;
    return error.stdout || error.message;
  }
}

async function downloadFile(url, outputPath, description, redirectsLeft = 5) {
  console.log(`  📥 Downloading ${description}...`);
  const { createWriteStream, unlink } = await import('fs');
  return new Promise((resolve, reject) => {
    const file = createWriteStream(outputPath);
    https.get(url, (response) => {
      // GitHub release downloads redirect (302) to object storage;
      // follow them instead of failing on a non-200.
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        if (redirectsLeft <= 0) { file.close(); reject(new Error('Too many redirects')); return; }
        file.close();
        downloadFile(response.headers.location, outputPath, description, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        file.close();
        reject(new Error(`HTTP ${response.statusCode} for ${url}`));
        return;
      }
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        console.log(`  ✅ Downloaded ${description}`);
        resolve();
      });
    }).on('error', (err) => {
      unlink(outputPath, () => {});
      reject(err);
    });
  });
}

async function ensureDir(dir) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

async function cleanBuild() {
  console.log('\n🧹 Cleaning previous build...');
  // Only clean generated work/output dirs. downloads/ is a cache and is
  // deliberately preserved (see DOWNLOADS_DIR above).
  for (const dir of [join(BUILD_DIR, 'rootfs'), join(BUILD_DIR, 'iso-root'), join(BUILD_DIR, 'mnt'), join(BUILD_DIR, 'node'), join(BUILD_DIR, 'limine'), OUTPUT_DIR]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    await ensureDir(dir);
  }
  await ensureDir(DOWNLOADS_DIR);
  await ensureDir(BUILD_DIR);
}

// apk-tools-static lets us install Alpine packages into the rootfs
// from the BUILD host, without any chroot networking or mounts. The
// chroot path needs DNS + a proxy + /dev inside the chroot, which
// restricted containers (and some CI sandboxes) do not have. We
// resolve the exact version from the v3.20 APKINDEX so a future
// Alpine point release does not 404 a pinned filename.
async function downloadApkStatic() {
  const indexPath = join(DOWNLOADS_DIR, 'APKINDEX.tar.gz');
  await downloadFile('https://dl-cdn.alpinelinux.org/alpine/v3.20/main/x86_64/APKINDEX.tar.gz', indexPath, 'Alpine package index');
  const index = execSync(`tar -xzf "${indexPath}" -O APKINDEX`, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  const match = index.match(/P:apk-tools-static\nV:([^\n]+)/);
  if (!match) throw new Error('Could not find apk-tools-static version in APKINDEX');
  const version = match[1].trim();
  const apkPath = join(DOWNLOADS_DIR, 'apk-tools-static.apk');
  const url = `https://dl-cdn.alpinelinux.org/alpine/v3.20/main/x86_64/apk-tools-static-${version}.apk`;
  await downloadFile(url, apkPath, `apk-tools-static ${version}`);
  const apkDir = join(BUILD_DIR, 'apk-tools-static');
  await ensureDir(apkDir);
  await runCommand(`tar -xzf "${apkPath}" -C "${apkDir}"`);
  const apkBin = join(apkDir, 'sbin', 'apk.static');
  if (!existsSync(apkBin)) throw new Error('apk-tools-static did not contain sbin/apk.static');
  return apkBin;
}

async function downloadDependencies() {
  console.log('\n📦 Downloading dependencies...');

  const downloads = [
    { url: CONFIG.alpineUrl, path: join(DOWNLOADS_DIR, 'alpine-rootfs.tar.gz'), name: 'Alpine Linux rootfs' },
    { url: CONFIG.limineUrl, path: join(DOWNLOADS_DIR, 'limine.tar.gz'), name: 'Limine bootloader' },
  ];

  const apkBin = await downloadApkStatic();

  for (const dl of downloads) {
    const minBytes = MIN_DOWNLOAD_BYTES[dl.path.split('/').pop()] || 0;
    if (existsSync(dl.path)) {
      const size = statSync(dl.path).size;
      if (size >= minBytes) {
        console.log(`  ✅ ${dl.name} already cached (${(size / 1024 / 1024).toFixed(1)} MB)`);
        continue;
      }
      console.log(`  ⚠️  Cached ${dl.name} is only ${size} bytes (expected >= ${minBytes}) — re-downloading`);
      rmSync(dl.path, { force: true });
    }
    await downloadFile(dl.url, dl.path, dl.name);
    const size = statSync(dl.path).size;
    if (size < minBytes) {
      throw new Error(`Downloaded ${dl.name} is only ${size} bytes — download is corrupt or incomplete, aborting`);
    }
  }
  return apkBin;
}

async function extractRootfs() {
  console.log('\n📂 Extracting Alpine rootfs...');
  const rootfsDir = join(BUILD_DIR, 'rootfs');
  await ensureDir(rootfsDir);

  await runCommand(`tar --no-same-owner -xzf "${join(DOWNLOADS_DIR, 'alpine-rootfs.tar.gz')}" -C "${rootfsDir}"`);
}

async function installLimine() {
  console.log('\n🔧 Installing Limine bootloader...');
  const limineDir = join(BUILD_DIR, 'limine');
  await ensureDir(limineDir);

  // limine-binary.tar.gz contains a limine-binary/ prefix; strip it.
  await runCommand(`tar --no-same-owner -xzf "${join(DOWNLOADS_DIR, 'limine.tar.gz')}" -C "${limineDir}" --strip-components=1`);
  // The host tool ships as source (limine.c + Makefile) — build it.
  // Needs gcc/make on the build machine (checked at build start).
  await runCommand(`make -C "${limineDir}" limine`);
  if (!existsSync(join(limineDir, 'limine'))) {
    throw new Error('Failed to build the Limine host tool (make did not produce a `limine` binary)');
  }
  console.log('  ✅ Limine host tool built');
}

async function prepareRootfs(apkBin) {
  console.log('\n⚙️  Preparing rootfs...');
  const rootfs = join(BUILD_DIR, 'rootfs');

  // Copy resolv.conf for DNS
  try {
    const resolvConf = readFileSync('/etc/resolv.conf', 'utf8');
    writeFileSync(join(rootfs, 'etc', 'resolv.conf'), resolvConf);
  } catch {
    writeFileSync(join(rootfs, 'etc', 'resolv.conf'), 'nameserver 8.8.8.8\nnameserver 1.1.1.1\n');
  }

  // Install Alpine packages (run in chroot)
  console.log('  📦 Installing Alpine packages...');
  const packages = [
    // Init system — without these, /sbin/init is just busybox init,
    // /etc/init.d does not exist, and NO service (including
    // ai-os-kernel) ever starts: the machine boots to a bare root
    // shell on tty1 and port 3000 stays silent. The old list never
    // installed them; the minirootfs tarball alone does not include
    // OpenRC. alpine-base brings the standard boot service scripts
    // (devfs, dmesg, mdev, hwdrivers, modloop, modules, sysctl,
    // hostname, bootmisc, syslog, firstboot, mount-ro, killprocs,
    // savecache); openrc brings /sbin/init, /sbin/rc-status and the
    // rc framework the ai-os-kernel service file needs.
    'openrc',
    'alpine-base',
    // Node.js runtime, musl-native from Alpine (20.15.1 — same
    // major as the app was developed against). Do NOT use the
    // nodejs.org tarball here: it is a glibc build and cannot run
    // on Alpine's musl — it fails at load with "fcntl64: symbol
    // not found" even with gcompat installed.
    'nodejs',
    'linux-lts',
    'linux-firmware',
    // WiFi firmware split packages as named in Alpine 3.20 (the old
    // -atheros/-broadcom/-realtek names do not exist and made apk fail).
    'linux-firmware-ath10k',
    'linux-firmware-ath11k',
    'linux-firmware-brcm',
    'linux-firmware-rtlwifi',
    'linux-firmware-rtw88',
    'linux-firmware-rtw89',
    'linux-firmware-intel',
    'iwd',
    'wpa_supplicant',
    'networkmanager',
    'openssh',
    'sudo',
    'util-linux',
    'e2fsprogs',
    'dosfstools',
    'parted',
    'sgdisk',
    'grub-efi',
    'grub-bios',
    'efibootmgr',
    'bash',
    'curl',
    'ca-certificates',
  ];

  // Install packages from the BUILD host with apk-tools-static
  // (--root). The old code ran `apk` inside a chroot, which needs DNS,
  // proxy env vars and /dev inside the chroot — none of which exist in
  // restricted containers, so the install always failed there with
  // "no such package" / "temporary error". Host-side apk uses the
  // build machine's working network and the rootfs's own Alpine
  // signing keys (etc/apk/keys), so signatures are still verified.
  await ensureDir(join(DOWNLOADS_DIR, 'apk-cache'));
  await runCommand(`"${apkBin}" --root "${rootfs}" --cache-dir "${join(DOWNLOADS_DIR, 'apk-cache')}" --repository https://dl-cdn.alpinelinux.org/alpine/v3.20/main --repository https://dl-cdn.alpinelinux.org/alpine/v3.20/community --update-cache --initdb --keys-dir "${join(rootfs, 'etc', 'apk', 'keys')}" add ${packages.join(' ')}`);

  // Sanity check: the init system must actually be in the rootfs,
  // otherwise the image boots to a bare shell and no service starts.
  for (const f of ['sbin/openrc', 'bin/rc-status', 'etc/init.d']) {
    if (!existsSync(join(rootfs, f))) throw new Error(`Init system missing from rootfs after package install: ${f} not found (openrc/alpine-base install must have failed)`);
  }

  console.log('  ✅ Rootfs prepared');
}

async function bundleAIOS(apkBin) {
  console.log('\n📦 Bundling AI OS Kernel...');
  const rootfs = join(BUILD_DIR, 'rootfs');
  const appDir = join(rootfs, 'opt', 'ai-os-kernel');
  await ensureDir(appDir);

  // Copy source
  await runCommand(`cp -r "${join(PROJECT_ROOT, 'src')}" "${appDir}/"`);
  // Only the shipped default config goes into the image. Copying all
  // of configs/ (the old code) would bake the builder's own
  // configs/keys.enc, configs/.master.key, saved layout and custom
  // panels into an image meant to be flashed/shared.
  await ensureDir(join(appDir, 'configs'));
  if (existsSync(join(PROJECT_ROOT, 'configs', 'default.json'))) {
    copyFileSync(join(PROJECT_ROOT, 'configs', 'default.json'), join(appDir, 'configs', 'default.json'));
  }

  // Create production package.json
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));
  delete pkg.devDependencies;
  delete pkg.scripts.test;
  delete pkg.scripts.dev;
  delete pkg.scripts['build:usb'];
  delete pkg.scripts['build:usb:windows'];
  writeFileSync(join(appDir, 'package.json'), JSON.stringify(pkg, null, 2));

  // Install dependencies from the BUILD host (host npm, host
  // network). The old code ran npm inside a chroot, which has no DNS /
  // proxy there. The app's dependencies are pure JavaScript, so
  // installing them on the host into the rootfs is equivalent.
  console.log('  📦 Installing AI OS dependencies...');
  await runCommand(`npm install --prefix "${appDir}" --production --no-audit --no-fund`);

  // Secrets: the kernel refuses to start without AI_OS_MASTER_KEY and
  // AI_OS_ENCRYPTION_KEY, and nothing used to set them in the image —
  // so a built image would boot and the service would immediately exit.
  // Generate fresh random keys per image and store them root-only at
  // /etc/ai-os/secrets.env, which start.sh sources. Never a hard-coded
  // default: these keys are unique to this image. To rotate them on a
  // booted system, edit /etc/ai-os/secrets.env as root and restart
  // the ai-os-kernel service (old encrypted API keys will need
  // re-adding, as documented in README.md).
  const secretsDir = join(rootfs, 'etc', 'ai-os');
  await ensureDir(secretsDir);
  const secretsPath = join(secretsDir, 'secrets.env');
  writeFileSync(secretsPath, `AI_OS_MASTER_KEY=${randomBytes(32).toString('hex')}\nAI_OS_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}\n`);
  chmodSync(secretsPath, 0o600);
  console.log('  🔑 Generated per-image API secrets at /etc/ai-os/secrets.env (root-only)');

  // Create startup script
  const startupScript = `#!/bin/sh
# AI OS Kernel - Bare Metal Startup
export PATH="/usr/bin:/usr/sbin:/bin:/sbin:\$PATH"
export HOME="/root"
export NODE_ENV="production"
# Appliance image: the dashboard must be reachable from another
# device on the LAN (the booted PC has no browser/GUI), so bind all
# interfaces. The kernel default is loopback-only because first-run
# key endpoints are open until an API key is set — on this image that
# means: boot it only on a network you trust, and set your API key /
# root password promptly on first boot (see BOOT.md).
export AI_OS_HOST="0.0.0.0"

# Load the per-image secrets generated at build time
# (/etc/ai-os/secrets.env, root-only). Without these the kernel exits.
if [ -f /etc/ai-os/secrets.env ]; then
  set -a
  . /etc/ai-os/secrets.env
  set +a
fi

# Start network services
rc-service networking start 2>/dev/null || true
rc-service networkmanager start 2>/dev/null || true
rc-service iwd start 2>/dev/null || true

# Wait for network
sleep 3

# Wired DHCP fallback: NetworkManager does not always bring a wired
# NIC up on its own — on several test boots it saw eth0 but never
# activated it, leaving the interface DOWN with no IP, so the API
# was only reachable on localhost. Bring the first wired interface
# up and DHCP it if it still has no address. Harmless when NM
# already configured it (the inet check skips it). Uses busybox
# applets (ip, udhcpc) that are always present in the image.
for _iface_path in /sys/class/net/*; do
  _iface=\${_iface_path##*/}
  [ "$_iface" = "lo" ] && continue
  ip link set "$_iface" up 2>/dev/null || continue
  ip addr show "$_iface" 2>/dev/null | grep -q "inet " && continue
  udhcpc -i "$_iface" -n -q -t 3 2>/dev/null || true
done

# Start AI OS Kernel
cd /opt/ai-os-kernel
exec /usr/bin/node src/core/kernel.js
`;
  writeFileSync(join(appDir, 'start.sh'), startupScript);
  await runCommand(`chmod +x "${appDir}/start.sh"`);

  // Create OpenRC service
  const openrcService = `#!/sbin/openrc-run
name="AI OS Kernel"
description="AI Operating System Kernel with Privacy AI"
command="/opt/ai-os-kernel/start.sh"
command_background="yes"
pidfile="/run/ai-os-kernel.pid"
depend() {
    # No "need net": the app binds 0.0.0.0 (AI_OS_HOST in start.sh)
    # and works without a network
    # (Ollama is an optional backend with a mock fallback), so a hard
    # net dependency only blocks booting. The old "need net" made
    # OpenRC refuse to start ai-os-kernel whenever the "networking"
    # service failed — which it did, because /etc/network/interfaces
    # did not exist. NetworkManager handles the real NIC.
    need localmount
    after firewall networkmanager
}
`;
  await ensureDir(join(rootfs, 'etc', 'init.d'));
  writeFileSync(join(rootfs, 'etc', 'init.d', 'ai-os-kernel'), openrcService);
  await runCommand(`chmod +x "${rootfs}/etc/init.d/ai-os-kernel"`);

  // Enable services. rc-update just creates symlinks in
  // /etc/runlevels/<level>, so do that directly from the host —
  // no chroot needed. The old code only linked the default
  // runlevel. That left sysinit/boot empty, so hwdrivers never ran
  // and no kernel modules were loaded at boot — the guest had no
  // network interface at all (no eth0; the e1000 driver was never
  // loaded) and the API was only reachable on localhost. These are
  // the standard Alpine runlevels (the same set the initramfs adds
  // for a diskless boot, which our root= boot path skips). modloop
  // is deliberately NOT enabled: it mounts a modloop squashfs file
  // this image does not have (modules live in the rootfs itself),
  // so it only printed "ERROR: modloop failed to start" per boot.
  const runlevels = {
    sysinit: ['devfs', 'dmesg', 'mdev', 'hwdrivers'],
    boot: ['modules', 'sysctl', 'hostname', 'bootmisc', 'syslog'],
    default: ['networking', 'networkmanager', 'iwd', 'sshd', 'ai-os-kernel', 'firstboot'],
    shutdown: ['mount-ro', 'killprocs', 'savecache'],
  };
  for (const [level, svcs] of Object.entries(runlevels)) {
    const dir = join(rootfs, 'etc', 'runlevels', level);
    await ensureDir(dir);
    for (const svc of svcs) {
      if (!existsSync(join(rootfs, 'etc', 'init.d', svc))) {
        console.log(`  ⚠️  Service ${svc} has no /etc/init.d script — skipping ${level} link`);
        continue;
      }
      await runCommand(`ln -sf "/etc/init.d/${svc}" "${join(dir, svc)}"`);
    }
  }

  // Configure system
  await configureSystem(rootfs);

  console.log('  ✅ AI OS Kernel bundled');
}

async function configureSystem(rootfs) {
  console.log('  ⚙️  Configuring system...');

  // Root password — random per image, never a shared default. The
  // password is printed once at the end of the build and saved
  // (mode 0600) to output/ai-os-kernel.root-password.txt next to the
  // image. tty1 still auto-logs in as root, so change the password
  // with `passwd` (and disable the auto-login in /etc/inittab) on
  // first boot before putting this image on any network you do not
  // fully trust.
  console.log('  🔑 Root password for this image is random per image — it will be printed once at the end of the build. Change it on first boot with `passwd`');
  // Set the root password by writing a hash into /etc/shadow from the
  // host. The old code ran chroot chpasswd, which needs the shadow
  // package and a working /dev inside the chroot.
  try {
    const hash = execSync('openssl passwd -6 -stdin', { encoding: 'utf8', input: BUILD_ROOT_PASSWORD }).trim();
    const shadowPath = join(rootfs, 'etc', 'shadow');
    const shadow = readFileSync(shadowPath, 'utf8')
      .split('\n')
      .map(line => line.startsWith('root:') ? `root:${hash}:${line.split(':').slice(2).join(':')}` : line)
      .join('\n');
    writeFileSync(shadowPath, shadow);
  } catch (e) {
    console.log(`  ⚠️  Could not set root password from host (${e.message}) — trying chroot chpasswd`);
    await runCommand(`chroot "${rootfs}" sh -c 'echo "root:${BUILD_ROOT_PASSWORD}" | chpasswd'`, { ignoreErrors: true });
  }

  // NetworkManager. plugins=keyfile is the important line: without
  // it NM uses its ifupdown plugin (because /etc/network/interfaces
  // exists for the `networking` service), which left every NIC
  // unmanaged — eth0 existed but stayed DOWN with no IP, so the
  // API was only reachable on localhost. With keyfile, NM manages
  // all interfaces and DHCPs them automatically. dns=default writes
  // the DHCP DNS servers to /etc/resolv.conf; the old
  // dns=systemd-resolved pointed at a resolver that does not exist
  // on Alpine (no systemd here).
  await ensureDir(join(rootfs, 'etc', 'NetworkManager', 'conf.d'));
  writeFileSync(join(rootfs, 'etc', 'NetworkManager', 'conf.d', 'ai-os.conf'), `[main]
dhcp=internal
dns=default
plugins=keyfile
`);

  // iwd
  await ensureDir(join(rootfs, 'etc', 'iwd'));
  writeFileSync(join(rootfs, 'etc', 'iwd', 'main.conf'), `[General]
EnableNetworkConfiguration=true
`);

  // Hostname
  writeFileSync(join(rootfs, 'etc', 'hostname'), 'ai-os');

  // Hosts
  writeFileSync(join(rootfs, 'etc', 'hosts'), `127.0.0.1 localhost ai-os
::1 localhost ai-os
`);

  // fstab. The /boot entry must be noauto + pass 0: on the ISO
  // boot there is no AI-OS-BOOT FAT partition (boot files are on
  // the CD), so OpenRC's fsck could not open the device and aborted
  // sysinit ("Filesystems couldn't be fixed", no service started).
  // /boot is not needed at runtime anyway — the kernel and
  // initramfs are already loaded by then.
  writeFileSync(join(rootfs, 'etc', 'fstab'), `# AI OS fstab
/dev/disk/by-label/AI-OS-ROOT  /        ext4    defaults,noatime  0  1
/dev/disk/by-label/AI-OS-BOOT  /boot    vfat    defaults,noauto  0  0
`);

  // /etc/network/interfaces — loopback only. The `networking`
  // service (netifrc) fails outright when this file does not exist
  // ("ifquery: could not parse /etc/network/interfaces"). Real NICs
  // are managed by NetworkManager, so only loopback belongs here —
  // an `auto eth0` line would fail again on hardware whose NIC is
  // not named eth0.
  await ensureDir(join(rootfs, 'etc', 'network'));
  writeFileSync(join(rootfs, 'etc', 'network', 'interfaces'), `auto lo
iface lo inet loopback
`);

  // First-boot welcome banner. There is no graphical desktop on the
  // image (BOOT.md documents the kiosk-browser tradeoff), so tty1
  // must tell the user the dashboard URL with the real LAN IP, the
  // AI backend state, how to add a free key, the trusted-network
  // warning, and how to shut down — otherwise first boot is a bare
  // root prompt and the user has to guess the IP. The banner script
  // ships in src/boot/ (already copied to /opt/ai-os-kernel) and is
  // installed as /usr/local/bin/ai-os-welcome so it can be re-run
  // any time; ai-os-console is the tty1 login program: banner
  // first (bounded wait for network/service), then the root shell.
  // If the banner is missing the build must fail here, not boot to
  // a broken console — getty would respawn-loop on a missing -l.
  const welcomeSrc = join(PROJECT_ROOT, 'src', 'boot', 'ai-os-welcome.sh');
  if (!existsSync(welcomeSrc)) {
    throw new Error(`Welcome banner missing: ${welcomeSrc} (tty1 would have no first-boot UX)`);
  }
  await ensureDir(join(rootfs, 'usr', 'local', 'bin'));
  copyFileSync(welcomeSrc, join(rootfs, 'usr', 'local', 'bin', 'ai-os-welcome'));
  chmodSync(join(rootfs, 'usr', 'local', 'bin', 'ai-os-welcome'), 0o755);
  writeFileSync(join(rootfs, 'usr', 'local', 'bin', 'ai-os-console'), `#!/bin/sh
# tty1 login program: first-boot banner, then the root shell.
# Banner failure must never block the shell.
/usr/local/bin/ai-os-welcome --wait || true
exec /bin/sh -l
`);
  chmodSync(join(rootfs, 'usr', 'local', 'bin', 'ai-os-console'), 0o755);
  // Static fallback for ssh / other ttys (no live IP in motd — it
  // points at the banner command instead of printing a stale URL).
  writeFileSync(join(rootfs, 'etc', 'motd'), `AI OS - dashboard is a web page on this PC, port 3000.
Run ai-os-welcome for the dashboard address, AI backend status,
how to add a free API key, and shutdown. Trusted networks only:
run passwd on first boot.
`);

  // inittab: keep Alpine's OpenRC startup lines AND the tty1
  // auto-login. The old code overwrote /etc/inittab with ONLY the
  // auto-login line, which deleted the `::sysinit:/sbin/openrc`
  // lines — BusyBox init (Alpine's /sbin/init) starts OpenRC from
  // inittab, so with those lines gone no service ever ran and the
  // machine booted to a bare root shell with port 3000 silent.
  // The auto-login is still a deliberate convenience (documented
  // in BOOT.md); change the root password with `passwd` on first
  // boot, or remove the -n -l flags to get a login prompt.
  writeFileSync(join(rootfs, 'etc', 'inittab'), `# /etc/inittab — AI OS Kernel image
::sysinit:/sbin/openrc sysinit
::sysinit:/sbin/openrc boot
::wait:/sbin/openrc default

# Auto-login as root on tty1 (no password prompt): welcome banner
# with the dashboard URL first, then the shell (ai-os-console).
tty1::respawn:/sbin/getty -n -l /usr/local/bin/ai-os-console 38400 tty1
tty2::respawn:/sbin/getty 38400 tty2
tty3::respawn:/sbin/getty 38400 tty3
tty4::respawn:/sbin/getty 38400 tty4
tty5::respawn:/sbin/getty 38400 tty5
tty6::respawn:/sbin/getty 38400 tty6

# Stuff to do for the 3-finger salute
::ctrlaltdel:/sbin/reboot

# Stuff to do before rebooting
::shutdown:/sbin/openrc shutdown
`);
}

async function createInitramfs() {
  console.log('\n📦 Creating initramfs...');
  const rootfs = join(BUILD_DIR, 'rootfs');

  await runCommand(`mount -t proc none "${rootfs}/proc"`, { ignoreErrors: true });
  await runCommand(`mount -t sysfs none "${rootfs}/sys"`, { ignoreErrors: true });
  await runCommand(`mount -o bind /dev "${rootfs}/dev"`, { ignoreErrors: true });

  // The ISO boots with overlaytmpfs=yes, which needs the overlay
  // kernel module inside the initramfs. Alpine's default features
  // list does not include it — add it before running mkinitfs.
  {
    const confPath = join(rootfs, 'etc', 'mkinitfs', 'mkinitfs.conf');
    const conf = readFileSync(confPath, 'utf8');
    if (!/\boverlay\b/.test(conf)) {
      writeFileSync(confPath, conf.replace(/features="([^"]*)"/, 'features="$1 overlay"'));
      console.log('  Added overlay module to initramfs features');
    }
  }

  try {
    // Use mkinitfs (Alpine's initramfs tool)
    await runCommand(`chroot "${rootfs}" sh -c 'mkinitfs -c /etc/mkinitfs/mkinitfs.conf -o /boot/initramfs-lts "$(ls /lib/modules | head -1)"'`);

    // No fallback: the old one packed the ENTIRE rootfs into
    // initramfs-lts, which is huge and wrong. A failed mkinitfs now
    // fails the build instead of producing a broken image.
    if (!existsSync(join(rootfs, 'boot', 'initramfs-lts'))) {
      throw new Error('mkinitfs ran but produced no /boot/initramfs-lts');
    }
  } finally {
    await runCommand(`umount "${rootfs}/proc" "${rootfs}/sys" "${rootfs}/dev"`, { ignoreErrors: true });
  }

  console.log('  ✅ Initramfs created');
}

// Limine config, one per medium. The ISO and the USB image boot
// DIFFERENT roots, so they cannot share one cmdline:
//  - USB image: ext4 root partition labelled AI-OS-ROOT (writable).
//  - ISO: the whole root filesystem lives ON the ISO itself, so the
//    kernel mounts the CD (label AI_OS_KERNEL, iso9660) as root, with
//    Alpine's overlaytmpfs=yes giving it a writable tmpfs overlay —
//    otherwise first-boot writes (e.g. the KeyManager master-key
//    file) would fail on the read-only CD and the kernel would exit.
//    The ISO used to contain only kernel+initramfs and no rootfs at
//    all, so it could never boot anywhere; createISO() now copies the
//    full rootfs tree onto the ISO.
// Limine v12 config format (NOT the old limine.cfg format):
//   - file name is limine.conf (v12 renamed it; a limine.conf is
//     silently ignored, which is why Limine showed "[config file
//     not found]" and a blank entry)
//   - entries start with "/Name", not `entry "Name"`
//   - the kernel key is `path: boot():/boot/vmlinuz-lts`, not
//     `kernel_path:` (removed in v9)
//   - cmdline keeps the serial console first so kernel messages are
//     also visible on serial for debugging, then tty0 so the VGA
//     screen still shows the boot (tty0 is /dev/console, the last
//     console= listed).
function buildLimineConfig(medium = 'usb') {
  const root = medium === 'iso'
    ? 'root=LABEL=AI_OS_KERNEL rootfstype=iso9660 overlaytmpfs=yes'
    : 'root=/dev/disk/by-label/AI-OS-ROOT rootfstype=ext4';
  return `timeout: 5

/AI OS Kernel
    protocol: linux
    path: boot():/boot/vmlinuz-lts
    cmdline: quiet console=ttyS0 console=tty0 ${root}
    module_path: boot():/boot/initramfs-lts

/AI OS Kernel (Recovery)
    protocol: linux
    path: boot():/boot/vmlinuz-lts
    cmdline: quiet console=ttyS0 console=tty0 ${root} single
    module_path: boot():/boot/initramfs-lts
`;
}

function verifyOutput(filePath, description, minBytes) {
  if (!existsSync(filePath)) throw new Error(`${description} was not created: ${filePath}`);
  const size = statSync(filePath).size;
  if (size < minBytes) throw new Error(`${description} is only ${size} bytes — build produced a broken file: ${filePath}`);
  console.log(`  ✅ ${description}: ${(size / 1024 / 1024).toFixed(1)} MB`);
  return size;
}

async function createISO() {
  console.log('\n💿 Creating bootable ISO...');
  const rootfs = join(BUILD_DIR, 'rootfs');
  const isoRoot = join(BUILD_DIR, 'iso-root');
  const limineDir = join(BUILD_DIR, 'limine');

  await ensureDir(join(isoRoot, 'boot', 'limine'));
  await ensureDir(join(isoRoot, 'EFI', 'BOOT'));

  // Copy kernel and initramfs — a missing kernel is a failed build,
  // not something to silently skip.
  if (!existsSync(join(rootfs, 'boot', 'vmlinuz-lts'))) {
    throw new Error('Kernel not found in rootfs (/boot/vmlinuz-lts) — Alpine package install must have failed');
  }
  copyFileSync(join(rootfs, 'boot', 'vmlinuz-lts'), join(isoRoot, 'boot', 'vmlinuz-lts'));

  if (!existsSync(join(rootfs, 'boot', 'initramfs-lts'))) {
    throw new Error('Initramfs not found in rootfs (/boot/initramfs-lts)');
  }
  copyFileSync(join(rootfs, 'boot', 'initramfs-lts'), join(isoRoot, 'boot', 'initramfs-lts'));

  // Copy the FULL rootfs tree onto the ISO. Without this the ISO
  // contains only kernel+initramfs+bootloader and no root filesystem,
  // so it can never boot anywhere (the kernel's root= would point at
  // a label that does not exist on the CD).
  console.log('  📂 Copying rootfs onto ISO (this makes the ISO self-contained)...');
  await runCommand(`cp -a --no-preserve=ownership "${rootfs}/." "${isoRoot}/"`);
  // Normalize ownership to root:root. Files created/copied here can
  // end up owned by gid 65534 (nogroup) — unmapped in some containers
  // — which makes mode-0111 files (e.g. /bin/bbsuid) unreadable even
  // to root and makes xorriso abort with "Access to file is not
  // allowed". The ISO's files should be root-owned anyway.
  await runCommand(`chown -R 0:0 "${isoRoot}"`);
  // Re-assert the ISO boot files (cp -a above also copied rootfs/boot,
  // which holds the same kernel/initramfs — keep the ones we staged).
  copyFileSync(join(rootfs, 'boot', 'vmlinuz-lts'), join(isoRoot, 'boot', 'vmlinuz-lts'));
  copyFileSync(join(rootfs, 'boot', 'initramfs-lts'), join(isoRoot, 'boot', 'initramfs-lts'));

  // Create limine config (ISO root: CD + overlay tmpfs)
  writeFileSync(join(isoRoot, 'boot', 'limine.conf'), buildLimineConfig('iso'));

  // Copy limine EFI files
  const limineFiles = ['BOOTX64.EFI', 'BOOTIA32.EFI', 'limine-uefi-cd.bin', 'limine-bios.sys', 'limine-bios-cd.bin'];
  for (const file of limineFiles) {
    const src = join(limineDir, file);
    if (!existsSync(src)) throw new Error(`Limine file missing: ${file} — ISO would not boot, aborting`);
    if (existsSync(src)) {
      if (file.endsWith('.EFI')) {
        copyFileSync(src, join(isoRoot, 'EFI', 'BOOT', file));
      } else {
        copyFileSync(src, join(isoRoot, 'boot', 'limine', file));
      }
    }
  }

  // Also copy limine.conf to boot/limine
  copyFileSync(join(isoRoot, 'boot', 'limine.conf'), join(isoRoot, 'boot', 'limine', 'limine.conf'));

  // Build ISO with xorriso
  console.log('  💿 Building ISO...');
  const isoPath = join(OUTPUT_DIR, CONFIG.isoName);

  await runCommand([
    'xorriso',
    '-as', 'mkisofs',
    '-iso-level', '3',
    '-full-iso9660-filenames',
    '-volid', 'AI_OS_KERNEL',
    // BIOS El Torito entry FIRST: -efi-boot only works as the second
    // boot image, and without -b xorriso rejects it outright.
    '-b', 'boot/limine/limine-bios-cd.bin',
    '-no-emul-boot',
    '-boot-load-size', '4',
    '-boot-info-table',
    '--efi-boot', 'boot/limine/limine-uefi-cd.bin',
    '-no-emul-boot',
    '--efi-boot-part', '--efi-boot-image',
    '--protective-msdos-label',
    '-output', `"${isoPath}"`,
    `"${isoRoot}"`
  ].join(' '));

  // No `limine deploy` step: Limine v12's tool has no deploy
  // subcommand. The xorriso ISO is already bootable via its El Torito
  // entries (BIOS via limine-bios-cd.bin, UEFI via limine-uefi-cd.bin),
  // and dd-ing it to a USB stick works as-is.
  verifyOutput(isoPath, 'ISO', 10 * 1024 * 1024);
}

async function createUSBImage() {
  console.log('\n💾 Creating USB disk image...');
  const rootfs = join(BUILD_DIR, 'rootfs');
  const limineDir = join(BUILD_DIR, 'limine');
  const imgPath = join(OUTPUT_DIR, CONFIG.usbImageName);

  // Size the image from the actual rootfs, with room for the boot
  // partition and filesystem overhead. The old fixed 1 GB image had no
  // size check at all and could silently truncate the rootfs.
  const rootfsMB = Math.ceil(Number(execSync(`du -sm "${rootfs}"`, { encoding: 'utf8' }).split(/\s+/)[0]));
  const imgSizeMB = Math.max(2048, rootfsMB + 300);
  console.log(`  Rootfs is ~${rootfsMB} MB — USB image will be ${imgSizeMB} MB`);

  // Create empty disk image
  await runCommand(`dd if=/dev/zero of="${imgPath}" bs=1M count=${imgSizeMB}`);

  // Create partition table
  // Limine's BIOS install on a GPT disk needs a BIOS boot partition
  // (type EF02) to hold its stage-2 code — without it bios-install
  // fails with "no BIOS boot partition specified or detected".
  await runCommand(`sgdisk -n 1:2048:+100M -t 1:ef00 -c 1:"AI-OS-BOOT" "${imgPath}"`);
  await runCommand(`sgdisk -n 2:0:0 -t 2:8300 -c 2:"AI-OS-ROOT" "${imgPath}"`);
  await runCommand(`sgdisk -n 3:34:2047 -t 3:ef02 -c 3:"BIOS-BOOT" "${imgPath}"`);

  // Setup loop device. In restricted containers there is no loop
  // support at all (no /dev/loop*, mknod not permitted) — in that case
  // fall back to assembling the image from files (mkfs on files,
  // mtools for FAT, mkfs.ext4 -d for the rootfs) instead of failing.
  let loopDevice = null;
  try {
    const loopOutput = await runCommand(`losetup --find --show --partscan "${imgPath}"`, { silent: true });
    loopDevice = loopOutput.trim() || null;
  } catch {
    loopDevice = null;
  }

  if (!loopDevice) {
    console.log('  ⚠️  No loop device available — building USB image without loop mounts');
    await createUSBImageLoopFree({ rootfs, limineDir, imgPath, imgSizeMB });
    verifyOutput(imgPath, 'USB image', 100 * 1024 * 1024);
    return;
  }

  const bootPart = `${loopDevice}p1`;
  const rootPart = `${loopDevice}p2`;

  try {
    // Format partitions
    await runCommand(`mkfs.vfat -F 32 -n "AI-OS-BOOT" "${bootPart}"`);
    await runCommand(`mkfs.ext4 -L "AI-OS-ROOT" "${rootPart}"`);

    // Mount
    const mntBoot = join(BUILD_DIR, 'mnt', 'boot');
    const mntRoot = join(BUILD_DIR, 'mnt', 'root');
    await ensureDir(mntBoot);
    await ensureDir(mntRoot);

    await runCommand(`mount "${bootPart}" "${mntBoot}"`);
    await runCommand(`mount "${rootPart}" "${mntRoot}"`);

    // Copy boot files under /boot/ on the ESP: limine.conf loads
    // boot():/boot/vmlinuz-lts. Copying boot/* to the ESP root (the
    // old code) put the kernel at /vmlinuz-lts, so Limine on the
    // loop-built USB image could not find it. (The loop-free path
    // already created ::/boot/ via mcopy -s.)
    await runCommand(`mkdir -p "${mntBoot}/boot"`);
    await runCommand(`cp -r "${rootfs}/boot"/* "${mntBoot}/boot/"`);
    // UEFI boot needs /EFI/BOOT/BOOTX64.EFI on the ESP — the old code
    // only put Limine files on the USB boot partition, so UEFI boot
    // from USB could not work.
    await runCommand(`mkdir -p "${mntBoot}/EFI/BOOT"`);
    for (const efi of ['BOOTX64.EFI', 'BOOTIA32.EFI']) {
      const src = join(limineDir, efi);
      if (!existsSync(src)) throw new Error(`Limine EFI file missing: ${efi} — USB image would not UEFI-boot, aborting`);
      copyFileSync(src, join(mntBoot, 'EFI', 'BOOT', efi));
    }
    await runCommand(`mkdir -p "${mntBoot}/limine"`);
    for (const file of ['BOOTX64.EFI', 'BOOTIA32.EFI', 'limine-bios.sys', 'limine-bios-cd.bin']) {
      const src = join(limineDir, file);
      if (existsSync(src)) copyFileSync(src, join(mntBoot, 'limine', file));
    }
    // Write the SAME limine.conf the ISO uses — the old code copied
    // ${mntBoot}/limine.conf, a file that was never written there.
    writeFileSync(join(mntBoot, 'limine.conf'), buildLimineConfig('usb'));
    writeFileSync(join(mntBoot, 'limine', 'limine.conf'), buildLimineConfig('usb'));

    // Copy rootfs
    await runCommand(`cp -a --no-preserve=ownership "${rootfs}"/* "${mntRoot}/"`);
    await runCommand(`sync`);

    // Install limine
    await runCommand(`"${limineDir}/limine" bios-install "${loopDevice}" 3`);

    // Unmount
    await runCommand(`umount "${mntBoot}" "${mntRoot}"`, { ignoreErrors: true });

  } finally {
    await runCommand(`losetup -d "${loopDevice}"`, { ignoreErrors: true });
  }

  verifyOutput(imgPath, 'USB image', 100 * 1024 * 1024);
}

// Build the USB disk image without loop devices (restricted
// containers have no /dev/loop* and cannot mknod them). mkfs works on
// regular files; mtools populates the FAT partition; mkfs.ext4 -d
// populates the ext4 root partition straight from the rootfs tree,
// preserving modes, owners and symlinks.
async function createUSBImageLoopFree({ rootfs, limineDir, imgPath, imgSizeMB }) {
  const bootMB = 100;
  const bootSectors = bootMB * 2048; // 512-byte sectors
  const bootStartSector = 2048; // 1 MiB alignment
  const rootStartSector = bootStartSector + bootSectors;
  const bootImg = join(BUILD_DIR, 'usb-boot.img');
  const rootImg = join(BUILD_DIR, 'usb-root.img');

  // Boot (FAT32) partition image
  await runCommand(`dd if=/dev/zero of="${bootImg}" bs=1M count=${bootMB} status=none`);
  await runCommand(`mkfs.vfat -F 32 -n "AI-OS-BOOT" "${bootImg}"`);
  await runCommand(`mcopy -i "${bootImg}" -s "${rootfs}/boot" ::/`);
  await runCommand(`mmd -i "${bootImg}" ::/limine ::/EFI ::/EFI/BOOT`);
  for (const file of ['BOOTX64.EFI', 'BOOTIA32.EFI', 'limine-bios.sys', 'limine-bios-cd.bin']) {
    const src = join(limineDir, file);
    if (!existsSync(src)) throw new Error(`Limine file missing: ${file} — USB image would not boot, aborting`);
    await runCommand(`mcopy -i "${bootImg}" "${src}" "::/${file.endsWith('.EFI') ? 'EFI/BOOT/' : 'limine/'}${file}"`);
  }
  // Write the USB limine.conf (same content as the loop path writes)
  const tmpCfg = join(BUILD_DIR, 'limine-usb.conf');
  writeFileSync(tmpCfg, buildLimineConfig('usb'));
  await runCommand(`mcopy -i "${bootImg}" "${tmpCfg}" ::/limine.conf`);
  await runCommand(`mcopy -i "${bootImg}" "${tmpCfg}" ::/limine/limine.conf`);

  // Root (ext4) partition image, populated straight from the rootfs tree.
  // Size it from the ACTUAL partition, not from imgSizeMB: the GPT
  // reserves the last 33 sectors for its backup header, so a root
  // image of (imgSizeMB - bootMB - 1) MiB is a few 4K blocks BIGGER
  // than its partition — the kernel then refuses to mount it with
  // "EXT4-fs: bad geometry: block count exceeds size of device"
  // and the boot drops to the initramfs emergency shell.
  const totalSectors = imgSizeMB * 2048;
  const lastUsableSector = totalSectors - 34; // GPT backup header
  const rootSectors = lastUsableSector - rootStartSector + 1;
  const rootMB = Math.floor(rootSectors / 2048);
  await runCommand(`dd if=/dev/zero of="${rootImg}" bs=1M count=${rootMB} status=none`);
  await runCommand(`mkfs.ext4 -q -L "AI-OS-ROOT" -d "${rootfs}" "${rootImg}"`);

  // Assemble the disk image and partition it
  await runCommand(`dd if=/dev/zero of="${imgPath}" bs=1M count=${imgSizeMB} status=none`);
  await runCommand(`dd if="${bootImg}" of="${imgPath}" bs=512 seek=${bootStartSector} conv=notrunc status=none`);
  await runCommand(`dd if="${rootImg}" of="${imgPath}" bs=512 seek=${rootStartSector} conv=notrunc status=none`);
  await runCommand(`sgdisk -n 1:${bootStartSector}:+${bootMB}M -t 1:ef00 -c 1:"AI-OS-BOOT" "${imgPath}"`);
  await runCommand(`sgdisk -n 2:${rootStartSector}:0 -t 2:8300 -c 2:"AI-OS-ROOT" "${imgPath}"`);
  await runCommand(`sgdisk -n 3:34:2047 -t 3:ef02 -c 3:"BIOS-BOOT" "${imgPath}"`);

  // Install Limine's BIOS bootloader onto the disk image file
  await runCommand(`"${limineDir}/limine" bios-install "${imgPath}" 3`);

  console.log(`  ✅ USB image created (loop-free): ${imgPath}`);
}

async function createWriterScripts() {
  console.log('\n📝 USB writer scripts...');
  // Writer scripts are maintained as scripts/write-usb.sh and
  // scripts/write-usb.ps1 (with disk safety checks and streaming
  // writes). They used to be regenerated here from embedded copies
  // that still had the old flaws — that overwrote the fixes, so this
  // step now only makes sure the shell script is executable.
  await runCommand(`chmod +x "${join(PROJECT_ROOT, 'scripts', 'write-usb.sh')}"`, { ignoreErrors: true });
  console.log('  ✅ Writer scripts ready (scripts/write-usb.sh, scripts/write-usb.ps1)');
}

// Fail fast, BEFORE cleanBuild() wipes output/ or anything downloads:
// a missing host tool used to surface only deep into the build (e.g.
// xorriso missing was discovered after ~10 minutes of package work,
// with the previous good image already deleted).
function checkHostTools() {
  const tools = ['tar', 'make', 'gcc', 'openssl', 'npm', 'xorriso', 'sgdisk', 'mkfs.vfat', 'mkfs.ext4', 'mcopy', 'mmd', 'dd', 'du', 'chown'];
  const missing = tools.filter(t => spawnSync('sh', ['-c', `command -v ${t}`], { stdio: 'ignore' }).status !== 0);
  if (missing.length) {
    throw new Error(`Missing build tools: ${missing.join(', ')}\n` +
      '  Debian/Ubuntu/WSL2: sudo apt-get install -y xorriso gdisk dosfstools e2fsprogs mtools gcc make openssl nodejs npm\n' +
      '  (mkfs.vfat=dosfstools, mkfs.ext4=e2fsprogs, sgdisk=gdisk, mcopy/mmd=mtools)');
  }
}
async function main() {
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║     AI OS Kernel - Simple Bootable Builder              ║');
  console.log('╚══════════════════════════════════════════════════════════╝');

  const startTime = Date.now();

  try {
    // One random root password per image (24 hex chars). Generated
    // up front so configureSystem() can set it, printed once and
    // saved next to the image at the end of a successful build.
    checkHostTools();
    BUILD_ROOT_PASSWORD = randomBytes(12).toString('hex');
    await cleanBuild();
    const apkBin = await downloadDependencies();
    await extractRootfs();
    await installLimine();
    await prepareRootfs(apkBin);
    await bundleAIOS(apkBin);
    await createInitramfs();
    await createISO();
    await createUSBImage();
    await createWriterScripts();

    // Final gate: never print BUILD COMPLETE with a missing/broken
    // output — earlier versions swallowed errors and did exactly that.
    verifyOutput(join(OUTPUT_DIR, CONFIG.isoName), 'ISO', 10 * 1024 * 1024);
    verifyOutput(join(OUTPUT_DIR, CONFIG.usbImageName), 'USB image', 100 * 1024 * 1024);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log('\n╔══════════════════════════════════════════════════════════╗');
    console.log('║  ✅ BUILD COMPLETE!                                      ║');
    console.log('╚══════════════════════════════════════════════════════════╝');
    // Root password: shown once here, and saved (mode 0600) next to
    // the image. It is the only place it is printed — keep the file
    // safe and change the password on first boot with `passwd`.
    const rootPasswordPath = join(OUTPUT_DIR, 'ai-os-kernel.root-password.txt');
    writeFileSync(rootPasswordPath, `${BUILD_ROOT_PASSWORD}\n`);
    chmodSync(rootPasswordPath, 0o600);
    console.log('\n🔑 ROOT PASSWORD (random per image — shown once):');
    console.log(`   ${BUILD_ROOT_PASSWORD}`);
    console.log(`   Also saved to ${rootPasswordPath} (mode 0600, never committed).`);
    console.log('   Change it on first boot with `passwd`.');
    console.log(`\n📁 Output files in ${OUTPUT_DIR}:`);
    console.log(`   • ${CONFIG.isoName}       - Bootable ISO (CD/DVD/VirtualBox/VMware)`);
    console.log(`   • ${CONFIG.usbImageName}  - Raw USB disk image (dd to USB)`);
    console.log(`\n📝 To write to USB:`);
    console.log(`   Windows: flash output\\${CONFIG.usbImageName} with balenaEtcher, or Rufus in DD mode (see BOOT.md)`);
    console.log(`   Linux/macOS: sudo ./scripts/write-usb.sh /dev/sdX`);
    console.log(`\n💡 Test in VM: qemu-system-x86_64 -cdrom output/${CONFIG.isoName} -m 2G`);
    console.log(`\n⏱️  Build time: ${elapsed}s`);

  } catch (error) {
    console.error('\n❌ Build failed:', error.message);
    console.error('   This script requires Linux/macOS/WSL2 with root privileges.');
    console.error('   On Windows, use: npm run build:usb:windows');
    process.exit(1);
  }
}

main();