/**
 * Phase 1 "make it real" tests: real WiFi (nmcli/netsh parsers and
 * connect flows with stubbed command output — no hardware needed,
 * deterministic anywhere) and real local music (temp files, Range
 * streaming, traversal/symlink rejection).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initAPI } from '../src/core/api.js';
import {
  buildWindowsWifiProfileXml,
  createNetworkManager,
  parseNetshInterfaces,
  parseNetshNetworks,
  parseNmcliDeviceStatus,
  parseNmcliWifiList,
  validateSsid,
  validateWifiPassword
} from '../src/network/manager.js';
import {
  createMusicLibrary,
  parseRangeHeader,
  scanMusicLibrary
} from '../src/music/library.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- WiFi parsers ---------------- */

describe('nmcli parsers', () => {
  it('parses terse list: escaping, open networks, hidden, dedupe, sort', () => {
    const stdout = [
      'no:CoffeeShop:55:--:6',
      'yes:My\\:Net\\\\5G:82:WPA2:36',
      'no:My\\:Net\\\\5G:40:WPA2:36',
      'no::90:WPA2:1', // hidden SSID — skipped
      'no:Weak:10:WPA1 WPA2:11',
      ''
    ].join('\n');
    const networks = parseNmcliWifiList(stdout);
    assert.deepEqual(networks.map((n) => n.ssid), ['My:Net\\5G', 'CoffeeShop', 'Weak']);
    assert.equal(networks[0].signal, 82); // strongest AP wins
    assert.equal(networks[0].connected, true);
    assert.equal(networks[0].security, 'WPA2');
    assert.equal(networks[0].channel, 36);
    assert.equal(networks[1].secured, false);
    assert.equal(networks[1].security, 'Open');
    assert.equal(networks[2].security, 'WPA1 WPA2');
  });

  it('parses device status', () => {
    const devices = parseNmcliDeviceStatus(
      'wlan0:wifi:connected:MyNet\neth0:ethernet:unavailable:\nlo:loopback:unmanaged:');
    assert.deepEqual(devices[0], { device: 'wlan0', type: 'wifi', state: 'connected', connection: 'MyNet' });
    assert.equal(devices[1].connection, null);
  });
});

const NETSH_NETWORKS = `
Interface name : Wi-Fi
There are 3 networks currently visible.

SSID 1 : HomeNet
    Network type            : Infrastructure
    Authentication          : WPA2-Personal
    Encryption              : CCMP
    BSSID 1                 : aa:bb:cc:dd:ee:01
         Signal             : 61%
         Radio type         : 802.11ac
         Channel            : 36
    BSSID 2                 : aa:bb:cc:dd:ee:02
         Signal             : 88%
         Radio type         : 802.11ac
         Channel            : 44

SSID 2 : Cafe & <Free>
    Network type            : Infrastructure
    Authentication          : Open
    Encryption              : None
    BSSID 1                 : aa:bb:cc:dd:ee:03
         Signal             : 42%
         Radio type         : 802.11n
         Channel            : 6
`;

const NETSH_INTERFACES_CONNECTED = `
There is 1 interface on the system:

    Name                   : Wi-Fi
    Description            : Test Adapter
    State                  : connected
    SSID                   : HomeNet
    BSSID                  : aa:bb:cc:dd:ee:02
    Network type           : Infrastructure
    Radio type             : 802.11ac
    Authentication         : WPA2-Personal
    Signal                 : 88%
    Channel                : 44
`;

