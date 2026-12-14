# Voice AI + command permissions

Talk to your computer — and let it actually do things — without
handing an AI model a shell.

## How voice works

- **🎤 Talk** in AI Chat is push-to-talk: click, speak, click to
  stop. The transcript appears live, then goes through the exact
  same chat/command pipeline as typed text. Voice gets **no extra
  privileges**.
- Speech recognition uses the browser's Web Speech API and needs
  **Chrome or Edge**. Firefox, Safari, and iOS browsers get an
  honest unsupported message in the UI.
- **Read replies** (off by default) speaks assistant replies with
  the browser's speech synthesis; a Stop button appears while
  speaking.
- Privacy: depending on the browser, audio may be sent to the
  browser maker's speech service for recognition. AI OS itself
  stores no audio.

## Permission categories and defaults

Toggle these any time in the **Permissions** widget (Add a widget →
Permissions if your saved layout predates it). Settings persist in
`configs/permissions.json` on your PC only.

| Category | Default | Asks first? | What it covers |
|---|---|---|---|
| Dashboard | On | No | Themes, layout, panels via chat/voice |
| Media | On | No | Play/pause/next/previous music |
| Network scan | On | No | WiFi status and scan |
| Network connect | On | **Yes** | Connect to an open WiFi network (passwords are never accepted via commands — secured networks use the WiFi widget) |
| Apps | On | No | Launch scanned games/apps by id |
| System info | On | No | Read-only status summary |
| System actions | On | **Yes** | Open calculator/file manager/browser/terminal, lock screen |
| Reminders & timers | On | No | Create/list/delete reminders via chat/voice |
| Power | **Off** | **Yes, always** | Shutdown/restart/sleep — even when enabled, always confirm-button only |

Manual dashboard controls (theme picker, WiFi widget, game tiles,
reminders widget) are not gated: permissions control what the **AI**
may do, not what you may do.

Media commands include volume up/down/mute/unmute and "what's
playing" — volume controls the dashboard player only, never the OS
master volume. Reminders: "remind me in 10 minutes to…", "set a
timer for 2 hours", "what are my reminders?", "delete the stretch
reminder" (exact text match only; ambiguous matches are refused,
never guessed). Reminder text is stored locally and never written
to the audit log.

## Safety rules

- **Fixed allowlist only.** Every command is a named entry in a
  server-side registry with validated arguments and fixed
  per-platform program/argument arrays (`execFile`, never a shell).
  Chat/voice text and AI model output can never specify a binary,
  path, or shell command; unknown requests are refused with a list
  of what is allowed.
- **Server-side checks.** Permission, auth, and rate limits are
  enforced by the server on every execution — voice, chat, and
  buttons all go through the same gate.
- **Confirm first.** Consequential commands return a short-lived
  (~2 minute), single-use confirmation token bound to that exact
  command. Only tapping **Confirm** in the dashboard runs it;
  typing or saying "yes" never confirms. Turning a category off
  cancels pending confirmations.
- **No secrets in commands.** Password/token-shaped arguments are
  refused outright. WiFi passwords only ever go through the WiFi
  widget's password field.
- **Audit log.** Every command attempt is appended to
  `configs/command-audit.jsonl` (local only, gitignored): time,
  command id, source (voice/chat/button), result. No prompts,
  passwords, keys, SSIDs, game/track names, or reminder text are
  logged — counts and generic outcomes only. Recent activity shows
  in the Permissions widget.
- **Intent guards.** Reported speech ("my friend told me to shut
  down"), negations ("don't shut down", including quoted ones),
  and information questions ("does shutdown save power?") are
  treated as conversation, not commands. Multi-clause messages
  ("make it dark and shut down") do neither half and say so.
- **First-run lock.** Before first-run setup finishes and a key
  exists, power cannot be enabled and confirmation-required
  commands cannot run or be confirmed — the bootstrap window
  can't be used to arm shutdown.
- **No wake word.** Always-listening was assessed and deliberately
  not shipped: privacy cost plus a permanently hot microphone
  pipeline on weak PCs. Push-to-talk only.

## Platform notes

System actions/power use fixed commands per platform (Windows:
`calc.exe`, `explorer.exe`, `rundll32`, `shutdown.exe`; Linux:
common desktop apps, `xdg-open`, `systemctl`; macOS: `open -a …`,
`pmset`, System Events). If the program is missing or the platform
is unsupported, the command is refused plainly — never faked.
Windows/macOS paths are stub-tested; a real-machine check is the
honest remaining step.
