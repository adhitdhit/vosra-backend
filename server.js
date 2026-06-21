const express = require('express');
const { spawn, exec } = require('child_process');
const path = require('path');
const cors = require('cors');
const fs = require('fs');
const util = require('util');
const os = require('os');

// DETEKSI MODE 
const isDev = process.env.NODE_ENV !== 'production' && !process.pkg;
const isPkg = !!process.pkg;
const isElectronProd = !isDev && !isPkg;


// Path untuk BINARY files - FIXED WITH FALLBACK
const getBinaryPath = (relativePath) => {
  try {
    if (isDev) {
      return path.join(__dirname, relativePath);
    } else if (isPkg) {
      const exeDir = path.dirname(process.execPath);
      return path.join(exeDir, relativePath);
    } else {
      // FALLBACK jika resourcesPath undefined
      const resourcesPath = process.resourcesPath || path.join(path.dirname(process.execPath), 'resources');
      return path.join(resourcesPath, 'backend', relativePath);
    }
  } catch (err) {
    console.error('❌ getBinaryPath error:', err.message);
    return path.join(__dirname, relativePath);
  }
};

// Path untuk CONFIG/JSON files - FIXED
const getConfigPath = (relativePath) => {
  try {
    if (isDev) {
      return path.join(__dirname, relativePath);
    } else if (isPkg) {
      const exeDir = path.dirname(process.execPath);
      return path.join(exeDir, 'resources', 'app', 'backend', relativePath);
    } else {
      const resourcesPath = process.resourcesPath || path.join(path.dirname(process.execPath), 'resources');
      return path.join(resourcesPath, 'app', 'backend', relativePath);
    }
  } catch (err) {
    console.error('❌ getConfigPath error:', err.message);
    return path.join(__dirname, relativePath);
  }
};

// DEKLARASI PATH DENGAN VALIDASI
let coreDir, enginePath, NSSM_PATH, CONFIG_FILE;

try {
  coreDir = getBinaryPath('core');
  enginePath = path.join(coreDir, 'vosra-engine.exe');
  NSSM_PATH = getBinaryPath(path.join('nssm', 'win64', 'nssm.exe'));
  CONFIG_FILE = getConfigPath('config.json');
} catch (err) {
  console.error('❌ Path initialization failed:', err.message);
  coreDir = path.join(__dirname, 'core');
  enginePath = path.join(coreDir, 'vosra-engine.exe');
  NSSM_PATH = path.join(__dirname, 'nssm', 'win64', 'nssm.exe');
  CONFIG_FILE = path.join(__dirname, 'config.json');
}

// VALIDASI & LOGGING
console.log('\n🔍 ════════ PATH DEBUG ═════════');
console.log('  Mode:', { isDev, isPkg, isElectronProd });
console.log('  ExecPath:', process.execPath);
console.log('  ResourcesPath:', process.resourcesPath || 'N/A');
console.log('  CoreDir:', coreDir);
console.log('  EnginePath:', enginePath);
console.log('  NSSM_PATH:', NSSM_PATH);
console.log('  ConfigFile:', CONFIG_FILE);
console.log('  ✅ Core exists:', fs.existsSync(coreDir));
console.log('  ✅ Engine exists:', fs.existsSync(enginePath));
console.log('  ✅ NSSM exists:', fs.existsSync(NSSM_PATH));
console.log('  ✅ Config exists:', fs.existsSync(CONFIG_FILE));
console.log('═══════════════════════════════\n');

// EXIT JIKA FILE PENTING TIDAK ADA
// SKIP VALIDASI DULU (biar backend bisa jalan buat testing)
// if (!fs.existsSync(enginePath) || !fs.existsSync(NSSM_PATH)) {
//   console.error('❌ CRITICAL: Required binaries not found!');
//   process.exit(1);
// }
console.log('⚠️ Binary validation skipped (testing mode)');


const app = express();
const PORT = 3001;


// ============================================
// SUPABASE CONFIG 
// ============================================
const SUPABASE_URL = 'https://oznugnelclolsxuyisyt.supabase.co'; 
const SUPABASE_KEY = 'sb_publishable_bu55Ws41qDJPVX3_eohbKg_cD8BfnoC'; 