describe('netsh parsers', () => {
  it('parses networks mode=bssid with strongest-BSSID dedupe', () => {
    const networks = parseNetshNetworks(NETSH_NETWORKS);
    assert.equal(networks.length, 2);
    assert.equal(networks[0].ssid, 'HomeNet');
    assert.equal(networks[0].signal, 88);
    assert.equal(networks[0].channel, 44);
    assert.equal(networks[0].secured, true);
    assert.equal(networks[0].security, 'WPA2-Personal');
    assert.equal(networks[1].ssid, 'Cafe & <Free>');
    assert.equal(networks[1].secured, false);
    assert.equal(networks[1].security, 'Open');
  });

  it('parses interfaces without confusing SSID and BSSID', () => {
    const parsed = parseNetshInterfaces(NETSH_INTERFACES_CONNECTED);
    assert.equal(parsed.hasInterface, true);
    assert.equal(parsed.connected, true);
    assert.equal(parsed.ssid, 'HomeNet');
    assert.equal(parsed.signal, 88);
    assert.equal(parsed.channel, 44);
    assert.equal(parseNetshInterfaces('There is no wireless interface on the system.').hasInterface, false);
  });

  it('builds profile XML with escaped SSID/password and hex SSID', () => {
    const xml = buildWindowsWifiProfileXml('Cafe & <Free>', 'p&ss<word>"1');
    assert.match(xml, /<name>Cafe &amp; &lt;Free&gt;<\/name>/);
    assert.match(xml, /<keyMaterial>p&amp;ss&lt;word&gt;&quot;1<\/keyMaterial>/);
    assert.doesNotMatch(xml, /<keyMaterial>p&ss/);
    const hex = Buffer.from('Cafe & <Free>', 'utf8').toString('hex').toUpperCase();
    assert.ok(xml.includes(`<hex>${hex}</hex>`));
    const open = buildWindowsWifiProfileXml('OpenNet', '');
    assert.match(open, /<authentication>open<\/authentication>/);
    assert.doesNotMatch(open, /sharedKey/);
  });
});

describe('wifi validation', () => {
  it('rejects bad SSIDs and passwords, allows open networks', () => {
    assert.equal(validateSsid('HomeNet'), null);
    assert.ok(validateSsid(''));
    assert.ok(validateSsid('x'.repeat(33)));
    assert.ok(validateSsid('bad\nssid'));
    assert.equal(validateWifiPassword(''), null);
    assert.equal(validateWifiPassword(undefined), null);
    assert.equal(validateWifiPassword('correct horse'), null);
    assert.ok(validateWifiPassword('short'));
    assert.ok(validateWifiPassword('x'.repeat(64)));
    assert.ok(validateWifiPassword(12345678));
  });
});

/* ---------------- WiFi manager with stubbed tools ---------------- */

function linuxStub({ connectedSsid = null, failConnect = false } = {}) {
  const calls = [];
  let current = connectedSsid;
  const run = async (file, args, opts = {}) => {
    calls.push({ file, args, opts });
    assert.equal(file, 'nmcli');
    const key = args.join(' ');
    if (key.includes('dev status')) {
      return { stdout: current
        ? `wlan0:wifi:connected:${current}\n`
        : 'wlan0:wifi:disconnected:\n', stderr: '' };
    }
    if (key.includes('dev wifi list')) {
      return { stdout: [
        `${current === 'HomeNet' ? 'yes' : 'no'}:HomeNet:77:WPA2:6`,
        'no:Cafe:50:--:11'
      ].join('\n'), stderr: '' };
    }
    if (key.includes('dev show')) {
      return { stdout: 'IP4.ADDRESS[1]:192.168.1.42/24\n', stderr: '' };
    }
    if (key.includes('dev wifi connect')) {
      if (failConnect) {
        const err = new Error('connect failed');
        err.stderr = `Error: Connection activation failed: secrets were required, password hunter2hunter was wrong`;
        throw err;
      }
      current = args.at(-1);
      return { stdout: "Device 'wlan0' successfully activated", stderr: '' };
    }
    throw new Error(`unexpected nmcli call: ${key}`);
  };
  return { run, calls };
}

