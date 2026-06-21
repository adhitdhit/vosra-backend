const dgram = require('dgram');
const os = require('os');

const DISCOVERY_PORT = 64740;
let socket = null;
let announceTimer = null;

// ============================================
// GET LOCAL IP (PRIORITIZE 192.168.x.x)
// ============================================
function getLocalIP() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  
  console.log('🌐 [Discovery] Detecting local IP...');
  
  for (const [name, iface] of Object.entries(interfaces)) {
    if (!iface) continue;
    
    for (const config of iface) {
      if (config.family === 'IPv4' && !config.internal) {
        console.log(`  📍 Found: ${config.address} (${name})`);
        
        // Skip virtual/VPN ranges
        if (isVirtualIP(config.address) || isVPNIP(config.address, name)) {
          console.log(`  ⚠️ Skipping virtual/VPN: ${config.address}`);
          continue;
        }
        
        // Prioritize 192.168.x.x (LAN)
        if (config.address.startsWith('192.168.')) {
          candidates.unshift({ ip: config.address, name: name, priority: 1 });
        } 
        // Then 10.x.x.x
        else if (config.address.startsWith('10.')) {
          candidates.push({ ip: config.address, name: name, priority: 2 });
        }
        // Others
        else {
          candidates.push({ ip: config.address, name: name, priority: 3 });
        }
      }
    }
  }
  
  // Sort by priority
  candidates.sort((a, b) => a.priority - b.priority);
  
  const selectedIP = candidates[0]?.ip || '127.0.0.1';
  console.log(`✅ [Discovery] Selected IP: ${selectedIP}`);
  
  return selectedIP;
}

// GET ALL BROADCAST ADDRESSES
function getBroadcastAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = new Set(['255.255.255.255']);
  
  for (const iface of Object.values(interfaces)) {
    if (!iface) continue;
    for (const config of iface) {
      if (config.family === 'IPv4' && !config.internal) {
        const ipParts = config.address.split('.');
        const broadcast = `${ipParts[0]}.${ipParts[1]}.${ipParts[2]}.255`;
        addresses.add(broadcast);
      }
    }
  }
  
  return Array.from(addresses);
}

// CHECK IF IP VIRTUAL (VPN/ZeroTier)
function isVirtualIP(ip) {
  const VIRTUAL_RANGES = [
    '172.17.', '172.18.', '172.19.', '172.20.', '172.21.', '172.22.',
    '172.23.', '172.24.', '172.25.',  // Docker
    '192.168.56.', '192.168.57.', '192.168.58.', '192.168.59.', '192.168.60.', // VirtualBox/VMware
    '10.0.75.', '10.255.255.', '127.', '169.254.', '0.'
  ];
  return VIRTUAL_RANGES.some(range => ip.startsWith(range));
}

// CHECK IF IP VPN/ZEROTIER
function isVPNIP(ip, name = '') {
  const VPN_RANGES = ['172.26.', '172.27.', '172.28.', '172.29.', '172.30.', '172.31.'];
  const VPN_NAMES = ['zerotier', 'tailscale', 'tun', 'tap', 'wg-', 'vpn'];
  
  return VPN_RANGES.some(r => ip.startsWith(r)) || 
         VPN_NAMES.some(n => name.toLowerCase().includes(n));
}

