# AI OS Kernel

**Talk to your computer.** Tell it how to look and what to show —
games on the front screen like a console, widgets you move and
resize, themes the AI restyles for you — and it remembers. Free, no
subscription: run a local model with Ollama, or add free API keys
(OpenRouter/Groq/OpenAI/custom) into an encrypted vault that rotates
providers and auto-picks the best working model. Private stuff stays
on your PC; sensitive prompts are scrubbed or kept local before
anything goes to the cloud. It also builds a bootable USB image that
boots straight into the AI OS.

![AI OS dashboard in the Minimal Dark theme: Games front screen, Clock, AI Chat, System Stats, Apps & Presets, WiFi, Music, and API Keys widgets](docs/images/dashboard-dark.webp)

*The dashboard in Minimal Dark. Every widget moves, resizes, and
remembers its place — or tell the AI chat how you want it to look.
The header honestly says "Demo AI (mock)" until you add a free key
or start Ollama.*

## Quickstart (one command)

```bash
git clone https://github.com/David-f160/ai-os-kernel.git
cd ai-os-kernel
npm install
npm start
```

Then open http://127.0.0.1:3000/ — that's the dashboard (the
terminal also prints the address, whether the AI is real or the
labelled demo, and how to stop). First run
generates your local secrets into `configs/secrets.env` (private,
gitignored, never printed); keep that file, it unlocks your
encrypted API-key vault. Add a free key in the **API Keys** widget
(Add a widget → API Keys on older saved layouts) or install
[Ollama](https://ollama.com) for fully local answers. Until then the
AI is honestly labelled "Demo AI (mock)" — it never fakes being real.

## Honest status

| Thing | Status |
|---|---|
| Dashboard: widgets, themes, masonry layout, custom panels | ✅ Works, screenshot-verified |
| Customize: visual theme editor, wallpaper, presets, layout settings | ✅ Works — colors/fonts/spacing/radius/shadow/glow/opacity/animations, gradient/pattern/local-image backgrounds, rename widgets, columns, clock/date formats |
| Custom CSS | ❌ Deliberately not shipped — imported themes must never carry executable CSS; the editor covers the look safely |
| Games front screen (scan + launch by id) | ✅ Works |
| API Keys vault + free-provider rotation | ✅ Works; real free key end-to-end is your first test |
| Local AI via Ollama / cloud via your keys | ✅ Works; mock labelled when neither is set up |
| WiFi status/scan/connect | ✅ Real via nmcli (Linux) / netsh (Windows); connect needs a real-machine check; macOS says not implemented |
| Music player (your own files) | ✅ Works from ~/Music |
| Bootable USB/ISO | ✅ Built + QEMU-booted BIOS & UEFI; ⚠️ real hardware untested — see BOOT.md |
| Graphical desktop on booted image | ❌ Not yet — text console + web dashboard |
| Voice AI (talk + spoken replies) | ✅ Push-to-talk in chat; needs Chrome/Edge for speech recognition — Firefox/Safari/iOS limits stated in the UI |
| AI command permissions | ✅ Allowlisted commands only, per-category toggles in the Permissions widget; power off by default, consequential actions ask first |
| Reminders & timers | ✅ Dashboard widget + "remind me in 10 minutes to…" via chat/voice; due banner in dashboard, optional browser notifications (opt-in), stored locally |

Free-tier honesty: OpenRouter's free cap is per account and shared
across its free models, so rotation routes around a saturated model
but doesn't raise the cap. Local Ollama is the truly unlimited path.

## Screenshots

**Light theme** — same dashboard, one click (or one chat message) away:

![AI OS dashboard in the Light theme](docs/images/dashboard-light.webp)

**API Keys vault** — paste a free key once; it's stored encrypted on
your PC only, never shown again, and joins the provider rotation
automatically:

![API Keys widget: provider picker, password field, rotation order, and saved-keys list](docs/images/api-keys-vault.webp)

**On your phone** — the dashboard stacks cleanly on narrow screens,
so you can drive the PC from the couch:

<img src="docs/images/dashboard-mobile.webp" alt="AI OS dashboard on a narrow phone screen, widgets stacked in one column" width="320">

**Boots from USB** — the bootable image's first-boot banner prints
the dashboard address for your phone or another computer:

![AI OS first-boot console banner after booting from USB, showing the dashboard URL and setup steps](docs/images/usb-boot-banner.webp)

> Screenshots were taken on a test machine with no games, music, or
> keys loaded yet — your dashboard fills in with your own stuff.
> A social-preview image is ready at `docs/images/social-preview.png`
> (repo Settings → Social preview to set it).

## Features


- 🤖 **Adaptive AI Loading** - Automatically selects the right AI model based on your PC's specs
- 📶 **WiFi Widget** - Real WiFi status, scan and connect: `nmcli` (NetworkManager) on Linux, `netsh wlan` on Windows. No demo networks — if the tool or adapter is missing, the widget says so plainly. macOS WiFi control is not implemented yet and says so
- 🎵 **Music Widget** - Plays your own music files (mp3/wav/ogg/flac/m4a) from your Music folder (`AI_OS_MUSIC_DIR` to point elsewhere) right in the dashboard, with play/pause/next/prev/seek/volume. No streaming service, no account
- 🔑 **API Key Control** - Secure access control via API keys
- 🖥️ **Hardware Detection** - Detects CPU, RAM, GPU, and more
- 🌐 **Local API Server** - RESTful API for controlling the AI OS
- 🎨 **AI-Powered Personalization** - Tell the AI to make your computer exactly how you want it
- 🎤 **Voice AI** - Push-to-talk button in AI Chat (Web Speech API; Chrome/Edge), live transcript, optional spoken replies (off by default). Voice goes through the exact same pipeline as typed chat — no extra privileges. Your browser may send audio to its maker's speech service; AI OS stores no audio
- ⏰ **Reminders Widget** - Set reminders/timers in the dashboard or by saying "remind me in 10 minutes to stretch" / "set a timer for 2 hours"; due reminders pop a banner in the dashboard (browser notifications only if you opt in). Stored locally in `configs/reminders.json`, no external service. Existing layouts: Add a widget → Reminders
- 🛡️ **Command Permissions** - The AI can actually do things — open apps, control music, scan WiFi, lock the screen — but only from a fixed allowlist, only in categories you leave on, and consequential actions ask first with a confirm button. Power (shutdown/restart/sleep) is off by default. Every command is audit-logged locally. See [docs/PERMISSIONS.md](docs/PERMISSIONS.md)

## Architecture

```
ai-os-kernel/
├── src/
│   ├── core/          # Kernel and API endpoints
│   ├── hardware/      # Hardware detection module
│   ├── ai/           # AI model loading and inference
│   ├── network/      # Real WiFi via nmcli (Linux) / netsh (Windows)
│   ├── music/        # Local music library scan + Range streaming
│   └── ui/           # Widget dashboard (themes, layout, panels)
├── scripts/          # Utility scripts
├── configs/          # Configuration files
└── tests/            # Unit tests
```

## 🔐 Secrets & keys

`npm start` handles first-run secrets for you (see Quickstart). If
you prefer managing them yourself, set `AI_OS_MASTER_KEY` and
`AI_OS_ENCRYPTION_KEY` in the environment — they always win over
`configs/secrets.env`. The kernel itself never uses built-in
defaults and refuses to boot without secrets (`npm run start:kernel`
skips the launcher). API keys you add live encrypted in
`configs/keys.enc`, are never shown back, and are never baked into
USB images or committed (gitignored).

## 🤖 Real AI with Ollama (not a mock)

Out of the box the kernel talks to a **real local model through
[Ollama](https://ollama.com)** — free, open source, runs on your own PC
(CPU or Nvidia GPU), no cloud, no API key needed for the model itself.

### 1. Install Ollama

```bash
# Windows / macOS — download the installer from https://ollama.com/download
# Linux
curl -fsSL https://ollama.com/install.sh | sh
```

### 2. Pull a model that fits your RAM

The kernel picks one automatically based on your RAM, so you can just
run it and it will download the right one — or pull it yourself first:

| Your RAM | Model the kernel picks | Approx. download |
|----------|------------------------|------------------|
| < 8 GB   | `llama3.2:1b`          | ~1.3 GB          |
| 8–15 GB  | `llama3.2:3b`          | ~2 GB            |
| 16–63 GB | `llama3.1:8b`          | ~4.7 GB          |
| 64 GB+   | `llama3.3:70b`         | ~43 GB           |

```bash
ollama pull llama3.2:3b   # example for an 8GB machine
```

The 70B model is only ever picked on a 64GB+ machine — the old picker
could recommend it on a 16GB machine, which would never have loaded.

### 3. Run the kernel — it finds Ollama by itself

```bash
export AI_OS_MASTER_KEY=$(openssl rand -hex 32)
export AI_OS_ENCRYPTION_KEY=$(openssl rand -hex 32)
npm start
```

Optional overrides:

```bash
export OLLAMA_HOST=http://localhost:11434   # default; point at another PC if Ollama runs there
export OLLAMA_MODEL=qwen2.5:7b              # use a different model instead of the auto-pick
export OLLAMA_AUTO_PULL=0                   # don't auto-download a missing model
```

### 4. Check which backend you are actually on

```bash
curl http://localhost:3000/api/ai/status
```

- `"backend": "ollama", "ollamaReachable": true` — real local model answering.
- `"backend": "mock", "ollamaReachable": false` — Ollama is not running.
  The kernel still boots and answers, but the replies are canned mock
  text that says so. Fix it with: start Ollama (`ollama serve`), then
  `ollama pull <model>` from the table above, then restart the kernel.
  If the model is missing and auto-pull is on, the kernel downloads it
  itself on first boot and logs the download.

## 🔀 Hybrid mode — cloud when it is safe, local otherwise

By default the kernel runs in **hybrid** mode: heavy work goes to a
cloud provider when you have a key configured and the prompt is safe
to send, and everything else stays on your own PC with Ollama.
Offline, it just uses Ollama (or the mock, if Ollama is down too).

Set the mode with `AI_OS_MODE`:

| Mode | Behaviour |
|------|-----------|
| `hybrid` (default) | Cloud first when a key is configured and the prompt is not sensitive; otherwise local Ollama. A cloud failure falls back to local and is logged. |
| `local` | Ollama only — the cloud is never called, even with a key configured. |
| `cloud` | Cloud only — fails clearly (no silent mock) when no key is configured, when the prompt is sensitive, or when the cloud is down. |

```bash
export AI_OS_MODE=hybrid   # default; or local, or cloud
```

### Adding a cloud key

**Easiest: the API Keys widget on the dashboard.** Pick a provider
(OpenRouter, Groq, OpenAI, or a custom OpenAI-compatible endpoint),
paste the key into the password field, and save — it goes into the
encrypted vault (`configs/keys.enc`), is never shown again, and
joins the rotation immediately. The widget also shows the rotation
order, and lets you test or remove saved keys. It is in the default
layout (last widget); if your saved layout predates it, add it with
**Add a widget → API Keys**. After the first key is saved, managing
keys asks you to unlock by pasting one of your saved keys — it is
kept only in memory until you reload, never stored in the browser.

Curl works too, as an alternative:

```bash
# Once the kernel is running (first key is open on a fresh install;
# after that, adding keys requires auth — see POST /api/key)
curl -X POST http://localhost:3000/api/keys \
  -H "Content-Type: application/json" \
  -d '{"provider": "openai", "key": "<redacted>", "apiUrl": "https://api.openai.com/v1", "priority": 5}'
```

Only OpenAI-compatible providers can be used for cloud chat
(`openrouter`, `groq`, `openai`, and `custom` endpoints you point at
your own API URL + model name — Anthropic, Google and Bedrock use
different request formats, so their keys are never picked for
cloud chat).
The key is stored encrypted (AES-256-GCM, see Security setup) and is
only ever sent as a Bearer header to that provider. A key added while
the kernel is running takes effect on the next chat — no restart
needed. The model used is the provider's best model
(`gpt-4.1` for OpenAI) unless you set `AI_OS_CLOUD_MODEL`.

### Nemotron — the free cloud brain (no subscription)

The default cloud brain is **NVIDIA Nemotron 3 Ultra** — 550B total
/ 55B active parameters, 1M-token context, open weights — reached
through OpenRouter. It is **free, with no subscription and no card**:

- Make a free account at https://openrouter.ai, create a free API
  key, and add it to the kernel — no payment details are asked for.
- Free limits are **20 requests/minute and 50/day**. Once the
  account has bought $10 of lifetime credits in total (optional,
  never required), the limit rises to 1,000/day.
- The OS works fully without it. No key configured means hybrid mode
  just uses local Ollama (or the labelled mock if Ollama is down) —
  cloud is always optional, and there is no subscription anywhere in
  the OS.

```bash
# Add your free OpenRouter key while the kernel is running
curl -X POST http://localhost:3000/api/keys \
  -H "Content-Type: application/json" \
  -d '{"provider": "openrouter", "key": "<your-free-openrouter-key>", "apiUrl": "https://openrouter.ai/api/v1", "priority": 5}'
```

Check it took effect with `curl http://localhost:3000/api/ai/status` —
`"cloudConfigured": true`, `"cloudProvider": "openrouter"`,
`"cloudModel": "nvidia/nemotron-3-ultra-550b-a55b:free"`. The model
can be changed with `AI_OS_CLOUD_MODEL` or the stored key's model.
If the free limit is hit, OpenRouter answers 429 and the engine falls
back to local Ollama and says so (`reason: "cloud-rate-limited"` in
the chat response) — it never retries the cloud in a loop, and it
never pretends a local answer came from the cloud.

Honest privacy note: free-tier models on OpenRouter have **weaker
privacy terms** than paid ones, so the privacy rule matters even
more here — secrets never leave your PC, PII is redacted before
anything is sent, and the provider still sees the scrubbed prompt it
answers. If that bothers you, use `AI_OS_MODE=local` and keep
everything on your own machine.

### Free cloud rotation — no subscription (free tiers do have daily caps)

One free model alone always has a cap, so the engine does not bet on
just one. Cloud attempts walk an **ordered rotation of free models**,
biggest/smartest first, and each one is tried once, in order:

1. **OpenRouter — NVIDIA Nemotron 3 Ultra** (`nvidia/nemotron-3-ultra-550b-a55b:free`, 550B/55B, 1M context)
2. **Groq — OpenAI gpt-oss-120b** (`openai/gpt-oss-120b`, 120B, 131K context)
3. **OpenRouter — NVIDIA Nemotron 3.5 Super VL** (`nvidia/nemotron-3.5-super-vl:free`, 120B/12B, 1M context)
4. **OpenRouter — Google Gemma 4 31B** (`google/gemma-4-31b-it:free`, 31B, 262K context)
5. **OpenRouter — Recursive Flint 1.1** (`recursive/flint-v1.1:free`, ~40B/2.5B, 262K context, built for coding)

Then local Ollama, then the labelled mock. All five models were
verified against their providers' own sources on 2026-12-05
(OpenRouter's models API, Groq's rate-limits docs). Only providers
you actually added a free key for are ever tried — all OpenRouter
models share your one OpenRouter key, Groq needs its own free key:

```bash
# Add your free Groq key while the kernel is running (no card needed)
curl -X POST http://localhost:3000/api/keys \
  -H "Content-Type: application/json" \
  -d '{"provider": "groq", "key": "<your-free-groq-key>", "apiUrl": "https://api.groq.com/openai/v1", "priority": 5}'
```

How it behaves when a limit is hit: a **429 or 5xx** from one entry
moves on to the next, once each, with no retry loop. A provider that
just rate-limited you is skipped for a **60-second cooldown** (kept in
memory only, never written to disk). If every cloud entry is out, local
Ollama answers and the response says honestly which backend answered
and why (`reason: "cloud-rate-limited"`). The response never pretends
a fallback answer came from Nemotron.

**The honest limit, stated plainly:** OpenRouter's **50/day free cap
is per account, shared across ALL its `:free` models** — rotating
between OpenRouter models routes around a *saturated* model, but it
does not give you 50 more requests a day. Groq is the step that adds
real daily capacity: its own separate quota of **30 requests/min,
1,000 requests/day, 8,000 tokens/min, 200,000 tokens/day** (the token
cap is the binding one in practice — roughly 40–60 long answers a
day). And the only truly unlimited option is **local Ollama** — it has
no cap at all, which is why it is the base of the OS, not a backup.
`/api/ai/status` reports the rotation as `cloudProviders`, a list of
`{provider, model, available}` — so you can see at a glance which
free brains are ready and which are cooling down.

### The privacy rule, in plain words

Before **any** prompt goes to the cloud, PrivacyAI scrubs it:

- **Secrets stay local, always.** If the prompt contains an API key,
  a password, a private key, a card number or an SSN, it is answered
  by your local Ollama model and the cloud is never called — even in
  cloud mode, where the request fails clearly instead.
- **Everyday private details are redacted.** Email addresses and
  phone numbers are replaced with `[REDACTED:EMAIL]` /
  `[REDACTED:PHONE]` before the prompt leaves your PC.
- **If there is no PrivacyAI layer, there is no cloud.** The engine
  stays local rather than sending an unscrubbed prompt anywhere.

One honest limit: the provider whose model answers a prompt **must
see the prompt it processes** — encryption cannot hide the question
from the company answering it. What the scrubbing guarantees is that
the cloud only ever sees a cleaned prompt, never your secrets, and
nobody besides that provider (nobody on your network, nobody who
steals your key file) sees the key or the original prompt.

### Checking which backend answered

```bash
curl http://localhost:3000/api/ai/status
```

- `"mode": "hybrid", "backend": "cloud", "cloudConfigured": true` —
  the last answer came from the cloud provider named in
  `cloudProvider` / `cloudModel`.
- `"backend": "ollama"` — answered locally by Ollama.
- `"backend": "mock"` — Ollama is down and no cloud was used.
- `cloudConfigured` is a boolean only — the key value (or any part
  of it) is never shown. Each `/api/chat` reply also carries
  `backend`, `mode` and `scrubbed` (whether the prompt was redacted
  before sending).

## 🚀 Create Bootable USB/ISO (boot for real from USB)

This builds a real bootable image — Alpine Linux + Limine + Node +
this app, auto-starting at boot. Booting it gives you a text console
on the PC (tty1 auto-logs in as root; change the password on first
boot) and the dashboard over the network at `http://<pc-ip>:3000/`
from another device. There is no graphical desktop on the booted
image yet, AI answers are labelled mock until you add an API key or
Ollama, and real hardware is untested by us (QEMU BIOS + UEFI boot is
verified; Secure Boot must be off). Full honest detail, limits, and
step-by-step flashing instructions are in [BOOT.md](BOOT.md).

### Windows (requires WSL2 with Ubuntu)

```powershell
npm run build:usb:windows
```

### Linux/macOS (requires root/sudo for the chroot mounts)

```bash
npm run build:usb
```

This creates in `output/` (gitignored — images are never committed):

- `ai-os-kernel.img` — raw USB disk image (~2 GB); flash this to a
  2 GB+ stick with balenaEtcher, or Rufus in **DD Image mode**.
  ⚠️ Flashing wipes the stick.
- `ai-os-kernel.iso` — bootable ISO (~1.4 GB) for VirtualBox/VMware/
  QEMU/DVD. Changes on the ISO are lost on reboot; the USB image
  persists.
- `ai-os-kernel.root-password.txt` — this image's random root
  password (also printed once at the end of the build). Keep private,
  never commit. There is no shared default password and no API keys
  are baked into the image.

### Write to USB

balenaEtcher or Rufus DD mode is recommended (see BOOT.md). Fallbacks:
`sudo ./scripts/write-usb.sh /dev/sdX` on Linux/macOS, or
`.\scripts\write-usb.ps1 -Device E:` in admin PowerShell with your
stick's real drive letter. Both refuse system disks and ask for `YES`.

### Test in VM first (optional)

```bash
qemu-system-x86_64 -cdrom output/ai-os-kernel.iso -m 2G -netdev user,id=n0,hostfwd=tcp::3000-:3000 -device e1000,netdev=n0
qemu-system-x86_64 -drive file=output/ai-os-kernel.img,format=raw -m 2G -netdev user,id=n0,hostfwd=tcp::3000-:3000 -device e1000,netdev=n0
```

Then open http://localhost:3000/ on the host.

## Usage

### Start AI OS Kernel
```bash
npm start
```

### Development Mode
```bash
npm run dev
```

### Scan WiFi Networks
```bash
npm run wifi-scan
```
A real scan via `nmcli` on Linux / `netsh wlan` on Windows (the same code
behind the dashboard WiFi widget and `/api/wifi/*`). If NetworkManager/the
WLAN service or a WiFi adapter is missing, it prints why instead of inventing
networks. Connecting works from the dashboard widget or
`POST /api/wifi/connect` (authenticated; the password is never logged or
stored — on Linux it is fed to `nmcli --ask` on stdin, on Windows it lives
only in a temporary profile file that is deleted right after use). Open and
WPA/WPA2/WPA3-passphrase networks are supported; enterprise (802.1X) logins
are not. Success is only reported after a status check confirms the PC is
actually connected to that SSID.

### Music
Put audio files (mp3, wav, ogg, flac, m4a) in your `~/Music` folder — or set
`AI_OS_MUSIC_DIR` to another folder — and the dashboard Music widget lists
and plays them (subfolders included, capped at 1000 tracks). Files are
streamed by scanned track id only; absolute paths are never exposed by the
API, and symlinks pointing outside the music folder are ignored.

### Check Hardware Info
```bash
npm run hw-info
```

## AI-Powered Customization

You can tell the AI how you want the dashboard to look, and it applies that right away. Bigger computer-wide setup requests currently produce an honest plan only — nothing outside the dashboard is changed yet.

### 🎨 The dashboard is yours — themes, widgets, and restyle requests

There is no fixed look. Everything on the dashboard is a **widget** — games, clock, AI chat, music, system stats, apps, WiFi — and you can add, move, resize, or remove any of them, right on the page or through the API. Your layout is saved to `configs/layout.json` and restored on boot.

**Visual Theme Editor** — click **🎨 Customize** (or Add a widget → Customize). No JSON needed: preset gallery (Minimal Dark, Light, Console, Neon, Cozy Warm, Forest, Ocean, Mono/Terminal, Pastel), live-preview color pickers (background/surface/accent/text/muted/border), system font stacks, text size, spacing/density, corner radius/tile shape, shadow, glow, widget transparency, animations on/off + speed, and backgrounds — solid, gradient, pattern, or **your own wallpaper image** (downscaled in the browser, stored only on this PC in `configs/wallpaper/`, blur/dim controls, never embedded in exported themes). Contrast warnings appear below 4.5:1 but never block your own look. Save/duplicate/delete/export/import named themes.

**Layout freedom** — in the same widget: column count (Auto/2–6), show/hide widget headers and controls (the toolbar Customize button is always your way back), dashboard title and greeting, 12/24-hour clock, date format, rename any widget, and widget sizes small→medium→large→xlarge→wide. Existing saved layouts keep working and gain defaults automatically.

**Themes** are plain settings files (colors, font, spacing, tile shape, background) — no artwork, no logos — so a theme is a single shareable JSON file:

```bash
# List themes (built-ins: minimal-dark, light, console, neon, cozy-warm, forest, ocean, mono-terminal, pastel)
curl http://localhost:3000/api/themes

# Apply one live — no restart
curl -X POST http://localhost:3000/api/themes/apply \
  -H "Content-Type: application/json" \
  -d '{"themeId": "console", "apiKey": "your-api-key"}'

# Export a theme to share it, import one someone sent you
curl http://localhost:3000/api/themes/light/export
curl -X POST http://localhost:3000/api/themes/import \
  -H "Content-Type: application/json" \
  -d '{"theme": { ... }, "apiKey": "your-api-key"}'
```

Make your own theme in the editor, or by copying an exported JSON file, changing the colors, and importing it — user themes live in `configs/themes/` and are never committed. Every value is validated/clamped server-side; unknown fields (including any custom CSS) are stripped on import, so a shared theme can never inject code. That is also why there is no custom-CSS box: safely sanitizing arbitrary CSS from imported files is not something we can promise, and the editor covers colors/fonts/spacing/shape/background/opacity/animation without it. `POST /api/layout/reset` restores the shipped default look and layout.

**Ask the AI to restyle it** — just say it in chat (works offline, no cloud call, the parser runs locally):

```bash
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "make it dark", "apiKey": "your-api-key"}'
```

Understood phrases include: "make it dark", "make it light", "make it minimal" / "no clutter", "make it purple with big rounded tiles", "cozy warm theme", "neon", "forest", "minimal no animations", "games huge", "bigger text", "compact", "transparent widgets", "hide the headers", "put my games on the front screen", "hide/show the games", "make it look like a console", and "reset the layout". Questions, negations, quotes, and reported speech ("my friend told me to make it purple") stay normal chat. The reply says what changed. Anything else is treated as a normal chat message.

**Games on the front screen:** the games widget scans for games actually installed on the machine — Steam libraries (`steamapps/common`) and Linux `.desktop` files in the Game category — and turns each one into a launchable tile (`GET /api/games`, `POST /api/games/launch`). If nothing is found it says so honestly instead of showing fake games. Launching only ever runs a path found by the scan itself, never a path from a request, and always without a shell. On Windows, games come from Steam only (Start Menu shortcuts are not parsed).

A note on console-style layouts: the built-in "Console" theme is a game-tiles-first layout inspired by the *idea* of a console menu. It ships no console maker's artwork, logos, fonts, or names — those are not ours to distribute. If you want it to feel like a specific console, make your own theme with your own images on your own machine.

### 🧩 Custom panels — ask the AI to make you buttons

Beyond themes and widgets, you can ask the AI to **make you a small panel** — a card on the side with buttons that flip real settings:

```bash
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "make me a panel with buttons for dark mode and games first", "apiKey": "your-api-key"}'
```

Understood requests include: "make me a panel with buttons for dark mode and games first", "make a small panel on the side for performance", "add buttons to switch themes". The panel appears on the dashboard as a card, its buttons work when clicked, and you can move, resize, or delete it like any other widget — deleting the card deletes the panel. Your panels are saved as JSON files under `configs/panels/` and restored on boot.

**What a button can do — the allowlist, in plain words.** A panel is a definition (JSON), not code, and a button may only do one of these:

- Apply a theme (dark / light / console)
- Apply a layout preset (games-first, or minimal — only chat and clock)
- Show or hide a named widget
- Switch the AI mode (local / hybrid / cloud)
- Turn lightweight mode on or off — animations off and the dashboard status refresh slows from every 3s to every 10s (the "don't lag my PC" switch, saved in `configs/performance.json`, also at `GET/POST /api/performance`; the profile's `modelSize` field is a saved preference only — local model choice is still by RAM / `OLLAMA_MODEL` for now)
- Mute — honest stub: there is no audio backend yet, so the button says so instead of pretending
- Re-scan for installed games
- Reset the layout to default

That is the whole list. A button cannot run a command, install anything, open a URL, change a password, or touch a key. If you ask for a button outside the list — say, "install Steam" — the AI says so plainly and makes the panel with only the allowed buttons (or none, with an explanation). Definitions are validated server-side too: `POST /api/panels` with an unknown action is a 400 and is never stored. `GET /api/panels`, `DELETE /api/panels/:id`, and `POST /api/panels/:id/action` (with a button id) work the same way. This is a general system, not a fixed panel — there is no hardcoded "optimization panel" shipped with the OS; performance-style buttons are just one example of what you can ask for.

### Set up a workspace
```bash
# Coding setup
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "Make my computer a coding environment", "apiKey": "your-api-key"}'

# Gaming setup
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "Set up my computer for gaming", "apiKey": "your-api-key"}'
```

### Use presets
```bash
# Get available presets
curl http://localhost:3000/api/presets

# Apply coding preset
curl -X POST http://localhost:3000/api/preset/apply \
  -H "Content-Type: application/json" \
  -d '{"preset": "coding", "apiKey": "your-api-key"}'
```

### Available Presets
- **coding** - Developer setup with VSCode, terminal, browser, Docker
- **gaming** - Gaming-optimized environment with Steam, Discord
- **media** - Media center for streaming and music
- **education** - Study and research optimized setup
- **creative** - Art and design studio (GIMP, Krita, Blender)
- **productivity** - Work-focused setup with email, calendar

### Voice AI + command permissions

Click **🎤 Talk** in AI Chat and speak — or type, same pipeline either
way. Requests like these map to allowlisted commands:

- "Make it dark" / "Put my games on the front screen" (dashboard)
- "Play music" / "Pause the music" / "Volume up" / "Mute" / "What's playing?" (media — volume is the dashboard player only, never your OS master volume)
- "Remind me in 10 minutes to stretch" / "Set a timer for 2 hours" / "What are my reminders?" (reminders)
- "What WiFi networks are there?" (network scan)
- "Open calculator" / "Lock my screen" (system actions — asks first)
- "Shut down my computer" (power — **off by default**; enable it in
  the Permissions widget, and it still asks first, button only)

Rules that always apply: only fixed allowlisted commands can run
(never arbitrary shell/binary/path, never anything the AI model
invents), each category can be toggled in the **Permissions**
widget, consequential actions need a confirm-button tap (saying
"yes" never confirms), and every execution is written to a local
audit log. Full model: [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

Speech recognition needs Chrome or Edge; Firefox/Safari/iOS get an
honest unsupported message. Spoken replies are off by default —
toggle **Read replies** in the chat widget.

### Customize desktop directly
```bash
curl -X POST http://localhost:3000/api/desktop/customize \
  -H "Content-Type: application/json" \
  -d '{
    "layout": "single-monitor",
    "apps": ["vscode", "terminal", "browser"],
    "wallpaper": "my-wallpaper.jpg",
    "apiKey": "your-api-key"
  }'
```

## API Endpoints

All endpoints are available at `http://localhost:3000/api/`

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/health | Health check |
| GET | /api/hardware | Get hardware info |
| GET | /api/ai/status | Get AI model status |
| GET | /api/presets | Get available customization presets |
| GET | /api/wifi/status | Real WiFi status (`available:false` + reason when no tool/adapter; never mock) |
| GET | /api/wifi/scan | Real WiFi scan (nmcli/netsh); empty list + reason when unavailable |
| POST | /api/wifi/connect | Connect to a network (auth required; 501 unavailable, 502 failed, success only once verified) |
| GET | /api/music | List local music files by track id (`?refresh=1` rescans; no absolute paths) |
| GET | /api/music/:id/stream | Stream a scanned track with Range support (seeking); ids only, never paths |
| POST | /api/chat | Send message to AI (supports customization requests) |
| POST | /api/key | Set API key (backward compatible) |
| POST | /api/keys | Add new API key (multi-key mode) |
| GET | /api/keys | List all configured API keys |
| DELETE | /api/keys/:id | Remove an API key |
| POST | /api/keys/:id/test | Test an API key |
| GET | /api/providers | Get available providers and models |
| GET | /api/permissions | Command permission categories, allowlisted commands, recent activity (auth) |
| POST | /api/permissions | Toggle a permission category (auth) |
| POST | /api/commands/execute | Run an allowlisted command if its category is on (auth; may return confirmation-required) |
| POST | /api/commands/confirm | Confirm a pending consequential command with its single-use token (auth) |
| GET/POST | /api/reminders | List/create reminders (auth; POST {text, delayMs} or {text, dueAt}) |
| POST/DELETE | /api/reminders/:id/done, /api/reminders/:id | Mark done/undo, delete (auth) |
| POST | /api/preset/apply | Apply a preset configuration |
| POST | /api/desktop/customize | Customize desktop layout directly |

### Multi-Key Encryption

All API keys are encrypted using **AES-256-GCM** with **PBKDF2** key derivation (100,000 iterations). 

When adding keys:
```bash
curl -X POST http://localhost:3000/api/keys \
  -H "Content-Type: application/json" \
  -d '{"provider": "openai", "key": "sk-your-key-here", "apiUrl": "https://api.openai.com/v1", "priority": 5}'
```

### Company API Key Isolation

When using a company API key, prompts are automatically encrypted before transmission:
```bash
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "process company data", "keyId": "key-uuid", "isCompany": true}'
```

See [TERMS_OF_SERVICE.md](TERMS_OF_SERVICE.md) and [PRIVACY_POLICY.md](PRIVACY_POLICY.md) for details.

## Hardware Requirements

| Performance Score | Recommended Model | RAM | Storage |
|-------------------|-------------------|-----|---------|
| 100+ | Llama-3 70B | 32GB+ | 1TB+ |
| 70-99 | Llama-3 8B | 16GB | 500GB |
| 40-69 | Llama-3 1B | 8GB | 250GB |
| <40 | Phi-2 | 4GB | 100GB |

## Development Roadmap

- [x] Web-based UI dashboard
- [x] Voice AI (push-to-talk + optional spoken replies; Chrome/Edge speech recognition)
- [x] AI command permissions (fixed allowlist, category toggles, confirm-first consequential actions, audit log — see docs/PERMISSIONS.md)
- [x] Reminders & timers (widget + chat/voice intent, due banner, opt-in browser notifications, local storage)
- [ ] Wake word — deliberately not shipped: always-listening is a privacy and performance cost; push-to-talk stays
- [x] **Bootable USB/ISO creation (bare metal boot)**
- [ ] Docker containerization
- [x] Local AI inference engine (Ollama-backed, with mock fallback)
- [x] Hybrid cloud + local engine (cloud first when safe, sensitive prompts stay local)
- [ ] Mobile app companion
- [x] Plugin system (basic plugin manager + example plugin; plugins are set up then initialized at boot — no plugin discovery/loading from disk yet)
- [x] Fully customizable dashboard (widget layout you can move/resize/remove, shareable theme files, games row from installed games, AI restyle requests in plain words)
- [ ] Cross-platform support (Windows, macOS, Linux)

## Project Structure

```
ai-os-kernel/
├── package.json          # Project configuration
├── README.md             # This file
├── configs/
│   └── default.json      # Configuration file
├── public/               # Static files
│   ├── html/
│   └── assets/
├── scripts/
│   ├── hw-info.js              # Hardware detection script
│   ├── wifi-scan.js            # WiFi scanner
│   ├── build.js                # Build script
│   ├── build-bootable-simple.js # Bootable USB/ISO builder (Linux/macOS/WSL2)
│   ├── create-bootable-usb-windows.js # Bootable builder for Windows (WSL2)
│   ├── write-usb.sh            # Write USB image (Linux/macOS)
│   └── write-usb.ps1           # Write USB image (Windows PowerShell)
├── src/
│   ├── api-client.js     # JavaScript API client
│   ├── core/
│   │   ├── kernel.js     # Main entry point
│   │   └── api.js        # REST API endpoints
│   ├── hardware/
│   │   └── detector.js   # Hardware detection
│   ├── ai/
│   │   └── loader.js     # AI model loading
│   ├── network/
│   │   └── manager.js    # Real WiFi (nmcli/netsh, honest unavailable states)
│   ├── music/
│   │   └── library.js    # Music folder scan + Range streaming by track id
│   ├── personalization/
│   │   └── personalizer.js  # COMPUTER CUSTOMIZATION AI
│   ├── execution/
│   │   └── command-runner.js  # Latent, hardened, NOT wired into server
│   ├── ui/
│   │   ├── dashboard.html # Web dashboard
│   │   └── assets/       # CSS, images, icons
│   └── voice/
│       └── voice-controller.js # Voice recognition
├── tests/
│   ├── setup.js
│   └── kernel.test.js
└── .gitignore
```

## Starting the Dashboard

```bash
npm run dashboard
```

This will:
1. Start the AI OS kernel server
2. Open the web dashboard in your browser
3. Enable full AI-powered computer customization

## License

ISC

## Legal Documents

This project includes comprehensive legal documentation:

- **[Terms of Service](TERMS_OF_SERVICE.md)** - Usage terms, API key policies, liability limitations
- **[Privacy Policy](PRIVACY_POLICY.md)** - Data handling, encryption guarantees (AES-256-GCM), GDPR/CCPA compliance
- **[Disclaimer](DISCLAIMER.md)** - No warranty, AI limitations, third-party service disclaimers

### Key Security Features

- **Multi-Key Encryption** - All API keys encrypted with AES-256-GCM + PBKDF2 (100k iterations)
- **Company API Key Isolation** - Prompts encrypted before transmission to protect company data
- **AI Tampering Protection** - Core system files protected from AI modifications

## Windows Installer

A GUI installer for Windows that flashes AI OS to USB drives:

- **Location**: `installer/` directory
- **Features**: USB auto-detection, username/password setup, progress tracking
- **Build**: `cd installer && npm install && npm run build:portable`

See [INSTALLER_BUILD.md](INSTALLER_BUILD.md) for detailed build instructions.