describe('Linux WiFi manager (stubbed nmcli)', () => {
  it('status reports the real connected SSID, signal and IP', async () => {
    const { run } = linuxStub({ connectedSsid: 'HomeNet' });
    const status = await createNetworkManager({ platform: 'linux', run }).getStatus();
    assert.equal(status.available, true);
    assert.equal(status.connected, true);
    assert.equal(status.ssid, 'HomeNet');
    assert.equal(status.signal, 77);
    assert.equal(status.ip, '192.168.1.42');
    assert.equal(status.backend, 'nmcli');
  });

  it('scan returns parsed networks', async () => {
    const { run } = linuxStub();
    const scan = await createNetworkManager({ platform: 'linux', run }).scan();
    assert.equal(scan.available, true);
    assert.deepEqual(scan.networks.map((n) => n.ssid), ['HomeNet', 'Cafe']);
  });

  it('connect feeds the password on stdin (never argv) and verifies', async () => {
    const { run, calls } = linuxStub();
    const manager = createNetworkManager({ platform: 'linux', run, verifyDelayMs: 1 });
    const result = await manager.connect('HomeNet', 'hunter2hunter');
    assert.equal(result.success, true);
    assert.equal(result.connected, true);
    assert.equal(result.ip, '192.168.1.42');
    const connectCall = calls.find((c) => c.args.includes('connect'));
    assert.ok(connectCall.args.includes('--ask'));
    assert.ok(!connectCall.args.join(' ').includes('hunter2hunter'));
    assert.equal(connectCall.opts.input, 'hunter2hunter\n');
    assert.ok(!JSON.stringify(result).includes('hunter2hunter'));
  });

  it('connect failure is honest and redacts the password', async () => {
    const { run } = linuxStub({ failConnect: true });
    const manager = createNetworkManager({ platform: 'linux', run, verifyDelayMs: 1 });
    const result = await manager.connect('HomeNet', 'hunter2hunter');
    assert.equal(result.success, false);
    assert.equal(result.connected, false);
    assert.ok(!result.message.includes('hunter2hunter'));
    assert.match(result.message, /\[redacted\]/);
  });

  it('missing nmcli / dead NetworkManager / no adapter are honest unavailable', async () => {
    const enoent = async () => { const e = new Error('spawn nmcli ENOENT'); e.code = 'ENOENT'; throw e; };
    let status = await createNetworkManager({ platform: 'linux', run: enoent }).getStatus();
    assert.equal(status.available, false);
    assert.match(status.reason, /nmcli .* not installed/);
    assert.equal(status.connected, false);

    const dead = async () => {
      const e = new Error('failed');
      e.stderr = 'Error: Could not create NMClient object: Could not connect: No such file or directory.';
      throw e;
    };
    const manager = createNetworkManager({ platform: 'linux', run: dead });
    status = await manager.getStatus();
    assert.equal(status.available, false);
    assert.match(status.reason, /NetworkManager is not answering/);
    const scan = await manager.scan();
    assert.equal(scan.available, false);
    assert.deepEqual(scan.networks, []);
    const connect = await manager.connect('HomeNet', 'hunter2hunter');
    assert.equal(connect.success, false);
    assert.equal(connect.unavailable, true);

    const noWifi = async () => ({ stdout: 'eth0:ethernet:connected:Wired\n', stderr: '' });
    status = await createNetworkManager({ platform: 'linux', run: noWifi }).getStatus();
    assert.equal(status.available, false);
    assert.match(status.reason, /No WiFi adapter/);
  });
});

function windowsStub({ connectWorks = true } = {}) {
  const calls = [];
  let connected = false;
  let profilePath = null;
  let profileXml = null;
  const run = async (file, args) => {
    calls.push({ file, args });
    assert.equal(file, 'netsh');
    const key = args.join(' ');
    if (key === 'wlan show interfaces') {
      return { stdout: connected ? NETSH_INTERFACES_CONNECTED : `
    Name                   : Wi-Fi
    State                  : disconnected
`, stderr: '' };
    }
    if (key === 'wlan show networks mode=bssid') {
      return { stdout: NETSH_NETWORKS, stderr: '' };
    }
    if (key.startsWith('wlan add profile')) {
      profilePath = args.find((a) => a.startsWith('filename=')).slice('filename='.length);
      profileXml = readFileSync(profilePath, 'utf8');
      return { stdout: 'Profile HomeNet is added on interface Wi-Fi.', stderr: '' };
    }
    if (key.startsWith('wlan connect')) {
      if (connectWorks) connected = true;
      return { stdout: 'Connection request was completed successfully.', stderr: '' };
    }
    throw new Error(`unexpected netsh call: ${key}`);
  };
  return { run, calls, profile: () => ({ profilePath, profileXml }) };
}

