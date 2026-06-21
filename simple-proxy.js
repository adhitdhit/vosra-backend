process.on('uncaughtException', (err) => {
  console.error('❌ UNCAUGHT EXCEPTION:', err.message);
  console.error('Stack:', err.stack);
});

process.on('unhandledRejection', (reason) => {
  console.error('❌ UNHANDLED REJECTION:', reason);
});

const tls = require('tls');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const os = require('os'); 

const WS_PORT = 64739;
const MUMBLE_PORT = 64738;
const MUMBLE_HOST = '127.0.0.1';
const BACKEND_URL = 'http://localhost:3001';
const CONFIG_FILE = path.join(__dirname, 'config.json');


// MODE-BASED IP DETECTION

function getLocalLANIP() {
  const os = require('os');
  const interfaces = os.networkInterfaces();
  
  // DETECT 'local' (default) atau 'vpn'
  const MODE = process.env.VOSRA_MODE || 
               process.argv.find(a => a.startsWith('--mode='))?.split('=')[1] || 
               'local';
  
  console.log(`🔧 [IP Detection] Mode: ${MODE}`);
  
  // IP ranges virtual (Docker, VirtualBox, VMware)
  const VIRTUAL_RANGES = [
    '172.17.', '172.18.', '172.19.', '172.20.', '172.21.', '172.22.',
    '172.23.', '172.24.', '172.25.',  // Docker
    '192.168.56.', '192.168.57.', '192.168.58.', // VirtualBox/VMware
    '10.0.75.', '10.255.255.'
  ];
  
  // Virtual adapter names 
  const VIRTUAL_NAMES = [
    'docker', 'virtualbox', 'vmware', 'vbox', 'vmnet',
    'veth', 'br-', 'wsl', 'hyper-v'
  ];
  
  // VPN/ZeroTier names 
  const VPN_NAMES = ['zerotier', 'tailscale', 'tun', 'tap', 'wg-', 'vpn'];
  
  const SKIP_ALWAYS = ['127.', '169.254.', '0.'];
  
  const candidates = [];
  
  for (const name of Object.keys(interfaces)) {
    const lowerName = name.toLowerCase();
    
    for (const iface of interfaces[name]) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      if (SKIP_ALWAYS.some(r => iface.address.startsWith(r))) continue;
      
      const isVPN = VPN_NAMES.some(v => lowerName.includes(v));
      const isVirtual = VIRTUAL_NAMES.some(v => lowerName.includes(v)) || 
                        VIRTUAL_RANGES.some(r => iface.address.startsWith(r));
      
      // MODE LOGIC:
      if (MODE === 'local') {
        
        if (isVirtual || isVPN) continue;
      } else if (MODE === 'vpn') {
        
        if (isVPN) {
          candidates.push({ 
            address: iface.address, 
            name, 
            score: 200, 
            type: 'VPN/ZeroTier' 
          });
          continue;
        }
      }
      
      // Physical interfaces
      let score = 0;
      
      if (lowerName.includes('wi-fi') || lowerName.includes('wireless')) {
        score += 100;
      }
      
      if (lowerName.includes('ethernet') || lowerName.includes('local area') || lowerName.includes('jaringan')) {
        score += 90;
      }
      
      if (iface.gateway && iface.gateway !== '0.0.0.0') {
        score += 50;
      }
      
      if (iface.address.startsWith('10.') || iface.address.startsWith('192.168.')) {
        score += 30;
      }
      
      if (score > 0) {
        candidates.push({ address: iface.address, name, score });
      }
    }
  }
  
  // Select best
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    console.log(`✅ [IP Detection] Selected ${best.type || 'Physical'}: ${best.address} (${best.name}) - Score: ${best.score} (Mode: ${MODE})`);
    return best.address;
  }
  
  return '127.0.0.1';
}

const LOCAL_IP = getLocalLANIP();
console.log(`🌐 Server LAN IP: ${LOCAL_IP}`);

// Network Discovery
const { startServerAnnounce, startClientScan, stop: stopDiscovery } = require('./networkDiscovery');
const { start: startUdpRelay, stop: stopUdpRelay } = require('./udpVoiceRelay');


console.log('🌉 VOSRA Proxy Starting (Full Protocol)...');
console.log('   📡 WebSocket: 0.0.0.0:' + WS_PORT);
console.log('   🔐 Murmur TLS: ' + MUMBLE_HOST + ':' + MUMBLE_PORT);

