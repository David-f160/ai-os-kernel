#!/usr/bin/env node

/**
 * WiFi Scanner Script
 * Scan for available WiFi networks
 */

import { initNetwork } from '../src/network/manager.js';

async function main() {
  console.log('📶 WiFi Network Scanner');
  console.log('=======================\n');

  const network = await initNetwork();
  const networks = await network.scan();

  console.table(networks.map(n => ({
    'SSID': n.ssid,
    'Signal': `${n.signal} dBm`,
    'Secured': n.secured ? 'Yes' : 'No',
    'Channel': n.channel
  })));

  console.log('\n✅ WiFi scan complete');
}

main().catch(console.error);