describe('Windows WiFi manager (stubbed netsh)', () => {
  it('scan marks the connected network', async () => {
    const stub = windowsStub();
    const manager = createNetworkManager({ platform: 'win32', run: stub.run, verifyDelayMs: 1 });
    await manager.connect('HomeNet', 'hunter2hunter');
    const scan = await manager.scan();
    assert.equal(scan.available, true);
    assert.equal(scan.networks.find((n) => n.ssid === 'HomeNet').connected, true);
    assert.equal(scan.networks.find((n) => n.ssid === 'Cafe & <Free>').connected, false);
  });

  it('connect writes an escaped profile, deletes it after, verifies', async () => {
    const stub = windowsStub();
    const manager = createNetworkManager({ platform: 'win32', run: stub.run, verifyDelayMs: 1 });
    const result = await manager.connect('HomeNet', 'hunter2hunter');
    assert.equal(result.success, true);
    const { profilePath, profileXml } = stub.profile();
    assert.match(profileXml, /<keyMaterial>hunter2hunter<\/keyMaterial>/);
    assert.equal(existsSync(profilePath), false, 'profile XML with password must be deleted');
    assert.ok(!JSON.stringify(result).includes('hunter2hunter'));
  });

  it('connect that never associates is not reported as success', async () => {
    const stub = windowsStub({ connectWorks: false });
    const manager = createNetworkManager({
      platform: 'win32', run: stub.run, verifyDelayMs: 1, verifyAttempts: 2
    });
    const result = await manager.connect('HomeNet', 'wrong-password');
    assert.equal(result.success, false);
    assert.equal(result.connected, false);
    assert.match(result.message, /no connection was confirmed/);
    assert.equal(existsSync(stub.profile().profilePath), false);
  });

  it('no adapter is honest unavailable', async () => {
    const run = async () => ({ stdout: 'There is no wireless interface on the system.', stderr: '' });
    const manager = createNetworkManager({ platform: 'win32', run });
    const status = await manager.getStatus();
    assert.equal(status.available, false);
    assert.match(status.reason, /No WiFi adapter/);
    const scan = await manager.scan();
    assert.equal(scan.available, false);
    assert.deepEqual(scan.networks, []);
  });
});

describe('macOS WiFi', () => {
  it('is honestly not implemented', async () => {
    const manager = createNetworkManager({
      platform: 'darwin',
      run: async () => { throw new Error('must not run tools on darwin'); }
    });
    const status = await manager.getStatus();
    assert.equal(status.available, false);
    assert.match(status.reason, /not implemented on macOS/);
    assert.deepEqual((await manager.scan()).networks, []);
    const connect = await manager.connect('HomeNet', 'hunter2hunter');
    assert.equal(connect.success, false);
    assert.equal(connect.unavailable, true);
  });
});

/* ---------------- Music library ---------------- */

describe('music library scan', () => {
  let dir;
  let outside;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'aios-music-'));
    outside = mkdtempSync(join(tmpdir(), 'aios-outside-'));
    writeFileSync(join(dir, 'First Song.mp3'), Buffer.alloc(100, 1));
    mkdirSync(join(dir, 'Album'));
    writeFileSync(join(dir, 'Album', 'Second.wav'), Buffer.alloc(200, 2));
    writeFileSync(join(dir, 'Album', 'Third.FLAC'), Buffer.alloc(50, 3));
    writeFileSync(join(dir, 'notes.txt'), 'not music');
    writeFileSync(join(dir, '.hidden.mp3'), Buffer.alloc(10, 4));
    writeFileSync(join(outside, 'Secret.mp3'), Buffer.alloc(10, 5));
    symlinkSync(join(outside, 'Secret.mp3'), join(dir, 'Escape.mp3'));
    symlinkSync(join(dir, 'First Song.mp3'), join(dir, 'Alias.ogg'));
    symlinkSync(outside, join(dir, 'LinkedDir'));
  });
  after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('finds real tracks recursively, skips non-audio/hidden/escapes', async () => {
    const result = await scanMusicLibrary({ dir });
    assert.equal(result.available, true);
    const titles = result.tracks.map((t) => t.title).sort();
    assert.deepEqual(titles, ['Alias', 'First Song', 'Second', 'Third']);
    const second = result.tracks.find((t) => t.title === 'Second');
    assert.equal(second.folder, 'Album');
    assert.equal(second.format, 'wav');
    assert.equal(second.sizeBytes, 200);
    assert.equal(result.tracks.find((t) => t.title === 'Third').format, 'flac');
  });

  it('public list never leaks absolute paths', async () => {
    const library = createMusicLibrary({ dir });
    const list = await library.list(true);
    assert.ok(!JSON.stringify(list).includes(dir));
    assert.ok(!JSON.stringify(list).includes('path'));
    for (const track of list.tracks) {
      assert.match(track.id, /^[a-f0-9]{16}(-\d+)?$/);
    }
  });

  it('missing folder is an honest unavailable state', async () => {
    const result = await scanMusicLibrary({ dir: join(dir, 'does-not-exist') });
    assert.equal(result.available, false);
    assert.deepEqual(result.tracks, []);
    assert.match(result.reason, /No Music folder found/);
    const custom = await scanMusicLibrary({ dir: join(dir, 'nope'), source: 'AI_OS_MUSIC_DIR' });
    assert.match(custom.reason, /AI_OS_MUSIC_DIR/);
  });

  it('empty folder is available with zero tracks', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'aios-music-empty-'));
    try {
      const library = createMusicLibrary({ dir: empty });
      const list = await library.list(true);
      assert.equal(list.available, true);
      assert.deepEqual(list.tracks, []);
      assert.match(list.note, /No music files found yet/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('resolveTrack rejects traversal and unknown ids', async () => {
    const library = createMusicLibrary({ dir });
    await library.list(true);
    for (const bad of ['../Secret', '..%2f..%2fetc', '/etc/passwd', 'zzzz', '', null, 42]) {
      assert.equal(await library.resolveTrack(bad), null, `id ${bad} must not resolve`);
    }
    assert.equal(await library.resolveTrack('0123456789abcdef'), null);
  });
});

