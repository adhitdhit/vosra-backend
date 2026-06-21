const dgram = require('dgram');
const os = require('os');

// PORT CONFIG 
const SCANNER_PORT = 64742;    
const RESPONDER_PORT = 64740;  

function getBroadcastAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = new Set(['255.255.255.255']);
  
  for (const iface of Object.values(interfaces)) {
    if (!iface) continue;
    for (const config of iface) {
      if (config.family === 'IPv4' && !config.internal) {
        const parts = config.address.split('.');
        addresses.add(`${parts[0]}.${parts[1]}.${parts[2]}.255`);
      }
    }
  }
  return Array.from(addresses);
}


function getLocalIP() {
  const interfaces = os.networkInterfaces();
  
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        const lowerName = name.toLowerCase();
        if (lowerName.includes('wi-fi') || lowerName.includes('wireless') || 
            lowerName.includes('ethernet') || lowerName.includes('local area')) {
          return iface.address;
        }
      }
    }
  }
  
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  
  return '127.0.0.1';
}
// ============================================

exports.scanNetwork = (callback) => {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const foundServers = new Map();
  const addresses = getBroadcastAddresses();
  const myIP = getLocalIP(); // ←←← TAMBAH INI

  console.log('🔍 [Scanner] Starting UDP scan...');
  console.log(`📡 [Scanner] My IP: ${myIP}`); 
  console.log(`📡 [Scanner] Binding to port ${SCANNER_PORT}, probing port ${RESPONDER_PORT}`);

  socket.bind(SCANNER_PORT, () => {
    socket.setBroadcast(true);
    const probe = JSON.stringify({ type: 'vosra_scan' });

    addresses.forEach((addr, idx) => {
      setTimeout(() => {
        try { 
          socket.send(probe, 0, probe.length, RESPONDER_PORT, addr);
          console.log(`📤 [Scanner] Probe sent to ${addr}:${RESPONDER_PORT}`);
        } catch(e) {
          console.log(`⚠️ [Scanner] Failed to send to ${addr}: ${e.message}`);
        }
      }, idx * 100);
    });

    socket.on('message', (data, rinfo) => {
      try {
        const res = JSON.parse(data.toString());
        
        if (res.type !== 'vosra_discovery') {
          return;
        }

        const serverIP = res.serverIP || rinfo.address;
        const responseIP = rinfo.address;

 
        if (serverIP === myIP) {
          console.log(`⏭️ [Scanner] Skipping self: ${serverIP} (my IP: ${myIP})`);
          return;
        }
        
        if (responseIP === myIP) {
          console.log(`⏭️ [Scanner] Skipping self response: ${responseIP}`);
          return;
        }
      

        console.log(`📨 [Scanner] Discovery from ${responseIP}:${rinfo.port}`);
        console.log(`   - serverIP: ${serverIP}`);
        console.log(`   - myIP: ${myIP}`);

        if (!serverIP) {
          console.log(`⚠️ [Scanner] No serverIP in payload, skipping`);
          return;
        }

        const VIRTUAL_RANGES = [
          '172.17.','172.18.','172.19.','172.20.','172.21.','172.22.',
          '172.23.','172.24.','172.25.','172.26.','172.27.','172.28.',
          '172.29.','172.30.','172.31.',
          '192.168.56.','192.168.57.','192.168.58.','192.168.59.','192.168.60.',
          '10.0.75.','10.255.255.','127.','169.254.','0.'
        ];

        if (VIRTUAL_RANGES.some(r => serverIP.startsWith(r))) {
          console.log(`⚠️ [Scanner] Skipping virtual serverIP: ${serverIP}`);
          return;
        }

        if (!serverIP.startsWith('10.') && !serverIP.startsWith('192.168.')) {
          console.log(`⚠️ [Scanner] serverIP ${serverIP} not in private range, skipping`);
          return;
        }

        const wsPort = res.wsPort || 64739;
        const key = `${serverIP}:${wsPort}`;

        if (!foundServers.has(key)) {
          foundServers.set(key, {
            ip: serverIP,  
            serverIP: res.serverIP,
            name: res.serverName || 'VOSRA Server',
            wsPort: wsPort,
            udpPort: res.udpPort || 64741
          });
          console.log(`✅ [Scanner] Found server: ${serverIP}:${wsPort} (${res.serverName})`);
        } else {
          console.log(`⏭️ [Scanner] Duplicate: ${serverIP}:${wsPort}`);
        }

      } catch(e) {
        console.error('❌ [Scanner] Parse error:', e.message);
      }
    });

    setTimeout(() => {
      socket.close();
      const servers = Array.from(foundServers.values());
      console.log(`🔍 [Scanner] Complete. Found ${servers.length} server(s)`);
      servers.forEach(s => console.log(`  → ${s.name} at ${s.ip}:${s.wsPort}`));
      callback(servers, 'done');
    }, 3000);
  });

  socket.on('error', (err) => {
    console.error(`❌ [Scanner] Socket error: ${err.message}`);
    socket.close();
    callback([], 'error');
  });
};