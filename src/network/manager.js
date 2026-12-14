/**
 * Network Management Module — real WiFi, honestly labelled.
 *
 * Backends (the OS tools that already ship with the machine; no
 * subscription, no extra install, no shell anywhere — every command
 * runs through execFile with an argument array):
 * - Linux: NetworkManager's `nmcli` — scan, status, connect.
 * - Windows: `netsh wlan` — scan, status, and connect via a WLAN
 *   profile XML written to a private temp file and deleted after.
 * - macOS and everything else: not implemented, and it says so.
 *
 * Honesty rules:
 * - No demo/mock networks, ever. If the tool or the WiFi hardware is
 *   missing, results say `available: false` with a plain reason and
 *   an empty network list.
 * - Connect only reports success after a follow-up status check
 *   shows we are actually connected to the requested SSID.
 * - Passwords are never logged, never returned, and are redacted out
 *   of any tool output that might echo them. On Linux the password
 *   is fed to `nmcli --ask` on stdin so it never appears in the
 *   process argument list; on Windows it lives only inside the
 *   short-lived profile XML temp file (0600, deleted in a finally).
 *
 * Signal strength is reported as a percentage (0–100) on both
 * platforms — that is what nmcli and netsh both natively report.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** SSIDs are at most 32 octets (802.11); control chars are never valid. */
export function validateSsid(ssid) {
  if (typeof ssid !== 'string' || ssid.length === 0) {
    return 'SSID is required';
  }
  if (Buffer.byteLength(ssid, 'utf8') > 32) {
    return 'SSID is too long (max 32 bytes)';
  }
  if (CONTROL_CHARS.test(ssid)) {
    return 'SSID contains invalid characters';
  }
  return null;
}

/**
 * WPA/WPA2/WPA3 passphrases are 8–63 printable characters. An empty
 * or omitted password means an open network. (WEP keys and
 * enterprise/802.1X logins are not supported by connect.)
 */
export function validateWifiPassword(password) {
  if (password === undefined || password === null || password === '') return null;
  if (typeof password !== 'string') return 'password must be a string';
  if (password.length < 8 || password.length > 63) {
    return 'WiFi password must be 8-63 characters (leave it empty for an open network)';
  }
  if (CONTROL_CHARS.test(password)) return 'password contains invalid characters';
  return null;
}

/** Remove every occurrence of the password from tool output. */
function redact(text, password) {
  const s = String(text || '');
  if (!password) return s;
  return s.split(password).join('[redacted]');
}

/** First meaningful line of tool output, bounded and password-free. */
function reasonFrom(error, password) {
  const raw = redact(error?.stderr || error?.stdout || error?.message || '', password);
  const line = raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || 'command failed';
  return line.slice(0, 300);
}

function defaultRun(file, args, { input, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true
    }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
    if (input !== undefined) {
      child.stdin?.on('error', () => { /* tool exited before reading */ });
      child.stdin?.end(input);
    }
  });
}

/**
 * Split one nmcli terse-mode line on unescaped ':' and unescape
 * '\:' / '\\' (nmcli escapes both inside field values, so an SSID
 * like "a:b\c" survives the round trip).
 */
export function splitNmcliTerse(line) {
  const fields = [];
  let current = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      current += line[i + 1];
      i++;
    } else if (ch === ':') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

function clampSignal(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * Parse `nmcli -t -f ACTIVE,SSID,SIGNAL,SECURITY,CHAN dev wifi list`.
 * SECURITY '--' (or empty) means an open network. Hidden networks
 * (empty SSID) are skipped — there is nothing honest to show or
 * connect to by name. Duplicate SSIDs (multiple APs) collapse to the
 * strongest signal.
 */
export function parseNmcliWifiList(stdout) {
  const bySsid = new Map();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [active, ssid, signal, security, chan] = splitNmcliTerse(line);
    if (!ssid) continue;
    const secured = Boolean(security && security !== '--');
    const entry = {
      ssid,
      signal: clampSignal(signal),
      security: secured ? security : 'Open',
      secured,
      channel: Number.isInteger(Number(chan)) && chan !== '' ? Number(chan) : null,
      connected: active === 'yes'
    };
    const existing = bySsid.get(ssid);
    if (!existing || (entry.signal ?? -1) > (existing.signal ?? -1) || entry.connected) {
      bySsid.set(ssid, entry);
    }
  }
  return [...bySsid.values()].sort((a, b) => (b.signal ?? -1) - (a.signal ?? -1));
}