const MsgType = {
  Version: 0, UDPTunnel: 1, Authenticate: 2, Ping: 3, Reject: 4,
  ServerSync: 5, ChannelRemove: 6, ChannelState: 7, UserRemove: 8,
  UserState: 9, BanList: 10, TextMessage: 11, PermissionDenied: 12,
  ACL: 13, QueryUsers: 14, CryptSetup: 15, ContextActionModify: 16,
  ContextAction: 17, UserList: 18, VoiceTarget: 19, PermissionQuery: 20,
  CodecVersion: 21, UserStats: 22, RequestBlob: 23, ServerConfig: 24
};

let mumbleSocket = null;
let mumbleBuffer = Buffer.alloc(0);
let mumbleConnected = false;
let mySessionId = 0;
let proxyUsername = 'VOSRA-Proxy';
let proxySessionId = 0;

let pingTimer = null;

const channels = new Map();
const users = new Map();
const wsClients = new Map();

let sessionCounter = 1000;

function getPasswordFromConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).serverPassword || '';
    }
  } catch (e) {}
  return '';
}

// sendStatsUpdate 
const sendStatsUpdate = async (type, data) => {
  try {
    const response = await fetch(BACKEND_URL + '/api/stats/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, data }),
      timeout: 2000  
    });
    
    if (!response.ok) {
      console.warn(`⚠️ Stats update failed: HTTP ${response.status}`);
    }
  } catch (err) {
  
    console.warn(`⚠️ Stats update error (${type}):`, err.message);
    
  }
};

function encodeVarint(value) {
  const bytes = [];
  while (value > 0x7f) {
    bytes.push((value & 0x7f) | 0x80);
    value >>= 7;
  }
  bytes.push(value);
  return Buffer.from(bytes);
}

function encodeVersionString(str) {
  const utf8 = Buffer.from(str || '', 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(utf8.length, 0);
  return Buffer.concat([lenBuf, utf8]);
}

function createMessage(type, payload) {
  const typeBuf = Buffer.alloc(2);
  typeBuf.writeUInt16BE(type, 0);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);
  return Buffer.concat([typeBuf, lenBuf, payload]);
}

function sendToMumble(type, payload) {
  if (!mumbleSocket || !mumbleSocket.writable || !mumbleConnected) return false;
  const msg = createMessage(type, payload);
  mumbleSocket.write(msg);
  return true;
}

function connectToMumble() {
  if (mumbleSocket && mumbleSocket.writable) return;
  
  console.log('\n🔗 Connecting to Murmur (TLS)...');
  mumbleBuffer = Buffer.alloc(0);
  
  // SIMPLE & COMPATIBLE TLS OPTIONS
  mumbleSocket = tls.connect({
    host: MUMBLE_HOST,
    port: MUMBLE_PORT,
    rejectUnauthorized: false  
    
  });
  
mumbleSocket.on('connect', () => {
  console.log('✅ TLS Connected to Murmur');
  if (mumbleSocket.getCipher) {
    console.log('   Cipher:', mumbleSocket.getCipher()?.name);
  }
  mumbleConnected = true;
  sendVersionMessage();

  // START AUTO-PING 
  if (pingTimer) clearInterval(pingTimer);
  pingTimer = setInterval(() => {
    if (mumbleConnected && mumbleSocket?.writable) {
      sendToMumble(MsgType.Ping, Buffer.alloc(12).fill(0));
      
    }
  }, 30000); 
});
  
  mumbleSocket.on('data', (chunk) => handleMumbleData(chunk));
  
 mumbleSocket.on('error', (err) => {
  console.error('❌ Murmur TLS Error:', err.message);
  console.error('   Code:', err.code);
  mumbleConnected = false;
  if (pingTimer) clearInterval(pingTimer); 
  setTimeout(connectToMumble, 3000);
});

mumbleSocket.on('close', () => {
  console.log('🔌 Murmur connection closed');
  mumbleConnected = false;
  mumbleSocket = null;
  if (pingTimer) clearInterval(pingTimer); 
  setTimeout(connectToMumble, 3000);
});
  mumbleSocket.setTimeout(60000);
}


function sendVersionMessage() {
  const major = Buffer.alloc(4); major.writeUInt32BE(1, 0);
  const minor = Buffer.alloc(4); minor.writeUInt32BE(4, 0);
  const patch = Buffer.alloc(4); patch.writeUInt32BE(0, 0);
  const release = encodeVersionString('VOSRA-Proxy');
  const payload = Buffer.concat([major, minor, patch, release]);
  sendToMumble(MsgType.Version, payload);
  console.log('   ↪️ Version: 1.4.0 sent');
}