describe('range parsing', () => {
  it('handles open, closed, suffix and unsatisfiable ranges', () => {
    assert.equal(parseRangeHeader(undefined, 100), null);
    assert.deepEqual(parseRangeHeader('bytes=0-9', 100), { start: 0, end: 9 });
    assert.deepEqual(parseRangeHeader('bytes=90-', 100), { start: 90, end: 99 });
    assert.deepEqual(parseRangeHeader('bytes=-10', 100), { start: 90, end: 99 });
    assert.deepEqual(parseRangeHeader('bytes=0-9999', 100), { start: 0, end: 99 });
    assert.equal(parseRangeHeader('bytes=100-', 100), 'unsatisfiable');
    assert.equal(parseRangeHeader('bytes=50-40', 100), 'unsatisfiable');
    assert.equal(parseRangeHeader('bytes=0-1,5-6', 100), null); // multi-range: full body
    assert.equal(parseRangeHeader('garbage', 100), null);
  });
});

/* ---------------- API integration ---------------- */

function makeState(overrides = {}) {
  return {
    ai: {
      chat: async (msg) => `echo: ${msg}`,
      lastResult: { backend: 'mock' },
      getInfo: () => ({ backend: 'mock', mode: 'hybrid' })
    },
    apiKey: null,
    keyManager: null,
    privacyAI: null,
    ...overrides
  };
}

async function startServer(state) {
  const app = express();
  initAPI(app, state);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopServer(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

describe('music API', () => {
  let dir, server, base, trackId;
  const content = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'aios-music-api-'));
    writeFileSync(join(dir, 'Tone.mp3'), content);
    ({ server, base } = await startServer(makeState({
      musicLibrary: createMusicLibrary({ dir })
    })));
    const list = await (await fetch(`${base}/api/music`)).json();
    trackId = list.tracks[0].id;
  });
  after(async () => {
    await stopServer(server);
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists tracks without absolute paths', async () => {
    const res = await fetch(`${base}/api/music`);
    const data = await res.json();
    assert.equal(data.available, true);
    assert.equal(data.tracks.length, 1);
    assert.equal(data.tracks[0].title, 'Tone');
    assert.ok(!JSON.stringify(data).includes(dir));
  });

  it('streams the full file with audio content type', async () => {
    const res = await fetch(`${base}/api/music/${trackId}/stream`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'audio/mpeg');
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    const body = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(body, content);
  });

  it('honours Range requests for seeking (206 + Content-Range)', async () => {
    const res = await fetch(`${base}/api/music/${trackId}/stream`, {
      headers: { Range: 'bytes=100-199' }
    });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes 100-199/1000');
    const body = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(body, content.subarray(100, 200));

    const suffix = await fetch(`${base}/api/music/${trackId}/stream`, {
      headers: { Range: 'bytes=-10' }
    });
    assert.equal(suffix.status, 206);
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), content.subarray(990));
  });

  it('unsatisfiable range is 416; HEAD has headers and no body', async () => {
    const res = await fetch(`${base}/api/music/${trackId}/stream`, {
      headers: { Range: 'bytes=5000-' }
    });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), 'bytes */1000');
    const head = await fetch(`${base}/api/music/${trackId}/stream`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '1000');
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  });

  it('traversal and unknown ids are 404, never file contents', async () => {
    for (const id of ['..%2f..%2fetc%2fpasswd', '0123456789abcdef', 'Tone.mp3']) {
      const res = await fetch(`${base}/api/music/${id}/stream`);
      assert.equal(res.status, 404, `id ${id}`);
    }
  });
});