// ============================================
// START: Server mode
// ============================================
exports.startServerAnnounce = (serverInfo, callback) => {
  socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  
  // AUTO-DETECT IP KALO GAK DIISI
  const detectedIP = getLocalIP();
  const serverIP = serverInfo.serverIP || detectedIP;
  
  console.log('='.repeat(50));
  console.log('📡 [Discovery] Server Announce Starting...');
  console.log(`  🌐 Server IP: ${serverIP}`);
  console.log(`  📡 Server Name: ${serverInfo.serverName || 'VOSRA Server'}`);
  console.log(`  🔌 WebSocket Port: ${serverInfo.wsPort || 64739}`);
  console.log(`  🔌 UDP Port: ${serverInfo.udpPort || 64741}`);
  console.log('='.repeat(50));
  
  socket.bind(DISCOVERY_PORT, () => {
    socket.setBroadcast(true);
    console.log(`📡 Discovery: Announcing server on port ${DISCOVERY_PORT}`);
    
    const createAnnounceMessage = () => JSON.stringify({
      type: 'vosra_discovery',
      serverName: serverInfo.serverName || 'VOSRA Server',
      serverIP: serverIP,  // ←←← PAKAI IP YANG UDAH DI-DETECT!
      wsPort: serverInfo.wsPort || 64739,
      udpPort: serverInfo.udpPort || 64741,
      timestamp: Date.now()
    });

    // Initial announce
    const msg = createAnnounceMessage();
    const addresses = getBroadcastAddresses();
    
    addresses.forEach((addr, idx) => {
      setTimeout(() => {
        socket.send(msg, 0, msg.length, DISCOVERY_PORT, addr, (err) => {
          if (err) {
            console.error(`❌ Failed to send to ${addr}:`, err.message);
          } else {
            console.log(`📤 Announced to ${addr}`);
          }
        });
      }, idx * 200);
    });

    // Periodic announce every 5 seconds
    announceTimer = setInterval(() => {
      const msg = createAnnounceMessage();
      socket.send(msg, 0, msg.length, DISCOVERY_PORT, '255.255.255.255');
    }, 5000);

    // Handle scan requests
    socket.on('message', (data, rinfo) => {
      try {
        const req = JSON.parse(data.toString());
        if (req.type === 'vosra_scan') {
          const replyMsg = createAnnounceMessage();
          socket.send(replyMsg, 0, replyMsg.length, rinfo.port, rinfo.address);
          console.log(`📤 Replied to scan from ${rinfo.address} with IP: ${serverIP}`);
        }
      } catch (e) {
        console.error('❌ Error handling message:', e);
      }
    });

    socket.on('error', (err) => {
      console.error('❌ Discovery socket error:', err.message);
    });

    callback?.({ port: DISCOVERY_PORT, status: 'announcing', serverIP: serverIP });
  });
};

// ============================================
// Mode scan server di jaringan
// ============================================

exports.startClientScan = (callback) => {
  socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const foundServers = new Map();
  
  const MODE = process.env.VOSRA_MODE || 
               process.argv.find(a => a.startsWith('--mode='))?.split('=')[1] || 
               'local';
  
  console.log(`🔍 [Discovery] Mode: ${MODE}`);
  
  socket.bind(DISCOVERY_PORT, () => {
    socket.setBroadcast(true);
    console.log('🔍 Discovery: Scanning local network...');
    
    // ============================================
    // DETECT IP
    // ============================================
    const myIP = getLocalIP();
    console.log(`🔍 [Discovery] My IP: ${myIP}`);
  
    const addresses = getBroadcastAddresses();
    const probe = JSON.stringify({ type: 'vosra_scan' });
    
    addresses.forEach((addr, idx) => {
      setTimeout(() => {
        try {
          socket.send(probe, 0, probe.length, DISCOVERY_PORT, addr);
          console.log(`📤 Probe sent to ${addr}`);
        } catch(e) {
          console.error(`❌ Failed to send probe to ${addr}:`, e.message);
        }
      }, idx * 300);
    });
    
    socket.on('message', (data, rinfo) => {
      try {
        const res = JSON.parse(data.toString());
        if (res.type === 'vosra_discovery') {
          const responseIP = rinfo.address;
          const serverIP = res.serverIP || responseIP;
          
         
          if (serverIP === myIP) {
            console.log(`⏭️ [Discovery] Skipping self: ${serverIP} (my IP: ${myIP})`);
            return;
          }
          
          if (responseIP === myIP) {
            console.log(`⏭️ [Discovery] Skipping self response: ${responseIP}`);
            return;
          }
        
          
          console.log(`📨 Received discovery from ${responseIP}, serverIP: ${serverIP}`);
          console.log(`   - My IP: ${myIP}`);
          
          
          if (MODE === 'local') {
            if (isVirtualIP(serverIP) && !isVPNIP(serverIP)) {
              console.log(`⚠️ [${MODE}] Skipping virtual IP: ${serverIP}`);
              return;
            }
          }
        
          const key = `${serverIP}:${res.wsPort}`;
          if (!foundServers.has(key)) {
            foundServers.set(key, {
              ip: serverIP,
              serverIP: serverIP,
              name: res.serverName,
              wsPort: res.wsPort,
              udpPort: res.udpPort,
              lastSeen: Date.now()
            });
            console.log(`✅ Found server: ${res.serverName} at ${serverIP}:${res.wsPort}`);
            callback?.(Array.from(foundServers.values()), 'scanning');
          }
        }
      } catch (e) {
        console.error('❌ Error parsing response:', e);
      }
    });

    setTimeout(() => {
      socket.close();
      const servers = Array.from(foundServers.values());
      console.log(`🔍 Scan complete. Found ${servers.length} server(s)`);
      servers.forEach(s => console.log(`  → ${s.name} at ${s.ip}:${s.wsPort}`));
      callback?.(servers, 'done');
    }, 8000);
  });
};

exports.stop = () => {
  clearInterval(announceTimer);
  if (socket) socket.close();
  console.log('🛑 Discovery stopped');
};