function sendAuthenticateMessage() {
  const usernameBytes = Buffer.from(proxyUsername, 'utf8');
  const usernameLen = encodeVarint(usernameBytes.length);
  const usernameTag = Buffer.from([0x0A]);
  const usernamePart = Buffer.concat([usernameTag, usernameLen, usernameBytes]);
  
  const opusTag = Buffer.from([0x28]);
  const opusVal = Buffer.from([0x01]);
  const opusPart = Buffer.concat([opusTag, opusVal]);
  
  const payload = Buffer.concat([usernamePart, opusPart]);
  sendToMumble(MsgType.Authenticate, payload);
  console.log('   ↪️ Authenticate sent');
}

function handleMumbleData(chunk) {
  mumbleBuffer = Buffer.concat([mumbleBuffer, chunk]);
  
  while (mumbleBuffer.length >= 6) {
    const type = mumbleBuffer.readUInt16BE(0);
    const length = mumbleBuffer.readUInt32BE(2);
    
    if (mumbleBuffer.length < 6 + length) break;
    
    const payload = mumbleBuffer.slice(6, 6 + length);
    mumbleBuffer = mumbleBuffer.slice(6 + length);
    
    processMumbleMessage(type, payload);
  }
}





function processMumbleMessage(type, payload) {
  console.log('   ↪️ Received Type:', type, 'Length:', payload.length);
  
  switch (type) {
    case MsgType.Version:
      console.log('   ↪️ Version response');
      sendAuthenticateMessage();
      break;
    case MsgType.Authenticate:
      console.log('   ↪️ Authenticate response');
      break;
    case MsgType.ServerSync:
      if (payload.length >= 4) {
        proxySessionId = payload.readUInt32BE(0);
        console.log('   🎉 ServerSync: session=' + proxySessionId);
      }
      break;
    case MsgType.ChannelState:
      handleChannelStateFromMumble(payload);
      break;
    case MsgType.UserState:
      handleUserStateFromMumble(payload);
      break;
    case MsgType.UserRemove:
      handleUserRemove(payload);
      break;
    case MsgType.TextMessage:
      handleTextMessageFromMumble(payload);
      break;
    case MsgType.UDPTunnel:
    
      console.log('🎧 [MUMBLE] Voice packet received! Session:', payload.readUInt32BE(0));
      handleVoicePacket(payload);
      break;
    case MsgType.Ping:
      sendToMumble(MsgType.Ping, Buffer.alloc(12).fill(0));
      break;
    default:
      console.log('   ⚠️ Unknown message type:', type);
  }
}

function handleChannelStateFromMumble(payload) {
  let offset = 0;
  let channelId = 0;
  let channelName = 'Root';
  
  if (payload.length > offset) {
    const tag = payload.readUInt8(offset++);
    if ((tag & 0x07) === 1) {
      const len = payload.readUInt8(offset++);
      channelId = 0;
      for (let i = 0; i < len; i++) {
        channelId = (channelId << 8) | payload.readUInt8(offset++);
      }
    }
  }
  
  if (payload.length > offset) {
    const tag = payload.readUInt8(offset++);
    if ((tag & 0x07) === 2) {
      const len = payload.readUInt8(offset++);
      channelName = payload.slice(offset, offset + len).toString('utf8');
      offset += len;
    }
  }
  
  if (!channels.has(channelId)) {
    channels.set(channelId, { id: channelId, name: channelName, users: [] });
    console.log('   📁 Channel created:', channelName, '(ID:', channelId + ')');
    
    broadcastToWS({
      type: 'channel_created',
      channelId: channelId,
      channelName: channelName
    });
  }
}

