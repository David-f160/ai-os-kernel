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
**GET** `/health`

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
**GET** `/hardware`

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
**GET** `/ai/status`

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
**POST** `/chat`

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

### WiFi Scan
**GET** `/wifi/scan`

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
**POST** `/wifi/connect`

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
**GET** `/presets`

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
**POST** `/preset/apply`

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
**POST** `/desktop/customize`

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

### Set API Key
**POST** `/key`

Set your API key for authentication.

```bash
curl -X POST http://localhost:3000/api/key \
  -H "Content-Type: application/json" \
  -d '{"apiKey": "your-new-api-key"}'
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
});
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