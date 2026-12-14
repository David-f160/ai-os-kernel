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
  "uptime": 123.45,
  "timestamp": "2024-01-15T10:00:00.000Z"
}
```

### Hardware Information
**GET** `/api/hardware`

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

### WiFi Scan
**GET** `/api/wifi/scan`

Scan for available WiFi networks.

```bash
curl http://localhost:3000/api/wifi/scan
```

Response:
```json
{
  "networks": [
    { "ssid": "Home WiFi", "signal": -50, "secured": true, "channel": 6 }
  ]
}
```

### WiFi Connect
**POST** `/api/wifi/connect`

Connect to a WiFi network.

```bash
curl -X POST http://localhost:3000/api/wifi/connect \
  -H "Content-Type: application/json" \
  -d '{
    "ssid": "Home WiFi",
    "password": "your-password"
  }'
```

Response:
```json
{
  "connected": true,
  "ssid": "Home WiFi",
  "ip": "192.168.1.100"
}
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
- `429` - Rate limited (see below); body includes `retryAfterSeconds` and a `Retry-After` header

## Rate Limiting

The local API rate-limits per client address (in-memory, fixed 60-second
windows) so a runaway script or a guessing attack cannot hammer key
management or burn cloud free-tier quota: sensitive key endpoints
20/min, chat 30/min, other mutations 120/min, dashboard reads
1200/min. Twenty wrong credentials in 5 minutes temporarily blocks
mutations and key-list reads (plain dashboard reads stay up; a missing
key never counts). Tune or disable via environment variables:
`AI_OS_RATE_LIMIT=off`, `AI_OS_RATE_LIMIT_WINDOW_MS`,
`AI_OS_RATE_LIMIT_SENSITIVE_MAX`, `AI_OS_RATE_LIMIT_CHAT_MAX`,
`AI_OS_RATE_LIMIT_MUTATION_MAX`, `AI_OS_RATE_LIMIT_READ_MAX`,
`AI_OS_RATE_LIMIT_AUTH_FAIL_MAX`, `AI_OS_RATE_LIMIT_AUTH_FAIL_WINDOW_MS`
(a bucket max of `0` disables that bucket).

Resource caps: at most 50 custom themes, 50 panels, 50 vault keys,
20 layout widgets, and 16,000 characters per chat message. Existing
over-cap files are loaded, never deleted; only new creates are refused.
