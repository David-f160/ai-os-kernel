#!/usr/bin/env node

/**
 * WiFi Scanner Script — a real scan via nmcli (Linux) or netsh
 * (Windows). If the tool or WiFi hardware is missing it says so
 * plainly instead of printing demo networks.
 */

import { createNetworkManager } from '../src/network/manager.js';

async function main() {
  console.log('📶 WiFi Network Scanner');
  console.log('=======================\n');

  const network = createNetworkManager();
  const [status, scan] = await Promise.all([network.getStatus(), network.scan()]);

  if (status.connected) {
    console.log(`Connected to: ${status.ssid}${status.signal !== null ? ` (${status.signal}% signal)` : ''}\n`);
  } else if (status.available) {
    console.log('Not connected to any WiFi network.\n');
  }

  if (!scan.available) {
    console.log(`WiFi scan unavailable: ${scan.reason}`);
    process.exitCode = 1;
    return;
  }
  if (scan.networks.length === 0) {
    console.log('Scan finished — no WiFi networks found nearby.');
    return;
  }
  console.table(scan.networks.map((n) => ({
    'SSID': n.ssid,
    'Signal': n.signal === null ? '?' : `${n.signal}%`,
    'Security': n.security,
    'Channel': n.channel ?? '?',
    'Connected': n.connected ? 'yes' : ''
  })));
}

main().catch((error) => {
  console.error(`WiFi scan failed: ${error.message}`);
  process.exitCode = 1;
});