/** Parse `nmcli -t -f DEVICE,TYPE,STATE,CONNECTION dev status`. */
export function parseNmcliDeviceStatus(stdout) {
  const devices = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [device, type, state, connection] = splitNmcliTerse(line);
    if (!device || !type) continue;
    devices.push({ device, type, state: state || '', connection: connection || null });
  }
  return devices;
}

/**
 * Parse `netsh wlan show networks mode=bssid`. Each SSID block lists
 * Authentication/Encryption once, then one BSSID sub-block per AP
 * with its own Signal/Channel; duplicates collapse to the strongest.
 */
export function parseNetshNetworks(stdout) {
  const bySsid = new Map();
  let current = null;
  const flush = () => {
    if (!current || !current.ssid || !current.authentication) return;
    const secured = !/^open$/i.test(current.authentication);
    const entry = {
      ssid: current.ssid,
      signal: current.bestSignal,
      security: secured ? current.authentication : 'Open',
      secured,
      channel: current.bestChannel,
      connected: false
    };
    const existing = bySsid.get(entry.ssid);
    if (!existing || (entry.signal ?? -1) > (existing.signal ?? -1)) {
      bySsid.set(entry.ssid, entry);
    }
  };
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    const ssidMatch = line.match(/^SSID\s+\d+\s*:\s?(.*)$/);
    if (ssidMatch) {
      flush();
      current = {
        ssid: ssidMatch[1], authentication: '',
        bestSignal: null, bestChannel: null, pendingSignal: null
      };
      continue;
    }
    if (!current) continue;
    const auth = line.match(/^Authentication\s*:\s*(.+)$/);
    if (auth) { current.authentication = auth[1].trim(); continue; }
    const signal = line.match(/^Signal\s*:\s*(\d+)\s*%/);
    if (signal) {
      current.pendingSignal = clampSignal(signal[1]);
      if (current.bestSignal === null || (current.pendingSignal ?? -1) > current.bestSignal) {
        current.bestSignal = current.pendingSignal;
        current.bestChannel = null; // channel of this BSSID follows
      }
      continue;
    }
    const channel = line.match(/^Channel\s*:\s*(\d+)$/);
    if (channel && current.pendingSignal !== null &&
        current.pendingSignal === current.bestSignal && current.bestChannel === null) {
      current.bestChannel = Number(channel[1]);
    }
  }
  flush();
  return [...bySsid.values()].sort((a, b) => (b.signal ?? -1) - (a.signal ?? -1));
}

/** Parse `netsh wlan show interfaces` (first wireless interface). */
export function parseNetshInterfaces(stdout) {
  const text = String(stdout || '');
  if (/no wireless interface/i.test(text)) return { hasInterface: false };
  const field = (name) => {
    // 'SSID' must not match the 'BSSID' line: anchor at line start.
    const m = text.match(new RegExp(`^\\s*${name}\\s*:\\s?(.*)$`, 'm'));
    return m ? m[1].trim() : null;
  };
  const state = field('State');
  if (state === null && !/^\s*Name\s*:/m.test(text)) return { hasInterface: false };
  const connected = /^connected$/i.test(state || '');
  return {
    hasInterface: true,
    connected,
    ssid: connected ? (field('SSID') || null) : null,
    signal: clampSignal((field('Signal') || '').replace('%', '')),
    security: field('Authentication'),
    channel: (() => { const c = field('Channel'); return c && /^\d+$/.test(c) ? Number(c) : null; })()
  };
}