function handleUserStateFromMumble(payload) {
  let offset = 0;
  let sessionId = null;
  let username = null;
  let channelId = null;
  let isMuted = false;
  let isDeafened = false;
  
  while (offset < payload.length) {
    const tag = payload.readUInt8(offset++);
    const wireType = (tag & 0x07);
    const fieldNum = (tag >> 3);
    
    let value = null;
    let len = 0;
    
    if (wireType === 0) {
      value = 0;
      let shift = 0;
      let byte;
      do {
        byte = payload.readUInt8(offset++);
        value |= (byte & 0x7F) << shift;
        shift += 7;
      } while (byte & 0x80);
    } else if (wireType === 2) {
      len = 0;
      let shift = 0;
      let byte;
      do {
        byte = payload.readUInt8(offset++);
        len |= (byte & 0x7F) << shift;
        shift += 7;
      } while (byte & 0x80);
      
      if (fieldNum === 2) {
        username = payload.slice(offset, offset + len).toString('utf8');
      }
      offset += len;
    }
    
    if (fieldNum === 1 && sessionId === null) sessionId = value;
    if (fieldNum === 3 && channelId === null) channelId = value;
    if (fieldNum === 4) isMuted = (value !== 0);
    if (fieldNum === 5) isDeafened = (value !== 0);
  }
  
 if (sessionId !== null && username) {
    const existingUser = users.get(sessionId);
    const isNewUser = !existingUser;
    
    users.set(sessionId, { /* ... */ });
    
    const userData = {
      sessionId: sessionId,
      username: username,
      channelId: channelId,
      isMuted: isMuted,
      isDeafened: isDeafened
    };
    
    if (isNewUser) {
      console.log('   👤 User joined:', username, '(session:', sessionId + ')');
      
    
      const isWebSocketUser = sessionId >= 1000;
      
      if (!isWebSocketUser) {
        
        broadcastToWS({
          type: 'user_joined',
          user: userData
        });
        
        broadcastToWS({
          type: 'system_message',
          text: username + ' joined the server',
          timestamp: Date.now()
        });
      } else {
        console.log('   ⏭️ Skipping user_joined broadcast for WebSocket user:', username);
      }
    } else {
      broadcastToWS({
        type: 'user_updated',
        user: userData
      });
    }
  }
  
}

function handleUserRemove(payload) {
  let offset = 0;
  let sessionId = null;
  
  while (offset < payload.length) {
    const tag = payload.readUInt8(offset++);
    const wireType = (tag & 0x07);
    const fieldNum = (tag >> 3);
    
    if (wireType === 0) {
      let value = 0;
      let shift = 0;
      let byte;
      do {
        byte = payload.readUInt8(offset++);
        value |= (byte & 0x7F) << shift;
        shift += 7;
      } while (byte & 0x80);
      
      if (fieldNum === 1) sessionId = value;
    }
  }
  
  if (sessionId !== null) { 
    const user = users.get(sessionId);
    if (user) {
      console.log('   👋 User left:', user.username);
      
      const channel = channels.get(user.channelId);
      if (channel) {
        channel.users = channel.users.filter(id => id !== sessionId);
      }
      
      broadcastToWS({
        type: 'user_left',
        sessionId: sessionId,
        username: user.username
      });
      
      broadcastToWS({
        type: 'system_message',
        text: user.username + ' left the server',
        timestamp: Date.now()
      });
      
      users.delete(sessionId);
    }
  }
}

function handleTextMessageFromMumble(payload) {
  console.log('   💬 Chat from Mumble');
  broadcastToWS({
    type: 'chat_message',
    mumblePayload: payload.toString('base64'),
    timestamp: Date.now()
  });
}
function handleVoicePacket(payload) {
  if (payload.length < 7) {
    console.log('⚠️ [VOICE] Payload too short, skipping');
    return;
  }
  
  const session = payload.readUInt32BE(0);
  const sequence = payload.readUInt16BE(5);
  const audioData = payload.slice(7);
  
  console.log('📦 [VOICE] From Mumble: session=' + session + ', seq=' + sequence + ', samples=' + audioData.length);
  
  // Cari channel dari sender (Mumble user)
  const senderUser = users.get(session);
  const targetChannelId = senderUser?.channelId;

  let sentCount = 0;
  wsClients.forEach((clientData, ws) => {
    // Tambah filter channel + exclude sender
    if (ws.readyState === WebSocket.OPEN && 
        clientData.isAuthenticated &&
        clientData.channelId === targetChannelId) {  
      
      try {
        ws.send(JSON.stringify({
          type: 'voice_packet',
          sessionId: session,
          sequence: sequence,
          data: Array.from(audioData),  
          timestamp: Date.now()
        }));
        sentCount++;
        console.log('   ↪️ Sent to', clientData.username, '(channel:', targetChannelId + ')');
      } catch (err) {
        console.error('   ❌ Failed to send to', clientData.username, ':', err.message);
      }
    }
  });
  
  console.log('   ✅ Broadcast to', sentCount, 'clients in channel', targetChannelId);
}
function broadcastToWS(message) {
  const data = JSON.stringify(message);
  wsClients.forEach((_, ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      try { ws.send(data); } catch (e) {}
    }
  });
}

