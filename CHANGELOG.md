# Changelog

## 1.1.0 — 2026-12-14

"Make it real" release: the placeholders became real, the USB image
boots, and a fresh clone starts with one command.

### Added
- **Maximum customization** — visual Theme Editor with live preview
  (colors, system fonts, text size, density, radius, shadow/glow,
  widget opacity, animations), wallpaper/gradient/pattern
  backgrounds with blur/dim (images stay local, excluded from theme
  export), 6 new preset looks (Neon, Cozy Warm, Forest, Ocean,
  Mono/Terminal, Pastel), layout settings (columns, headers/controls,
  title/greeting, clock/date format, widget renames, xlarge size),
  and expanded plain-words restyle ("make it purple with big rounded
  tiles", "games huge", "minimal no animations"). Custom CSS
  deliberately not shipped: imported themes strip unknown fields so
  shared themes can never inject code.
- **Real WiFi** — status/scan/connect via `nmcli` (Linux) and
  `netsh wlan` (Windows), verified connect, honest unavailable states
  when no tool/adapter exists. No demo networks anywhere.
- **Real Music** — plays your own mp3/wav/ogg/flac/m4a files from
  `~/Music` (or `AI_OS_MUSIC_DIR`) in the dashboard with
  play/pause/next/prev/seek/volume and Range streaming by track id.
- **API Keys widget** — add/test/remove OpenRouter, Groq, OpenAI, or
  custom provider keys into the encrypted vault from the dashboard;
  rotation order visible; keys never shown back.
- **One-command quickstart** — `npm start` generates local secrets
  into `configs/secrets.env` (0600, gitignored) on first run and
  reuses them after. No manual env vars needed on your own PC.
- Masonry dashboard packing, Light theme fixes, honest AI status
  labels ("Demo AI (mock)" instead of fake "Online").
- **Voice AI** — push-to-talk in AI Chat (Chrome/Edge speech
  recognition, honest unsupported message elsewhere), live
  transcript, optional spoken replies (off by default). Voice uses
  the exact same pipeline as typed chat; no extra privileges, no
  wake word (always-listening rejected on privacy/performance).
- **Command permissions** — fixed allowlist only (never shell or
  arbitrary binary/path), per-category toggles in the Permissions
  widget, confirm-button-only consequential actions, power off by
  default, local audit log with no prompts/secrets/SSIDs/names.
  See docs/PERMISSIONS.md.
- **Reminders & timers** — dashboard widget + chat/voice intent
  ("remind me in 10 minutes to…"), due banner, opt-in browser
  notifications, local persistence, exact-match delete.
- Media voice follow-through: volume up/down/mute (dashboard
  player only), "what's playing?", play a scanned track by exact
  title.

### Fixed
- Auth bypass, vault self-destruction on a typo'd master key,
  PrivacyAI scrub gaps for real key formats, key-redirection via
  stored apiUrl, custom provider listed twice, generic cloud errors.
- Rotation: second-key failover, per-key cooldowns, chat deadline.
- Games tile could launch a game's uninstaller — excluded now.
- Bootable image: dashboard unreachable from the network (loopback
  bind in image), stale duplicate builders replaced by one canonical
  builder, builder no longer bakes your `configs/` (keys/layout)
  into shareable images.
- Rate limiting, resource caps, intent-parser false positives
  ("clean up my downloads" no longer restyles the dashboard).
- Latent `command-runner.js`/`boot-kernel.js` hardened and kept
  deliberately unwired.

### Verified
- First-boot console banner on the USB image (dashboard URL with the
  real LAN IP, AI status, free-key steps, shutdown) instead of a
  bare shell. A graphical kiosk browser was assessed and rejected:
  hundreds of MB and the heaviest thing on a weak PC, while the
  dashboard is a ~79 KB page a phone renders for free.
- Hardening round: provider response bodies capped at 2 MiB,
  reported speech ("my friend told me to make it dark") no longer
  restyles, hardware/WiFi/music/games/panels reads authenticated
  once a key exists, music track ids salted per install, vault
  mutations locked + reloaded so two processes can't drop keys.
- Performance: dashboard gzipped (76% smaller on the wire) with
  ETag revalidation, games/WiFi-status caching, clock/music/poll
  wake-ups reduced. Accessibility: landmarks, skip link, labels,
  focus, reduced motion, ≥4.5:1 contrast on builtin themes.
- 377 automated tests.
- USB image and ISO built and booted in QEMU (BIOS + UEFI): reaches
  the AI OS service, `/api/health` healthy, dashboard HTTP 200.
- Dashboard screenshot-verified desktop / Light / mobile.

### Honest limits
- Real hardware USB boot untested by us — only you can test on your PC.
- WiFi connect stub-tested; needs a real Windows/Linux machine check.
  WPA3-only/enterprise networks unsupported on Windows connect.
- AI answers are labelled mock until you add a free API key or run
  Ollama. Free cloud tiers have daily caps (rotation helps, the
  shared OpenRouter cap remains); local Ollama is the unlimited path.
- Booted image has a text console + web dashboard, no graphical
  desktop yet.