export function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Windows WLAN profile XML for `netsh wlan add profile`. The SSID is
 * included both as hex (exact bytes, so non-ASCII SSIDs work) and as
 * the escaped name. With a password this is a WPA2-PSK/AES profile —
 * WPA3-only and enterprise networks are honestly out of scope.
 */
export function buildWindowsWifiProfileXml(ssid, password) {
  const ssidHex = Buffer.from(ssid, 'utf8').toString('hex').toUpperCase();
  const name = xmlEscape(ssid);
  const security = password
    ? `    <authEncryption>
      <authentication>WPA2PSK</authentication>
      <encryption>AES</encryption>
      <useOneX>false</useOneX>
    </authEncryption>
    <sharedKey>
      <keyType>passPhrase</keyType>
      <protected>false</protected>
      <keyMaterial>${xmlEscape(password)}</keyMaterial>
    </sharedKey>`
    : `    <authEncryption>
      <authentication>open</authentication>
      <encryption>none</encryption>
      <useOneX>false</useOneX>
    </authEncryption>`;
  return `<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>${name}</name>
  <SSIDConfig>
    <SSID>
      <hex>${ssidHex}</hex>
      <name>${name}</name>
    </SSID>
  </SSIDConfig>
  <connectionType>ESS</connectionType>
  <connectionMode>manual</connectionMode>
  <MSM>
    <security>
${security}
    </security>
  </MSM>
</WLANProfile>
`;
}

function unavailable(backend, platform, reason) {
  return {
    available: false,
    connected: false,
    ssid: null,
    signal: null,
    security: null,
    channel: null,
    ip: null,
    backend,
    platform,
    reason
  };
}

function toolMissingReason(tool, error) {
  if (error?.code === 'ENOENT') {
    return tool === 'nmcli'
      ? 'WiFi tool nmcli (NetworkManager) is not installed on this machine'
      : 'WiFi tool netsh is not available on this machine';
  }
  return null;
}

/**
 * Create the WiFi manager. `options.platform` / `options.run` exist
 * so tests can stub command output; production uses the real
 * platform and execFile.
 */