// sendChannelUsers 
function sendChannelUsers(channelId) {
  const channel = channels.get(channelId);
  if (!channel) return;
  
  const usersInChannel = [];
  channel.users.forEach(sessionId => {
    const user = users.get(sessionId);
    if (user) {
      usersInChannel.push({
        sessionId: user.sessionId,
        username: user.username,
        channelId: user.channelId,
        isMuted: user.isMuted,
        isDeafened: user.isDeafened
      });
    }
  });
  
  // Send all clients 
  wsClients.forEach((clientData, ws) => {
    if (ws.readyState === WebSocket.OPEN && clientData.isAuthenticated && clientData.channelId === channelId) {
      ws.send(JSON.stringify({
        type: 'channel_users',
        channelId: channelId,
        users: usersInChannel
      }));
    }
  });
  
  console.log('📤 Sent channel_users to', channelId, ':', usersInChannel.length, 'users');
}

function sendUserStateToMumble(sessionId, username, channelId, isMuted, isDeafened) {
  const fields = [];
  
  const sessionTag = Buffer.from([0x08]);
  const sessionVal = encodeVarint(sessionId);
  fields.push(Buffer.concat([sessionTag, sessionVal]));
  
  const usernameBytes = Buffer.from(username, 'utf8');
  const usernameLen = encodeVarint(usernameBytes.length);
  const usernameTag = Buffer.from([0x12]);
  fields.push(Buffer.concat([usernameTag, usernameLen, usernameBytes]));
  
  const channelTag = Buffer.from([0x18]);
  const channelVal = encodeVarint(channelId);
  fields.push(Buffer.concat([channelTag, channelVal]));
  
  if (isMuted) {
    const muteTag = Buffer.from([0x20]);
    const muteVal = Buffer.from([0x01]);
    fields.push(Buffer.concat([muteTag, muteVal]));
  }
  
  if (isDeafened) {
    const deafTag = Buffer.from([0x28]);
    const deafVal = Buffer.from([0x01]);
    fields.push(Buffer.concat([deafTag, deafVal]));
  }
  
  const payload = Buffer.concat(fields);
  sendToMumble(MsgType.UserState, payload);
}

function sendChannelJoin(sessionId, channelId) {
  const userStatePayload = Buffer.alloc(8);
  userStatePayload.writeUInt32BE(sessionId, 0);
  userStatePayload.writeUInt32BE(channelId, 4);
  sendToMumble(MsgType.UserState, userStatePayload);
}

// ============================================
// WEBSOCKET SERVER SETUP 
// ============================================
const wss = new WebSocket.Server({ 
  port: WS_PORT, 
  host: '0.0.0.0',
  maxPayload: 2 * 1024 * 1024 
});

wss.on('listening', () => {
  console.log('✅ WebSocket Proxy listening on port ' + WS_PORT);
});


