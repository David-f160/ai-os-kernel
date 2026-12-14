# AI OS Kernel v1.1.0 — release notes

**Talk to your computer.** Tell it how to look and what to show —
games on the front screen, widgets you move and resize, themes the
AI restyles for you. Free, no subscription: local Ollama, or free
API keys (OpenRouter/Groq/OpenAI/custom) in an encrypted vault that
rotates providers and auto-picks the best working model. Sensitive
prompts are scrubbed or kept local. It also builds a bootable USB
image that boots straight into the AI OS.

## Install

```bash
git clone https://github.com/David-f160/ai-os-kernel.git
cd ai-os-kernel
npm install
npm start        # open http://127.0.0.1:3000/
```

Or download the source zip from this release, unzip, `npm install`,
`npm start`. First run generates local secrets in
`configs/secrets.env` (private, gitignored). Add a free key in the
API Keys widget, or install Ollama for fully local answers.

## What's real in this release
- Customizable masonry dashboard, themes, custom panels, games
- Encrypted API-key vault + free-provider rotation, honest mock label
- Real WiFi (nmcli Linux / netsh Windows), real local Music player
- Bootable USB/ISO, QEMU-verified BIOS + UEFI (see BOOT.md)
- First-boot banner on the USB image console (dashboard URL + LAN
  IP, AI status, free-key steps); no graphical desktop by design —
  a kiosk browser would be the heaviest thing on a weak PC
- Hardening: capped provider responses, authenticated sensitive
  reads, salted music ids, multi-process-safe vault writes
- Faster dashboard (gzip + caching), accessibility pass
- Voice AI (push-to-talk, Chrome/Edge; spoken replies off by
  default) + command permissions (allowlist only, category
  toggles, confirm-first, power off by default, audit log)
- Reminders & timers widget with chat/voice intent and due banner
- Visual Theme Editor, wallpaper/gradient/pattern backgrounds, 6 new preset looks, layout settings (columns/title/greeting/clock/renames), expanded AI restyle
- 378 automated tests

## Honest limits
- Real hardware USB boot untested by us — your PC is the real test;
  Secure Boot must be off; booted image is console + web dashboard,
  no graphical desktop yet.
- WiFi connect is stub-tested; WPA3-only/enterprise unsupported on
  Windows connect; macOS WiFi control not implemented.
- Free cloud tiers have caps (OpenRouter's is shared per account);
  local Ollama is unlimited. AI is labelled mock until key/Ollama.
- Windows USB build needs WSL2; first run on a Windows PC is untested.

## Publishing this release (David)
The GitHub connector Muse uses can read releases but cannot create
one or upload assets, so this step is yours (2 minutes):
1. github.com/David-f160/ai-os-kernel → Releases → Draft a new release
2. Tag: `v1.1.0`, title: `AI OS Kernel v1.1.0 — make it real`
3. Paste this file's notes, attach `ai-os-kernel-v1.1.0.zip`
4. Publish when you're ready — announcing it anywhere is your call.
