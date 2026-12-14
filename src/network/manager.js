/**
 * Network Management Module
 *
 * WiFi hardware control is NOT implemented yet. Everything here is a
 * labelled mock: scan returns demo networks, connect always reports
 * not-implemented. Nothing may claim a real connection happened.
 */

export async function initNetwork() {
  console.log('   Checking network status...');

  // In a real implementation, this would:
  // 1. Check for existing WiFi connections
  // 2. Set up network interfaces
  // 3. Provide WiFi management APIs

  return {
    connected: false,
    ssid: null,
    ip: null,
    wifiAvailable: false,
    backend: 'mock',

    scan: async function() {
      // Demo networks only (backend: 'mock') — not a real scan.
      return [
        { ssid: 'Home WiFi', signal: -50, secured: true, channel: 6 },
        { ssid: 'Neighbor Network', signal: -70, secured: false, channel: 11 }
      ];
    },

    connect: async function(ssid) {
      return {
        success: false,
        connected: false,
        backend: 'mock',
        ssid: ssid || null,
        ip: null,
        message: 'WiFi connect is not implemented yet — no connection was made'
      };
    },

    disconnect: async function() {
      // Disconnect from current network
      this.connected = false;
      this.ssid = null;
      this.ip = null;
      return { success: true };
    },

    getStatus: function() {
      return {
        connected: this.connected,
        ssid: this.ssid,
        ip: this.ip,
        backend: 'mock'
      };
    }
  };
}

export async function connectToWiFi(ssid, password) {
  // One-time WiFi connection
  const network = await initNetwork();
  return await network.connect(ssid, password);
}