// ============================================
// CONNECTION HANDLER (Hanya untuk client baru)
// ============================================
wss.on('connection', (ws, req) => {
  console.log('\n📱 New WS client from ' + req.socket.remoteAddress);
  
  const fakeSession = sessionCounter++;
  
  wsClients.set(ws, {
    username: '',
    sessionId: fakeSession,
    channelId: 0,
    isAuthenticated: false,
    ws: ws
  });

  // ─────────────────────────────────────
  // MESSAGE HANDLER 
  // ─────────────────────────────────────
  ws.on('message', (rawData, isBinary) => {
    console.log('\n📨 [DEBUG] === MESSAGE RECEIVED ===');
    console.log('  - isBinary:', isBinary);
    console.log('  - rawData length:', rawData?.length);
    console.log('  - rawData:', rawData?.toString('utf8').substring(0, 150));



    const client = wsClients.get(ws);
    console.log('  - client exists:', !!client);
    console.log('  - client.isAuthenticated:', client?.isAuthenticated);

    const str = rawData.toString('utf8');
    if (str.includes('create_channel') || str.includes('channelName')) {
      console.log('📁 [DEBUG] Channel message:', str);
    }
    
    
   
    if (!client) {
      console.error('❌ [DEBUG] No client found!');
      return;
    }

    // AUTH HANDLER 
    if (!client.isAuthenticated) {
      try {
        console.log('🔐 [AUTH] Processing authentication...');
        const str = rawData.toString('utf8');
        const msg = JSON.parse(str);
        
        if (msg.type === 'auth') {
          console.log('🔐 [AUTH] Auth message for user:', msg.username);
          
          client.username = msg.username || 'User';
          client.channelId = msg.channelId || 0;
          const password = msg.password || '';
          
          const serverPass = getPasswordFromConfig();
          if (serverPass && password !== serverPass) {
            console.log('❌ [AUTH] Wrong password');
            ws.send(JSON.stringify({ type: 'auth_failed', reason: 'Wrong password' }));
            ws.close();
            return;
          }
          
          client.isAuthenticated = true;
          console.log('✅ [AUTH] Authenticated:', client.username);
            sendStatsUpdate('connect', {
            username: client.username,
            ip: req.socket.remoteAddress
          });
          
          users.set(client.sessionId, {
            sessionId: client.sessionId,
            username: client.username,
            channelId: client.channelId,
            isMuted: false,
            isDeafened: false,
            ws: ws
          });

          if (!channels.has(client.channelId)) {
            channels.set(client.channelId, { id: client.channelId, name: 'Root', users: [] });
          }
          if (!channels.get(client.channelId).users.includes(client.sessionId)) {
            channels.get(client.channelId).users.push(client.sessionId);
          }
          console.log('✅ [AUTH] Added to channel', client.channelId);
          
          // Build user list
          const userList = [];
          users.forEach((user, sid) => {
            if (!user || !user.ws) return;
            if (sid !== client.sessionId && 
                user.channelId === client.channelId && 
                user.ws.readyState === 1) {
              userList.push({
                sessionId: sid,
                username: user.username || 'Unknown',
                channelId: user.channelId || 0,
                isMuted: user.isMuted || false,
                isDeafened: user.isDeafened || false
              });
            }
          });
          console.log('✅ [AUTH] userList built:', userList.length, 'users');
          
          // KIRIM AUTH_SUCCESS
          try {
            console.log('📤 [AUTH] Sending auth_success...');
            const authSuccessMsg = JSON.stringify({
              type: 'auth_success',
              username: client.username,
              sessionId: client.sessionId,
              channelId: client.channelId,
              users: userList
            });
            
            ws.send(authSuccessMsg);
            console.log('✅ [AUTH] auth_success SENT!');
            
            // Broadcast user_joined
            wsClients.forEach((otherClient, otherWs) => {
              if (otherWs !== ws && 
                  otherClient.isAuthenticated && 
                  otherWs.readyState === 1 &&
                  otherClient.channelId === client.channelId) {
                try {
                  otherWs.send(JSON.stringify({
                    type: 'user_joined',
                    user: {
                      sessionId: client.sessionId,
                      username: client.username,
                      channelId: client.channelId,
                      isMuted: false,
                      isDeafened: false
                    }
                  }));
                } catch (err) {}
              }
            });
            
            broadcastToWS({
              type: 'system_message',
              text: client.username + ' joined the server',
              timestamp: Date.now()
            });
            
          

          } catch (sendErr) {
            console.error('❌ [AUTH] Failed to send auth_success:', sendErr.message);
          }

          return; 
        }
      } catch (e) {
        console.warn('⚠️ [AUTH] Invalid JSON:', e.message);
        return;
      }
    }

    // BINARY VOICE FORWARD
if (isBinary || (rawData instanceof Buffer && rawData[0] !== 0x7b)) {
  if (rawData.length > 0) {
    const voiceHeader = Buffer.alloc(7);
    voiceHeader.writeUInt32BE(client.sessionId, 0);
    voiceHeader.writeUInt8(0, 4);
    voiceHeader.writeUInt16BE(0, 5);
    const voicePayload = Buffer.concat([voiceHeader, rawData]);
    sendToMumble(MsgType.UDPTunnel, voicePayload);
    
    console.log('🎤 [VOICE] Broadcasting to channel', client.channelId);
    let broadcastCount = 0;
    
    wsClients.forEach((otherClient, otherWs) => {
      if (otherWs !== ws && 
          otherWs.readyState === 1 && 
          otherClient.isAuthenticated &&
          otherClient.channelId === client.channelId) {
        try {
          otherWs.send(JSON.stringify({
            type: 'voice_packet',
            sessionId: client.sessionId,
            sequence: 0,
            data: Array.from(rawData),
            timestamp: Date.now()
          }));
          broadcastCount++;
          console.log('  ↪️ Sent to', otherClient.username);
        } catch (err) {
          console.error('  ❌ Failed to send to', otherClient.username);
        }
      }
    });
    
    console.log('✅ Broadcast to', broadcastCount, 'clients');
  }
  return;
}

    // JSON COMMANDS (setelah auth)
    try {
      const str = rawData.toString('utf8');
      if (!str.trim().startsWith('{')) return;
      const msg = JSON.parse(str);

  // Voice packet (JSON fallback)
  if (msg.type === 'voice_packet') {
  console.log('🎤 [VOICE] JSON voice packet from', client.username, 'length:', msg.data?.length);
  
  if (msg.data && msg.data.length > 0) {
    // Send to Mumble 
    const voiceHeader = Buffer.alloc(7);
    voiceHeader.writeUInt32BE(client.sessionId, 0);
    voiceHeader.writeUInt8(0, 4);
    voiceHeader.writeUInt16BE(msg.sequence || 0, 5);
    const voicePayload = Buffer.concat([voiceHeader, Buffer.from(msg.data)]);
    sendToMumble(MsgType.UDPTunnel, voicePayload);
    
    // BROADCAST CLIENTS SAME CHANNEL
    let broadcastCount = 0;
    wsClients.forEach((otherClient, otherWs) => {
      if (otherWs !== ws && 
          otherWs.readyState === 1 && 
          otherClient.isAuthenticated &&
          otherClient.channelId === client.channelId) {
        try {
          otherWs.send(JSON.stringify({
            type: 'voice_packet',
            sessionId: client.sessionId,
            sequence: msg.sequence || 0,
            data: msg.data,
            timestamp: Date.now()
          }));
          broadcastCount++;
        } catch (err) {
          console.error('  ❌ Failed to broadcast to', otherClient.username);
        }
      }
    });
    
    console.log('✅ [VOICE] Broadcast to', broadcastCount, 'clients in channel', client.channelId);
  }
  return;
}

      // Chat message
      if (msg.type === 'chat_message') {
        console.log('💬 ' + client.username + ': ' + msg.text);
        
        const chatPayload = Buffer.concat([
          encodeVarint(client.sessionId),
          Buffer.from([0x12]),
          encodeVarint(msg.text.length),
          Buffer.from(msg.text, 'utf8')
        ]);
        sendToMumble(MsgType.TextMessage, chatPayload);

        wsClients.forEach((otherClientData, otherWs) => {
          if (otherWs !== ws && 
              otherWs.readyState === 1 && 
              otherClientData.isAuthenticated &&
              otherClientData.channelId === client.channelId) {
            otherWs.send(JSON.stringify({
              type: 'chat_message',
              username: client.username,
              text: msg.text,
              channelId: client.channelId,
              timestamp: Date.now()
            }));
          }
        });
        return;
      }

      // Join channel
      if (msg.type === 'join_channel') {
        const newChannelId = msg.channelId || 0;
        const oldChannelId = client.channelId;
        
        if (oldChannelId !== newChannelId) {
          const oldChannel = channels.get(oldChannelId);
          if (oldChannel) {
            oldChannel.users = oldChannel.users.filter(id => id !== client.sessionId);
          }
          
          client.channelId = newChannelId;
          const newChannel = channels.get(newChannelId);
          if (newChannel && !newChannel.users.includes(client.sessionId)) {
            newChannel.users.push(client.sessionId);
          }
          
          const user = users.get(client.sessionId);
          if (user) user.channelId = newChannelId;
          
          sendChannelJoin(client.sessionId, newChannelId);
          sendChannelUsers(newChannelId);
          
          console.log('🚪 ' + client.username + ' switched channel:', oldChannelId, '→', newChannelId);
          
          broadcastToWS({
            type: 'channel_changed',
            sessionId: client.sessionId,
            username: client.username,
            oldChannelId: oldChannelId,
            newChannelId: newChannelId
          });
          
          ws.send(JSON.stringify({
            type: 'channel_joined',
            channelId: newChannelId
          }));
        }
        return;
      }


      // User status changed
      if (msg.type === 'user_status_changed') {
        const user = users.get(client.sessionId);
        if (user) {
          user.isMuted = msg.isMuted || false;
          user.isDeafened = msg.isDeafened || false;
          
          sendUserStateToMumble(client.sessionId, client.username, client.channelId, user.isMuted, user.isDeafened);
          
          broadcastToWS({
            type: 'user_updated',
            user: {
              sessionId: client.sessionId,
              username: client.username,
              channelId: client.channelId,
              isMuted: user.isMuted,
              isDeafened: user.isDeafened
            }
          });
        }
        return;
      }

      // Request server scan
      if (msg.type === 'request_server_scan') {
        console.log('🔍 Client requested server scan...');
        startClientScan((servers, status) => {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({
              type: 'server_scan_result',
              servers: servers,
              status: status || 'done'
            }));
          }
        });
        return;
      }
         // Create new channel
      if (msg.type === 'create_channel') {
        console.log('📁 [CHANNEL] Creating channel:', msg.channelName);
        
        const newChannelName = msg.channelName?.trim();
        if (!newChannelName) {
          ws.send(JSON.stringify({
            type: 'channel_error',
            reason: 'Channel name cannot be empty'
          }));
          return;
        }
        

        // Generate new channel ID 
        const newChannelId = channels.size + 100; 
        
        // Add to channels map
        channels.set(newChannelId, {
          id: newChannelId,
          name: newChannelName,
          users: [],
          createdAt: Date.now()
        });
        
        console.log('✅ Channel created:', newChannelName, '(ID:', newChannelId + ')');
        
        // Send success response to creator
        ws.send(JSON.stringify({
          type: 'channel_created',
          channelId: newChannelId,
          channelName: newChannelName
        }));
        
        // Broadcast to ALL clients new channel
        broadcastToWS({
          type: 'channel_added',
          channel: {
            id: newChannelId,
            name: newChannelName,
            userCount: 0
          }
        });
        
        // Auto-join creator to new channel
        if (msg.autoJoin !== false) {
          const oldChannelId = client.channelId;
          const oldChannel = channels.get(oldChannelId);
          if (oldChannel) {
            oldChannel.users = oldChannel.users.filter(id => id !== client.sessionId);
          }
          
          client.channelId = newChannelId;
          const newChannel = channels.get(newChannelId);
          if (newChannel && !newChannel.users.includes(client.sessionId)) {
            newChannel.users.push(client.sessionId);
          }
                    
          const user = users.get(client.sessionId);
          if (user) user.channelId = newChannelId;
          
          sendChannelJoin(client.sessionId, newChannelId);
          sendChannelUsers(newChannelId);
          
          console.log('🚪 ' + client.username + ' auto-joined channel:', newChannelName);
          
          broadcastToWS({
            type: 'channel_changed',
            sessionId: client.sessionId,
            username: client.username,
            oldChannelId: oldChannelId,
            newChannelId: newChannelId
          });
        }
        
        return; 
      }

       } catch (e) {
      console.warn('⚠️ Invalid JSON after auth:', e.message);
      console.error('❌ Stack:', e.stack);
      
      return; 
    }
  });
  

  // ─────────────────────────────────────
  // CLOSE & ERROR HANDLERS 
  // ─────────────────────────────────────
  ws.on('close', () => {
    const client = wsClients.get(ws);
    console.log('🔌 Disconnected:', client ? client.username : 'unknown');
    
    if (client && client.isAuthenticated) {
      const user = users.get(client.sessionId);
      if (user) {
        const channel = channels.get(user.channelId);
        if (channel) {
          channel.users = channel.users.filter(id => id !== client.sessionId);
        }
        
        broadcastToWS({
          type: 'user_left',
          sessionId: client.sessionId,
          username: client.username
        });
        
        broadcastToWS({
          type: 'system_message',
          text: client.username + ' left the server',
          timestamp: Date.now()
        });
        
        users.delete(client.sessionId);
      }
      sendStatsUpdate('disconnect', {});
    }
    wsClients.delete(ws);
  });

  ws.on('error', (err) => {
    console.error('❌ WS error:', err.message);
  });

}); 