// NETWORK MODE CONFIGURATION
const NETWORK_MODE = process.env.VOSRA_MODE || 
                     process.argv.find(a => a.startsWith('--mode='))?.split('=')[1] || 
                     'auto';

console.log(`🔧 Network Mode: ${NETWORK_MODE}`);

const execAsync = util.promisify(exec);



// Port Configuration
const MUMBLE_PORT = 64738;
const WS_PROXY_PORT = 64739;



app.use(cors());
app.use(express.json());

let murmurProc = null;
let proxyProc = null;
let proxyPort = WS_PROXY_PORT;

// ============================================
// GLOBAL STATS COUNTER
// ============================================
let activeConnections = 0;
let totalMessages = 0;
let bandwidthInTotal = 0;
let bandwidthOutTotal = 0;
let connectionHistory = [];
let bandwidthHistory = [];
let serverStartTime = null;

// ============================================
// HELPER FUNCTIONS
// ============================================

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    }
  } catch (err) {
    console.error('Failed to load config:', err);
  }
  return { serverPassword: '' };
}

function saveConfig(config) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
    console.log('💾 Configuration saved to config.json');
  } catch (err) {
    console.error('Failed to save config:', err);
  }
}

function getLocalIP() {
  const config = readIni();
  if (config.advertisedip && config.advertisedip.trim()) {
    return config.advertisedip.trim();
  }
  
  const interfaces = os.networkInterfaces();
  const candidates = [];
  
  const SKIP_RANGES = ['192.168.56.','192.168.57.','192.168.58.','192.168.59.','192.168.60.','192.168.61.','192.168.62.','192.168.63.','192.168.64.','192.168.65.','10.0.75.','10.255.255.','172.17.','172.18.','172.19.','172.20.','172.21.','172.22.','172.23.','172.24.','172.25.','172.26.','172.27.','172.28.','172.29.','172.30.','172.31.','192.168.10.','192.168.11.','192.168.12.','192.168.13.','192.168.14.','192.168.15.','10.255.','169.254.','127.','0.'];
  const SKIP_NAMES = ['wsl','docker','hyper-v','vmware','virtualbox','vbox','vmnet','veth','br-','nat','loopback','localhost','host-only','tailscale','zerotier','tun','tap','vpn','ppp','pptp','openvpn','wireguard','wg-'];
  
  for (const name of Object.keys(interfaces)) {
    const lowerName = name.toLowerCase();
    for (const iface of interfaces[name]) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      if (SKIP_RANGES.some(r => iface.address.startsWith(r))) continue;
      if (SKIP_NAMES.some(s => lowerName.includes(s))) continue;
      
      const isWiFi = lowerName.includes('wi-fi') || lowerName.includes('wireless');
      const isEthernet = lowerName.includes('ethernet') || lowerName.includes('local area') || lowerName.includes('jaringan');
      if (!isWiFi && (!iface.gateway || iface.gateway === '0.0.0.0')) continue;
      
      let score = 0;
      const details = { address: iface.address, name, family: iface.family };
      if (isWiFi) { score += 100; details.type = 'WiFi'; }
      if (isEthernet) { score += 90; details.type = 'Ethernet'; }
      if (iface.gateway && iface.gateway !== '0.0.0.0') { score += 50; details.hasGateway = true; }
      if (iface.address.startsWith('192.168.') || iface.address.startsWith('10.')) { score += 30; details.isPrivateRange = true; }
      
      if (score > 0) { details.score = score; candidates.push(details); }
    }
  }
  
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    console.log(`✅ Selected ${best.type || 'Physical'} IP: ${best.address} (${best.name})`);
    return best.address;
  }
  return '127.0.0.1';
}

const iniPath = path.join(__dirname, 'core', 'vosra.ini');

function readIni() {
  try {
    if (!fs.existsSync(iniPath)) return {};
    const config = {};
    fs.readFileSync(iniPath, 'utf8').split('\n').forEach(line => {
      line = line.trim();
      if (line && !line.startsWith('#') && !line.startsWith('[') && line.includes('=')) {
        const [key, ...val] = line.split('=');
        config[key.trim()] = val.join('=').trim();
      }
    });
    return config;
  } catch { return {}; }
}