describe('wifi API', () => {
  it('validates input and maps manager results to status codes', async () => {
    const stub = linuxStub();
    const network = createNetworkManager({ platform: 'linux', run: stub.run, verifyDelayMs: 1 });
    const { server, base } = await startServer(makeState({ network }));
    try {
      let res = await fetch(`${base}/api/wifi/connect`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'HomeNet', password: 'short' })
      });
      assert.equal(res.status, 400);

      res = await fetch(`${base}/api/wifi/connect`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'x'.repeat(40), password: 'long-enough' })
      });
      assert.equal(res.status, 400);

      res = await fetch(`${base}/api/wifi/connect`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'HomeNet', password: 'hunter2hunter' })
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.ok(!JSON.stringify(data).includes('hunter2hunter'));

      const status = await (await fetch(`${base}/api/wifi/status`)).json();
      assert.equal(status.connected, true);
      assert.equal(status.ssid, 'HomeNet');
    } finally {
      await stopServer(server);
    }
  });

  it('failed connect is 502 with an honest error, unavailable is 501', async () => {
    const failing = linuxStub({ failConnect: true });
    const { server, base } = await startServer(makeState({
      network: createNetworkManager({ platform: 'linux', run: failing.run, verifyDelayMs: 1 })
    }));
    try {
      const res = await fetch(`${base}/api/wifi/connect`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'HomeNet', password: 'hunter2hunter' })
      });
      assert.equal(res.status, 502);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.ok(!JSON.stringify(data).includes('hunter2hunter'));
    } finally {
      await stopServer(server);
    }
  });

  it('connect requires auth once a key is configured', async () => {
    const stub = linuxStub();
    const { server, base } = await startServer(makeState({
      apiKey: 'real-configured-key-123',
      network: createNetworkManager({ platform: 'linux', run: stub.run })
    }));
    try {
      const res = await fetch(`${base}/api/wifi/connect`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'HomeNet', password: 'hunter2hunter' })
      });
      assert.equal(res.status, 401);
      // The tool must never even run for an unauthenticated request.
      assert.equal(stub.calls.length, 0);
    } finally {
      await stopServer(server);
    }
  });
});

describe('dashboard + docs honesty', () => {
  it('no mock SSIDs or placeholder claims remain', () => {
    for (const rel of ['src/ui/dashboard.html', 'src/core/api.js', 'src/network/manager.js',
      'scripts/wifi-scan.js', 'README.md', 'docs/API_REFERENCE.md', 'src/ui/layout.js']) {
      const text = readFileSync(join(root, rel), 'utf8');
      assert.doesNotMatch(text, /Home WiFi|Neighbor Network/, rel);
    }
    const dashboard = readFileSync(join(root, 'src/ui/dashboard.html'), 'utf8');
    assert.doesNotMatch(dashboard, /placeholder for now/);
    // Real controls exist and the WiFi password is cleared on submit.
    for (const id of ['scanWiFi', 'wifiPassword', 'wifiConnectBtn', 'musicPlayPause',
      'musicNext', 'musicPrev', 'musicSeek', 'musicVolume', 'musicList']) {
      assert.ok(dashboard.includes(`id="${id}"`), `dashboard has #${id}`);
    }
    assert.match(dashboard, /input\.value = ''; \/\/ cleared immediately/);
    // SSIDs/track titles go through textContent, not innerHTML.
    assert.match(dashboard, /name\.textContent = net\.ssid/);
    assert.match(dashboard, /name\.textContent = track\.title/);
  });
});