// ============================================
// GLOBAL STARTUP CODE 
// ============================================

// 🔗 CONNECT TO MUMBLE ENGINE FIRST 
console.log('\n🔗 Initializing Mumble connection...');
 if (typeof connectToMumble === 'function') {
  connectToMumble();
} else {
  console.error('❌ connectToMumble() function not found!');
}

// Start UDP services 
if (typeof startUdpRelay === 'function') {
  startUdpRelay();
}
if (typeof startServerAnnounce === 'function') {
  startServerAnnounce({
    serverName: 'VOSRA-Proxy',
    serverIP: LOCAL_IP,
    wsPort: WS_PORT,
    udpPort: 64741
  });
}

// Graceful shutdown handlers
process.on('SIGINT', () => {
  console.log('\n👋 Shutting down...');
  if (mumbleSocket) {
    mumbleSocket.end();
    mumbleSocket = null;
  }
  if (typeof pingTimer !== 'undefined' && pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  wss.close(() => {
    console.log('✅ Proxy closed');
    process.exit(0);
  });
});

process.on('SIGTERM', () => {
  console.log('\n👋 Received SIGTERM, shutting down...');
  if (mumbleSocket) {
    mumbleSocket.end();
    mumbleSocket = null;
  }
  if (typeof pingTimer !== 'undefined' && pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  wss.close(() => {
    console.log('✅ Proxy closed');
    process.exit(0);
  });
});

// Startup logs 
console.log('🚀 VOSRA Proxy ready (Full Protocol)');
console.log('📌 Process ID:', process.pid);
console.log('Press Ctrl+C to stop\n');