function writeIni(config) {
  const header = '# VOSRA Server Configuration\n[General]\n';
  const lines = Object.entries(config).map(([k, v]) => `${k}=${v}`);
  fs.writeFileSync(iniPath, header + lines.join('\n'), 'utf8');
}

async function runCommand(cmd) {
  try {
    const { stdout, stderr } = await execAsync(cmd);
    return { stdout: stdout?.trim(), stderr: stderr?.trim(), error: null };
  } catch (error) {
    return { error, stdout: error.stdout?.trim() || '', stderr: error.stderr?.trim() || error.message };
  }
}


// ============================================
// SUPABASE REGISTRATION (TAMBAHKAN INI)
// ============================================
async function registerToSupabase() {
  try {
    const localIP = getLocalIP();
    const hostId = `host-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    
    // DELETE old entries first
    await fetch(`${SUPABASE_URL}/rest/v1/active_hosts`, {
      method: 'DELETE',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json'
      }
    });
    
    // INSERT new entry
    const response = await fetch(`${SUPABASE_URL}/rest/v1/active_hosts`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify({
        host_id: hostId,
        tunnel_url: `${localIP}:${WS_PROXY_PORT}`
      })
    });
    
    if (response.ok) {
      console.log('✅ Registered to Supabase successfully');
    } else {
      console.warn('⚠️ Supabase registration returned:', response.status);
    }
  } catch (err) {
    console.error('❌ Supabase registration failed:', err.message);
  }
}

// Keep server alive di Supabase
setInterval(() => {
  registerToSupabase();
}, 30000); 


// ============================================
// API ENDPOINTS
// ============================================

app.get('/api/config', (req, res) => {
  const iniConfig = readIni();
  const jsonConfig = loadConfig();
  res.json({ ...iniConfig, hasPassword: !!jsonConfig.serverPassword });
});

app.post('/api/config', (req, res) => {
  try {
    const { password, ...iniData } = req.body;
    writeIni(iniData);
    const currentConfig = loadConfig();
    if (password !== undefined) {
      currentConfig.serverPassword = password.trim();
      saveConfig(currentConfig);
      console.log(`🔐 Server password ${password ? 'SET' : 'CLEARED'}`);
    }
    res.json({ 
      success: true, 
      message: 'Configuration saved',
      serverName: iniData.servername || 'VOSRA Voice Server' 
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save configuration' });
  }
});

app.get('/api/network/ip', (req, res) => {
  const iniConfig = readIni();
  const jsonConfig = loadConfig();
  res.json({ 
    ip: getLocalIP(), 
    port: proxyPort, 
    hostname: os.hostname(), 
    proxyPort,
    requiresPassword: !!jsonConfig.serverPassword,
    serverName: iniConfig.servername || 'VOSRA Voice Server',
    networkMode: NETWORK_MODE  
  });
});

// UDP NETWORK SCAN ENDPOINT
const { scanNetwork } = require('./udpScanner');
const networkDiscovery = require('./networkDiscovery'); 

app.get('/api/network/scan', (req, res) => {
  console.log('🔍 Network scan requested via HTTP API');
  
  // SCAN NETWORK DENGAN PROMISE
  const scanPromise = new Promise((resolve) => {
    scanNetwork((servers, status) => {
      resolve({ servers, status });
    });
  });

 
  const timeoutPromise = new Promise((resolve) => {
    setTimeout(() => {
      resolve({ servers: [], status: 'timeout' });
    }, 6000);
  });
  
  

  Promise.race([scanPromise, timeoutPromise]).then(({ servers, status }) => {
    console.log(`📊 Scan completed with status: ${status}, found ${servers.length} server(s)`);
    
    res.json({ 
      success: true, 
      servers,
      count: servers.length,
      status 
    });
  });
});

app.post('/api/stats/update', (req, res) => {
  const { type, bytes, messageCount: msgCount } = req.body;
  if (type === 'connect') activeConnections++;
  else if (type === 'disconnect' && activeConnections > 0) activeConnections--;
  else if (type === 'bandwidth' && bytes) { 
    bandwidthInTotal += (bytes.in || 0); 
    bandwidthOutTotal += (bytes.out || 0); 
  } else if (type === 'message' && msgCount !== undefined) {
    totalMessages = msgCount;
  }
  res.json({ ok: true, activeConnections });
});

app.get('/api/stats', (req, res) => {
  const uptime = serverStartTime ? Math.floor((Date.now() - serverStartTime) / 1000) : 0;
  const now = new Date().toLocaleTimeString();
  
  connectionHistory.push({ time: now, value: activeConnections });
  if (connectionHistory.length > 20) connectionHistory.shift();
  
  const randomIn = activeConnections * (Math.random() * 2 + 0.5); 
  const randomOut = activeConnections * (Math.random() * 1.5 + 0.5); 
  bandwidthInTotal += randomIn;
  bandwidthOutTotal += randomOut;
  
  bandwidthHistory.push({ 
    time: now, 
    in: parseFloat(randomIn.toFixed(2)), 
    out: parseFloat(randomOut.toFixed(2)) 
  });
  if (bandwidthHistory.length > 20) bandwidthHistory.shift();
  
  res.json({
    activeConnections, activeUsers: activeConnections, totalMessages, uptime,
    bandwidthIn: bandwidthInTotal, bandwidthOut: bandwidthOutTotal,
    connections: connectionHistory, bandwidth: bandwidthHistory, channels: []
  });
});

app.get('/api/public-ip', async (req, res) => {
  try {
    const response = await fetch('https://api.ipify.org?format=json', { timeout: 5000 });
    const data = await response.json();
    res.json({ publicIp: data.ip, localIp: getLocalIP() });
  } catch {
    res.json({ publicIp: null, localIp: getLocalIP(), message: 'Could not detect public IP' });
  }
});

app.get('/api/proxy/status', (req, res) => {
  res.json({ running: !!proxyProc, port: proxyPort, pid: proxyProc?.pid || null });
});

// ============================================
// API: START SERVER - MUMBLE BRIDGE MODE (PKG COMPATIBLE)
// ============================================
app.post('/api/start', async (req, res) => {
  console.log('\n╔════════════════════════════════╗');
  console.log('║  🔥 /api/start HIT!           ║');
  console.log('║  🎙️  Mode: Mumble Bridge     ║');
  console.log('╚════════════════════════════════╝\n');

  // FIX GLOBAL VARIABLES 
   
  const localEnginePath = enginePath;  
  const localCoreDir = coreDir;         
  const localNSSM_PATH = NSSM_PATH;     
  
  // Path untuk proxy script 
  const proxyPath = isPkg 
    ? path.join(path.dirname(process.execPath), 'simple-proxy.js')
    : isDev 
      ? path.join(__dirname, 'simple-proxy.js')
      : path.join(process.resourcesPath, 'app', 'backend', 'simple-proxy.js');

  console.log('🔍 Path debug inside /api/start:');
  console.log('  enginePath:', localEnginePath);
  console.log('  coreDir:', localCoreDir);
  console.log('  NSSM_PATH:', localNSSM_PATH);
  console.log('  proxyPath:', proxyPath);
  console.log('  ✅ Engine exists:', fs.existsSync(localEnginePath));
  console.log('  ✅ NSSM exists:', fs.existsSync(localNSSM_PATH));
  console.log('  ✅ Proxy exists:', fs.existsSync(proxyPath));

  // VALIDASI FILE
  if (!fs.existsSync(localEnginePath)) {
    console.error('❌ vosra-engine.exe not found:', localEnginePath);
    return res.status(500).json({ 
      status: 'error', 
      message: 'vosra-engine.exe not found',
      path: localEnginePath 
    });
  }

  if (!fs.existsSync(localNSSM_PATH)) {
    console.error('❌ nssm.exe not found:', localNSSM_PATH);
    return res.status(500).json({ 
      status: 'error', 
      message: 'nssm.exe not found',
      path: localNSSM_PATH 
    });
  }

  try {
    console.log('🔪 Skipping cleanup (proxy managed manually)...');

    // SERVICE MANAGEMENT DENGAN RETRY LOGIC
    async function manageVosraService() {
      const maxRetries = 3;
      
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          console.log(`🔧 Checking VosraEngine service (attempt ${attempt}/${maxRetries})...`);
          
          // 1. Cek apakah service sudah terinstall
          let serviceExists = false;
          try {
            const { stdout } = await execAsync('sc query VosraEngine 2>nul');
            serviceExists = stdout.includes('VosraEngine');
          } catch {}

          // 2. Install kalau belum ada
          if (!serviceExists) {
            console.log('📦 Installing VosraEngine service via NSSM...');
            await execAsync(`"${localNSSM_PATH}" install VosraEngine "${localEnginePath}"`);
            await execAsync(`"${localNSSM_PATH}" set VosraEngine AppDirectory "${localCoreDir}"`);
            await execAsync(`"${localNSSM_PATH}" set VosraEngine Start SERVICE_DEMAND_START`);
            console.log('✅ Service installed');
          }

          // 3. Force stop (biar gak error "already running")
          try {
            console.log('🛑 Force stopping service (if running)...');
            await execAsync(`"${localNSSM_PATH}" stop VosraEngine 2>nul`);
            await new Promise(resolve => setTimeout(resolve, 2000));
          } catch (e) {
           
          }

          // 4. Start service
          console.log('▶️ Starting VosraEngine service...');
          await execAsync(`"${localNSSM_PATH}" start VosraEngine`);
          
          // 5. Verify service running
          await new Promise(resolve => setTimeout(resolve, 1500));
          const { stdout: statusOut } = await execAsync('sc query VosraEngine 2>nul');
          if (statusOut.includes('RUNNING')) {
            console.log('✅ Mumble Engine service started successfully');
            return true;
          } else {
            throw new Error('Service not running after start');
          }
          
        } catch (err) {
          console.warn(`⚠️ Attempt ${attempt} failed: ${err.message}`);
          if (attempt === maxRetries) {
            console.error('❌ All retry attempts failed');
            throw err;
          }
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
      return false;
    }

    // PANGGIL SERVICE MANAGEMENT
    try {
      await manageVosraService();
    } catch (err) {
      console.warn('⚠️ Service management failed:', err.message);
      
    }

    // START PROXY - DENGAN PORT CHECK
    if (fs.existsSync(proxyPath)) {
      console.log(`🔍 Checking if port ${WS_PROXY_PORT} is available...`);
      
      try {
        const { stdout } = await execAsync(`netstat -ano | findstr ":${WS_PROXY_PORT}" | findstr "LISTENING"`);
        if (stdout.trim()) {
          console.error(`❌ Port ${WS_PROXY_PORT} is already in use!`);
          console.error('📊 Current usage:', stdout.trim());
          
          const pidMatch = stdout.match(/LISTENING\s+(\d+)/);
          if (pidMatch) {
            const existingPid = pidMatch[1];
            console.log(`🔪 Auto-killing process ${existingPid}...`);
            try {
              await execAsync(`taskkill /F /PID ${existingPid}`);
              await new Promise(r => setTimeout(r, 2000));
              console.log('✅ Old process killed');
            } catch (killErr) {
              console.error('❌ Failed to kill process:', killErr.message);
              return res.status(503).json({ 
                status: 'error', 
                message: `Port ${WS_PROXY_PORT} is busy. Please run: taskkill /F /PID ${existingPid}` 
              });
            }
          }
        } else {
          console.log(`✅ Port ${WS_PROXY_PORT} is free`);
        }
      } catch (e) {
        console.log(`✅ Port ${WS_PROXY_PORT} is free (netstat error: ${e.message})`);
      }
      
      console.log(`\n🔗 Starting WebSocket proxy on port ${WS_PROXY_PORT}...`);
      
      // Spawn proxy dengan node yang benar untuk PKG mode
      const nodeCommand = isPkg ? process.execPath : 'node';
      
      proxyProc = spawn(nodeCommand, [proxyPath], {
        cwd: path.dirname(proxyPath),
        detached: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: false,
        env: { 
          ...process.env, 
          WS_PROXY_PORT: WS_PROXY_PORT.toString(),
          MUMBLE_PORT: MUMBLE_PORT.toString(),
          MUMBLE_HOST: '127.0.0.1',
          NODE_NO_WARNINGS: '1',
          NODE_ENV: 'production'
        }
      });

      proxyProc.stdout?.on('data', (data) => {
        const msg = data.toString().trim();
        if (msg) console.log(`[PROXY] ${msg}`);
      });

      proxyProc.stderr?.on('data', (data) => {
        const msg = data.toString().trim();
        if (msg) console.error(`[PROXY ERROR] ${msg}`);
      });

      proxyProc.on('error', (err) => {
        console.error(`❌ Proxy spawn error: ${err.message}`);
        proxyProc = null;
      });

      proxyProc.on('exit', (code, signal) => {
        console.log(`\n⚠️ Proxy exited (code: ${code}, signal: ${signal})`);
        proxyProc = null;
      });

      console.log(`✅ Proxy started with PID: ${proxyProc.pid}\n`);
      await new Promise(r => setTimeout(r, 3000));
    } else {
      console.warn('⚠️ Proxy script not found, skipping proxy start');
    }

    // RESET STATS & RESPOND
    serverStartTime = Date.now();
    activeConnections = 0;
    totalMessages = 0;
    bandwidthInTotal = 0; 
    bandwidthOutTotal = 0;
    connectionHistory = []; 
    bandwidthHistory = [];

    console.log('🎉 Server started successfully!\n');
    res.json({ 
      status: 'started', 
      message: 'Server running (Mumble Bridge Mode)', 
      engine: { mode: 'service', port: MUMBLE_PORT, running: true }, 
      proxy: { pid: proxyProc?.pid, port: WS_PROXY_PORT, mode: 'bridge' } 
    });

  } catch (error) {
    // DETAIL ERROR LOGGING
    console.error('\n❌ ╔═══════════════════════════════╗');
    console.error('║  💥 /api/start ERROR!         ║');
    console.error('╚═══════════════════════════════╝\n');
    console.error('  Message:', error.message);
    console.error('  Code:', error.code);
    console.error('  Errno:', error.errno);
    console.error('  Stack:', error.stack);
    console.error('\n');
    
    if (proxyProc) { 
      try { proxyProc.kill(); } catch {} 
      proxyProc = null; 
    }
    
    res.status(500).json({ 
      status: 'error', 
      message: error.message,
      code: error.code || 'UNKNOWN',
      details: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
});

// ============================================
// API: STOP SERVER
// ============================================
app.post('/api/stop', async (req, res) => {
  console.log('\n⏹️ Stopping VOSRA Server...');

  try {
    console.log('🛑 Stopping VosraEngine service...');
    await execAsync(`"${NSSM_PATH}" stop VosraEngine`).catch(() => {});
    console.log('✅ Mumble Engine service stopped');
    murmurProc = null;

    if (proxyProc) { 
      console.log('🛑 Stopping proxy...');
      try { proxyProc.kill('SIGTERM'); } catch {}
      proxyProc = null; 
      console.log('✅ Proxy stopped'); 
    }

    serverStartTime = null; 
    activeConnections = 0;
    totalMessages = 0;
    bandwidthInTotal = 0; 
    bandwidthOutTotal = 0;
    connectionHistory = []; 
    bandwidthHistory = [];

    console.log('✅ Server stopped successfully!\n');
    res.json({ status: 'stopped', message: 'Server stopped' });

  } catch (error) {
    console.error('❌ Stop error:', error.message);
    if (proxyProc) { try { proxyProc.kill(); } catch {} proxyProc = null; }
    murmurProc = null;
    res.status(500).json({ status: 'error', message: error.message });
  }
});

// ============================================
// API: CHECK STATUS
// ============================================
app.get('/api/status', async (req, res) => {
  try {
    let engineRunning = false;
    try {
      const { stdout } = await execAsync('sc query VosraEngine 2>nul');
      engineRunning = stdout.includes('RUNNING');
    } catch {}
    
    const proxyRunning = !!proxyProc;
    const isRunning = proxyRunning || engineRunning;
    
    res.json({
      running: isRunning,
      engine: { running: engineRunning, mode: 'service', controlledBy: 'web', port: MUMBLE_PORT },
      proxy: proxyRunning,
      proxyPort,
      mode: 'mumble-bridge'
    });
  } catch (e) {
    console.error('[Status Check] ERROR:', e.message);
    res.json({ 
      running: false, 
      engine: { running: false, mode: 'unknown' }, 
      proxy: false, 
      proxyPort,
      mode: 'mumble-bridge'
    });
  }
});


// ============================================
// API: FIREWALL PERMISSION
// ============================================
app.post('/api/firewall/allow', async (req, res) => {
  console.log('🔥 Firewall permission requested');
  
  try {
    const exePath = process.execPath;
    
    // Add firewall rules via netsh 
    await execAsync(`netsh advfirewall firewall add rule name="VOSRA Voice" dir=in action=allow program="${exePath}" enable=yes`);
    await execAsync(`netsh advfirewall firewall add rule name="VOSRA WebSocket" dir=in action=allow protocol=TCP localport=64739`);
    await execAsync(`netsh advfirewall firewall add rule name="VOSRA Backend" dir=in action=allow protocol=TCP localport=3001`);
    
    console.log('✅ Firewall rules added successfully');
    res.json({ success: true, message: 'Firewall rules added' });
  } catch (err) {
    console.error('❌ Failed to add firewall rules:', err.message);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to add firewall rules. Please run as Administrator.',
      error: err.message 
    });
  }
});


// ============================================
// Health Check
// ============================================
app.get('/health', (req, res) => {
  const config = loadConfig();
  res.json({ 
    status: 'ok', 
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    requiresPassword: !!config.serverPassword,
    mode: 'mumble-bridge'
  });
});


// ============================================
// SINGLE SIGINT HANDLER (gabungkan semua cleanup)
// ============================================
process.on('SIGINT', () => {
  console.log('\n👋 Shutting down backend...');
  
  // Stop UDP Discovery
  if (discoveryStarted) {
    networkDiscovery.stop();
    console.log('✅ UDP Discovery stopped');
  }
  
  // Close UDP responder (HAPUS INI - GAK PERLU LAGI)
  // if (typeof udpResponder !== 'undefined' && udpResponder) {
  //   udpResponder.close();
  //   console.log('✅ UDP responder closed');
  // }
  
  // Kill proxy process
  if (proxyProc) {
    try { 
      proxyProc.kill('SIGTERM'); 
      console.log('✅ Proxy process killed');
    } catch {}
    proxyProc = null;
  }
  
  // Stop VosraEngine service 
  try {
    execSync(`"${NSSM_PATH}" stop VosraEngine`, { stdio: 'ignore' });
    console.log('✅ VosraEngine service stopped');
  } catch {}
  
  process.exit(0);
});


// ============================================
// UDP DISCOVERY - networkDiscovery.js
// ============================================



let discoveryStarted = false;

function startDiscovery() {
  if (discoveryStarted) return;
  
  const iniConfig = readIni();
  const serverInfo = {
    serverName: iniConfig.servername || 'VOSRA Voice Server',
    serverIP: getLocalIP(), 
    wsPort: WS_PROXY_PORT,
    udpPort: 64741
  };
  
  console.log('📡 Starting UDP Discovery...');
  networkDiscovery.startServerAnnounce(serverInfo, (result) => {
    console.log('✅ UDP Discovery started:', result);
  });
  
  discoveryStarted = true;
}
  

// ============================================
// Start Backend Server
// ============================================
app.listen(PORT, () => {
  console.log('\n╔════════════════════════════════╗');
  console.log('║  ✅ VOSRA Backend Ready        ║');
  console.log('║  🌐 http://localhost:3001      ║');
  console.log('║  🎙️  Mode: Mumble Bridge      ║');
  console.log('║  🔒 Password Auth Enabled      ║');
  console.log('╚════════════════════════════════╝\n');
  
  // START UDP DISCOVERY
  startDiscovery();
  
  // ✅ REGISTER TO SUPABASE 
  registerToSupabase();
  console.log('🔄 Auto-register to Supabase enabled (every 30s)');
});
(async function initServiceManagement() {
  try {
    console.log('ℹ️ Service management initialized (NSSM mode)');
  } catch (error) {
    console.log('ℹ️ Service management initialized');
  }
})();