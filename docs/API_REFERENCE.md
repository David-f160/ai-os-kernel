# AI OS API Reference

Complete documentation for the AI OS Kernel API.

## Base URL
```
http://localhost:3000/api
```

## Authentication
Include your API key in the `X-API-Key` header or in the request body.

```javascript
const API_KEY = 'your-api-key';

// Option 1: Header
fetch(url, {
  headers: { 'X-API-Key': API_KEY }
})

// Option 2: Body
fetch(url, {
  method: 'POST',
  body: JSON.stringify({ apiKey: API_KEY, ... })
})
```

During first-run bootstrap (no key configured yet) authenticated
endpoints are open so the first key can be created; once any key
exists, auth is required. Read endpoints split into two groups:

- **Authenticated reads** (reveal this PC / the user's stuff):
  `/api/hardware`, `/api/wifi/status`, `/api/wifi/scan`, `/api/music`,
  `/api/games`, `/api/panels`, `/api/keys`, `/api/providers`.
- **Open reads** (needed to render the dashboard before unlock, and
  reveal nothing beyond the look/settings names): `/` and the static
  UI files, `/api/themes`, `/api/themes/:id/export`, `/api/layout`,
  `/api/presets`, `/api/performance`, plus two stripped-down ones —
  `/api/health` (status + timestamp only) and `/api/ai/status`
  (backend/model/provider names only, never the Ollama host URL or
  any key material). `/api/music/:id/stream` is open because an
  `<audio>` element cannot send an auth header and the key must never
  go in a URL; instead track ids are salted with a per-install
  secret, so an id is an unguessable capability that only the
  authenticated track list reveals.

## Endpoints

### Health Check
**GET** `/api/health`

Check if the AI OS is running.

```bash
curl http://localhost:3000/api/health
```

Response:
```json
{
  "status": "healthy",
  "timestamp": "2024-01-15T10:00:00.000Z"
}
```

### Hardware Information
**GET** `/api/hardware` (authenticated)

Get detailed hardware information.

```bash
curl http://localhost:3000/api/hardware
```

Response:
```json
{
  "status": "ok",
  "hardware": {
    "cpu": "Intel Core i7",
    "cores": 8,
    "ram": 16,
    "storage": 512,
    "gpu": "NVIDIA RTX 3070",
    "os": "Windows 11",
    "architecture": "x64",
    "score": 120
  }
}
```

### AI Status
**GET** `/api/ai/status`

Get the status of the loaded AI model.

```bash
curl http://localhost:3000/api/ai/status
```

Response:
```json
{
  "status": "running",
  "model": "llama-3-8b",
  "version": "1.0.0"
}
```

### Chat with AI
**POST** `/api/chat`

Send a message to the AI. Supports natural language computer customization.

```bash
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Make my computer a coding environment",
    "apiKey": "your-api-key"
  }'
```

The AI can understand requests like:
- "Make my computer a coding environment"
- "Set up my computer for gaming"
- "Optimize for media consumption"
- "Create a creative workspace"

### Multi-Key Encryption

All API keys are encrypted using **AES-256-GCM** with **PBKDF2** key derivation (100,000 iterations). This ensures company API keys remain secure.

When using company API keys, prompts are automatically encrypted before transmission to protect sensitive data.

### WiFi Status
**GET** `/api/wifi/status` (authenticated)

Real WiFi status from the platform tool (`nmcli` on Linux, `netsh wlan` on
Windows). There is no mock data: when the tool, service or adapter is
missing — or on macOS, where WiFi control is not implemented yet — the
response says `available: false` with a plain `reason`. Signal is a
percentage (0-100), as both tools natively report it.

```bash
curl http://localhost:3000/api/wifi/status
```

Response (connected):
```json
{
  "available": true,
  "connected": true,
  "ssid": "ExampleNet",
  "signal": 77,
  "security": "WPA2",
  "channel": 6,
  "ip": "192.168.1.42",
  "backend": "nmcli",
  "platform": "linux",
  "reason": null
}
```

Response (unavailable):
```json
{
  "available": false,
  "connected": false,
  "ssid": null,
  "signal": null,
  "security": null,
  "channel": null,
  "ip": null,
  "backend": "nmcli",
  "platform": "linux",
  "reason": "No WiFi adapter found on this machine"
}
```

### WiFi Scan
**GET** `/api/wifi/scan` (authenticated)

Real scan for nearby networks (duplicate SSIDs collapse to the strongest
access point; hidden networks with no SSID are skipped). When WiFi is
unavailable this returns `available: false`, an empty `networks` list and a
`reason` — never invented networks.

```bash
curl http://localhost:3000/api/wifi/scan
```

Response:
```json
{
  "available": true,
  "backend": "nmcli",
  "platform": "linux",
  "networks": [
    { "ssid": "ExampleNet", "signal": 77, "security": "WPA2", "secured": true, "channel": 6, "connected": true },
    { "ssid": "Cafe", "signal": 50, "security": "Open", "secured": false, "channel": 11, "connected": false }
  ],
  "reason": null
}
```

### WiFi Connect
**POST** `/api/wifi/connect` (authenticated)

Connect to an open or WPA/WPA2/WPA3-passphrase network. Enterprise
(802.1X) logins are not supported. The password (8-63 chars; omit it for an
open network) is never logged, stored or echoed back: on Linux it is fed
to `nmcli --ask` on stdin, on Windows it is placed in a temporary WLAN
profile file that is deleted immediately after use. Success is only
reported after a follow-up status check confirms the PC is connected to
that SSID. Errors: `400` invalid SSID/password, `401` auth required,
`501` WiFi unavailable/not implemented on this platform, `502` the
connection attempt failed (wrong password, network gone, ...).

```bash
curl -X POST http://localhost:3000/api/wifi/connect \
  -H "Content-Type: application/json" \
  -H "X-API-Key: your-api-key" \
  -d '{
    "ssid": "ExampleNet",
    "password": "your-wifi-password"
  }'
```

Response:
```json
{
  "success": true,
  "connected": true,
  "ssid": "ExampleNet",
  "backend": "nmcli",
  "platform": "linux",
  "message": "Connected to \"ExampleNet\"",
  "ip": "192.168.1.42"
}
```

### Music List
**GET** `/api/music` (authenticated, `?refresh=1` to rescan)

Lists audio files (mp3, wav, ogg, flac, m4a) found recursively in the
music folder: `AI_OS_MUSIC_DIR` if set, otherwise `~/Music`. Capped at
1000 tracks (`truncated: true` when capped). Absolute paths are never
exposed — tracks are named by scanned `id` only, and symlinks pointing
outside the music folder are ignored. A missing folder returns
`available: false` with a `reason`; an empty folder returns
`available: true` with zero tracks and an explanatory `note`. This is
local files only — no streaming service is involved.

```bash
curl http://localhost:3000/api/music
```

Response:
```json
{
  "available": true,
  "folderName": "Music",
  "source": "default",
  "tracks": [
    { "id": "0123456789abcdef", "title": "First Song", "folder": "Album", "format": "mp3", "sizeBytes": 3456789 }
  ],
  "truncated": false,
  "reason": null,
  "note": null
}
```

### Music Stream
**GET** `/api/music/:id/stream`

Streams one scanned track by id (never by path — unknown or
traversal-shaped ids are `404`). Ids are salted with a per-install
secret (`configs/.music-id-salt`), so they cannot be guessed from
filenames; only the authenticated track list reveals them. Supports single-range `Range` requests
(`206` + `Content-Range`) so players can seek; unsatisfiable ranges are
`416`. `HEAD` returns headers only.

```bash
curl -H "Range: bytes=0-1023" http://localhost:3000/api/music/0123456789abcdef/stream
```

### Get Presets
**GET** `/api/presets`

Get all available customization presets.

```bash
curl http://localhost:3000/api/presets
```

Response:
```json
{
  "presets": [
    {
      "name": "coding",
      "description": "Developer setup",
      "desktop": { /* ... */ }
    }
  ]
}
```

### Apply Preset
**POST** `/api/preset/apply`

Apply a preset configuration.

```bash
curl -X POST http://localhost:3000/api/preset/apply \
  -H "Content-Type: application/json" \
  -d '{
    "preset": "coding",
    "apiKey": "your-api-key"
  }'
```

Available presets:
- `coding` - Developer setup
- `gaming` - Gaming environment
- `media` - Media center
- `education` - Study setup
- `creative` - Creative studio
- `productivity` - Work setup

### Customize Desktop
**POST** `/api/desktop/customize`

Directly customize your desktop.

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

### Set API Key (Single-Key Mode)
**POST** `/api/key`

Set your API key for authentication (backward compatible single-key mode).

```bash
curl -X POST http://localhost:3000/api/key \
  -H "Content-Type: application/json" \
  -d '{"apiKey": "sk-your-openai-key"}'
```

### Multi-Key Management

#### List All API Keys
**GET** `/api/keys`

List all configured API keys (IDs only, keys are encrypted and never returned).

```bash
curl http://localhost:3000/api/keys
```

Response:
```json
{
  "keys": [
    {
      "id": "uuid-here",
      "provider": "openai",
      "apiUrl": "https://api.openai.com/v1",
      "createdAt": "2024-01-15T10:00:00.000Z",
      "lastUsed": "2024-01-15T11:30:00.000Z",
      "enabled": true,
      "priority": 5
    }
  ]
}
```

#### Add a New API Key (Multi-Key Mode)
**POST** `/api/keys`

Add a new API key to the multi-key management system.

```bash
curl -X POST http://localhost:3000/api/keys \
  -H "Content-Type: application/json" \
  -d '{
    "provider": "openai",
    "key": "sk-your-openai-key",
    "apiUrl": "https://api.openai.com/v1",
    "priority": 5
  }'
```

Response:
```json
{
  "message": "API key added successfully",
  "keyId": "uuid-here",
  "provider": "openai"
}
```

#### Remove an API Key
**DELETE** `/api/keys/:id`

Remove an API key by its ID.

```bash
curl -X DELETE http://localhost:3000/api/keys/uuid-here
```

Response:
```json
{
  "message": "API key removed successfully"
}
```

#### Test an API Key
**POST** `/api/keys/:id/test`

Test an API key by making a simple API call.

```bash
curl -X POST http://localhost:3000/api/keys/uuid-here/test
```

Response:
```json
{
  "success": true,
  "provider": "openai",
  "status": 200
}
```

#### Get Available Providers and Models
**GET** `/api/providers`

Get all available AI providers with their models and specifications.

```bash
curl http://localhost:3000/api/providers
```

Response:
```json
[
  {
    "id": "openai",
    "name": "OpenAI",
    "models": [
      { "name": "gpt-4.1", "maxTokens": 16000, "score": 150 },
      { "name": "gpt-4", "maxTokens": 8000, "score": 140 },
      { "name": "gpt-3.5-turbo", "maxTokens": 4000, "score": 100 }
    ]
  },
  {
    "id": "anthropic",
    "name": "Anthropic",
    "models": [
      { "name": "claude-3-opus-20240229", "maxTokens": 200000, "score": 150 },
      { "name": "claude-3-sonnet-20240229", "maxTokens": 40000, "score": 120 },
      { "name": "claude-3-haiku-20240307", "maxTokens": 100000, "score": 80 }
    ]
  }
]
```

## JavaScript Client

```javascript
import { AIOSClient, PRESETS, DESKTOP_LAYOUTS, THEMES } from './src/api-client.js';

const client = new AIOSClient('http://localhost:3000/api', 'your-api-key');

// Check health
const health = await client.getHealth();

// Get hardware info
const hw = await client.getHardwareInfo();

// Chat with AI
const response = await client.chat('Make my computer a coding environment');

// Apply preset
await client.applyPreset(PRESETS.CODING);

// Customize desktop
await client.customizeDesktop({
  layout: DESKTOP_LAYOUTS.SINGLE_MONITOR,
  apps: ['vscode', 'terminal'],
  wallpaper: 'wallpaper.jpg'
};
```

## Error Responses

```json
{
  "error": "Description of the error"
}
```

Common errors:
- `401` - Invalid API key
- `400` - Invalid request parameters
- `500` - Internal server error
- `503` - Service unavailable (AI not loaded)
- `501` - Not available on this machine/platform (e.g. no WiFi adapter)
- `502` - Upstream/tool failure (e.g. WiFi connect attempt failed)
- `429` - Rate limited (see below); body includes `retryAfterSeconds` and a `Retry-After` header

## Rate Limiting

The local API rate-limits per client address (in-memory, fixed 60-second
windows) so a runaway script or a guessing attack cannot hammer key
management or burn cloud free-tier quota: sensitive key endpoints
20/min, chat 30/min, other mutations 120/min, dashboard reads
1200/min. Twenty wrong credentials in 5 minutes temporarily blocks
mutations, key-list reads and the authenticated sensitive reads
(hardware/WiFi/music/games/panels, which also count against the
120/min mutation bucket); plain open dashboard reads stay up, and a
missing key never counts. Tune or disable via environment variables:
`AI_OS_RATE_LIMIT=off`, `AI_OS_RATE_LIMIT_WINDOW_MS`,
`AI_OS_RATE_LIMIT_SENSITIVE_MAX`, `AI_OS_RATE_LIMIT_CHAT_MAX`,
`AI_OS_RATE_LIMIT_MUTATION_MAX`, `AI_OS_RATE_LIMIT_READ_MAX`,
`AI_OS_RATE_LIMIT_AUTH_FAIL_MAX`, `AI_OS_RATE_LIMIT_AUTH_FAIL_WINDOW_MS`
(a bucket max of `0` disables that bucket).

Resource caps: at most 50 custom themes, 50 panels, 50 vault keys,
20 layout widgets, and 16,000 characters per chat message. Existing
over-cap files are loaded, never deleted; only new creates are refused.
Provider response bodies are likewise capped (2 MiB streamed, then
cancelled) so a broken or hostile endpoint cannot exhaust memory.

Running two kernels at once: config writes are atomic (never
corrupt), and the key vault is lockfile-serialized with a reload
inside the lock, so saved keys cannot clobber each other across
processes. Layout/theme/panel/performance state is held in memory
per process and written whole, so across two kernels those settings
are last-writer-wins — run a single kernel for customization.