export function createNetworkManager(options = {}) {
  const platform = options.platform || process.platform;
  const run = options.run || defaultRun;
  const backend = platform === 'linux' ? 'nmcli' : platform === 'win32' ? 'netsh' : 'none';

  async function linuxStatus() {
    let devices;
    try {
      const { stdout } = await run('nmcli', ['-t', '-f', 'DEVICE,TYPE,STATE,CONNECTION', 'dev', 'status']);
      devices = parseNmcliDeviceStatus(stdout);
    } catch (error) {
      return unavailable(backend, platform,
        toolMissingReason('nmcli', error) ||
        `NetworkManager is not answering (${reasonFrom(error)}) — WiFi control is unavailable`);
    }
    const wifi = devices.find((d) => d.type === 'wifi');
    if (!wifi) {
      return unavailable(backend, platform, 'No WiFi adapter found on this machine');
    }
    if (wifi.state === 'unavailable') {
      return {
        ...unavailable(backend, platform, 'WiFi adapter is unavailable (radio off or blocked)'),
        available: true
      };
    }
    const connected = wifi.state === 'connected';
    let ssid = connected ? wifi.connection : null;
    let signal = null;
    let security = null;
    let channel = null;
    if (connected) {
      // CONNECTION is the profile name, which usually equals the SSID
      // but is not guaranteed to; the active AP entry is the truth.
      try {
        const { stdout } = await run('nmcli',
          ['-t', '-f', 'ACTIVE,SSID,SIGNAL,SECURITY,CHAN', 'dev', 'wifi', 'list', '--rescan', 'no']);
        const active = parseNmcliWifiList(stdout).find((n) => n.connected);
        if (active) {
          ssid = active.ssid;
          signal = active.signal;
          security = active.security;
          channel = active.channel;
        }
      } catch { /* status above already answered; detail is optional */ }
    }
    let ip = null;
    if (connected && /^[A-Za-z0-9_.-]+$/.test(wifi.device)) {
      try {
        const { stdout } = await run('nmcli', ['-t', '-f', 'IP4.ADDRESS', 'dev', 'show', wifi.device]);
        const first = splitNmcliTerse(stdout.split(/\r?\n/)[0] || '')[1] || '';
        ip = first.split('/')[0] || null;
      } catch { /* IP is a nicety, not the status itself */ }
    }
    return {
      available: true, connected, ssid, signal, security, channel, ip,
      backend, platform, reason: null
    };
  }

  async function windowsStatus() {
    let parsed;
    try {
      const { stdout } = await run('netsh', ['wlan', 'show', 'interfaces']);
      parsed = parseNetshInterfaces(stdout);
    } catch (error) {
      return unavailable(backend, platform,
        toolMissingReason('netsh', error) ||
        `Windows WLAN service is not answering (${reasonFrom(error)}) — WiFi control is unavailable`);
    }
    if (!parsed.hasInterface) {
      return unavailable(backend, platform, 'No WiFi adapter found on this machine');
    }
    return {
      available: true,
      connected: parsed.connected,
      ssid: parsed.ssid,
      signal: parsed.signal,
      security: parsed.security,
      channel: parsed.channel,
      ip: null, // netsh wlan does not report the IP; do not guess one
      backend, platform, reason: null
    };
  }

  async function getStatus() {
    if (platform === 'linux') return linuxStatus();
    if (platform === 'win32') return windowsStatus();
    return unavailable(backend, platform,
      platform === 'darwin'
        ? 'WiFi control is not implemented on macOS yet — use System Settings to manage WiFi'
        : `WiFi control is not implemented on this platform (${platform})`);
  }

  async function scan() {
    if (platform === 'linux') {
      try {
        const { stdout } = await run('nmcli',
          ['-t', '-f', 'ACTIVE,SSID,SIGNAL,SECURITY,CHAN', 'dev', 'wifi', 'list', '--rescan', 'yes'],
          { timeoutMs: 30000 });
        return { available: true, backend, platform, networks: parseNmcliWifiList(stdout), reason: null };
      } catch (error) {
        const status = await linuxStatus().catch(() => null);
        return {
          available: false, backend, platform, networks: [],
          reason: status?.reason ||
            toolMissingReason('nmcli', error) ||
            `WiFi scan failed (${reasonFrom(error)})`
        };
      }
    }
    if (platform === 'win32') {
      try {
        const { stdout } = await run('netsh', ['wlan', 'show', 'networks', 'mode=bssid'],
          { timeoutMs: 30000 });
        if (/no wireless interface/i.test(stdout) || /wlan autoconfig service/i.test(stdout)) {
          return {
            available: false, backend, platform, networks: [],
            reason: 'No WiFi adapter found (or the Windows WLAN service is off)'
          };
        }
        const networks = parseNetshNetworks(stdout);
        // Mark the network we are actually on, if any.
        const status = await windowsStatus().catch(() => null);
        if (status?.connected && status.ssid) {
          for (const n of networks) n.connected = n.ssid === status.ssid;
        }
        return { available: true, backend, platform, networks, reason: null };
      } catch (error) {
        return {
          available: false, backend, platform, networks: [],
          reason: toolMissingReason('netsh', error) || `WiFi scan failed (${reasonFrom(error)})`
        };
      }
    }
    const status = await getStatus();
    return { available: false, backend, platform, networks: [], reason: status.reason };
  }

  function connectResult(success, ssid, message, extra = {}) {
    return { success, connected: success, ssid, backend, platform, message, ...extra };
  }

  /** Success means: a fresh status check shows this exact SSID. */
  async function verifyConnected(ssid, attempts) {
    for (let i = 0; i < attempts; i++) {
      const status = await getStatus().catch(() => null);
      if (status?.connected && status.ssid === ssid) return status;
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, options.verifyDelayMs ?? 1000));
    }
    return null;
  }

  async function linuxConnect(ssid, password) {
    const status = await linuxStatus();
    if (!status.available) {
      return connectResult(false, ssid, status.reason, { unavailable: true });
    }
    try {
      // --ask makes nmcli prompt for the password; feeding it on
      // stdin keeps it out of the argument list (visible in `ps`)
      // and out of every log. Open networks prompt for nothing.
      await run('nmcli', ['--ask', 'dev', 'wifi', 'connect', ssid], {
        input: password ? `${password}\n` : '',
        timeoutMs: 60000
      });
    } catch (error) {
      return connectResult(false, ssid,
        `Could not connect to "${ssid}": ${reasonFrom(error, password)}`);
    }
    const verified = await verifyConnected(ssid, options.verifyAttempts ?? 3);
    if (!verified) {
      return connectResult(false, ssid,
        `nmcli ran, but this PC does not show as connected to "${ssid}" — no connection was confirmed`);
    }
    return connectResult(true, ssid, `Connected to "${ssid}"`, { ip: verified.ip });
  }

  async function windowsConnect(ssid, password) {
    const status = await windowsStatus();
    if (!status.available) {
      return connectResult(false, ssid, status.reason, { unavailable: true });
    }
    let dir = null;
    try {
      dir = await mkdtemp(join(tmpdir(), 'aios-wifi-'));
      const profilePath = join(dir, 'profile.xml');
      await writeFile(profilePath, buildWindowsWifiProfileXml(ssid, password),
        { encoding: 'utf8', mode: 0o600 });
      await run('netsh', ['wlan', 'add', 'profile', `filename=${profilePath}`, 'user=current'],
        { timeoutMs: 30000 });
    } catch (error) {
      return connectResult(false, ssid,
        `Could not add a WiFi profile for "${ssid}": ${reasonFrom(error, password)}`);
    } finally {
      // The profile XML contains the password in plain text (that is
      // how netsh works) — it must not outlive this call.
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    try {
      const { stdout } = await run('netsh',
        ['wlan', 'connect', `name=${ssid}`, `ssid=${ssid}`], { timeoutMs: 30000 });
      if (/not (?:found|available)|failed/i.test(stdout) && !/successfully/i.test(stdout)) {
        return connectResult(false, ssid,
          `Windows could not connect to "${ssid}": ${redact(stdout, password).trim().split(/\r?\n/)[0].slice(0, 300)}`);
      }
    } catch (error) {
      return connectResult(false, ssid,
        `Could not connect to "${ssid}": ${reasonFrom(error, password)}`);
    }
    const verified = await verifyConnected(ssid, options.verifyAttempts ?? 6);
    if (!verified) {
      return connectResult(false, ssid,
        `Windows accepted the request, but this PC does not show as connected to "${ssid}" (wrong password, or the network went away) — no connection was confirmed`);
    }
    return connectResult(true, ssid, `Connected to "${ssid}"`, { ip: verified.ip });
  }

  async function connect(ssid, password) {
    const ssidError = validateSsid(ssid);
    if (ssidError) return connectResult(false, ssid || null, ssidError, { invalid: true });
    const passwordError = validateWifiPassword(password);
    if (passwordError) return connectResult(false, ssid, passwordError, { invalid: true });
    if (platform === 'linux') return linuxConnect(ssid, password || '');
    if (platform === 'win32') return windowsConnect(ssid, password || '');
    const status = await getStatus();
    return connectResult(false, ssid, status.reason, { unavailable: true });
  }

  return { backend, platform, getStatus, scan, connect };
}

/**
 * Kernel entry point. Deliberately does no scanning at boot — the
 * dashboard asks for status/scan when someone actually looks at the
 * widget, so startup stays fast on weak PCs.
 */
export async function initNetwork(options = {}) {
  const manager = createNetworkManager(options);
  console.log(`   WiFi backend: ${manager.backend === 'none'
    ? 'not implemented on this platform (widget will say so)'
    : `${manager.backend} (real scan/connect when hardware is present)`}`);
  return manager;
}

export async function connectToWiFi(ssid, password, options = {}) {
  return createNetworkManager(options).connect(ssid, password);
}
