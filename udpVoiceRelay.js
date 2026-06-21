const dgram = require('dgram');

const UDP_VOICE_PORT = 64741;
let server = null;
let clients = new Map();

exports.start = () => {
  server = dgram.createSocket('udp4');
  
  server.on('message', (msg, rinfo) => {
    try {
      const packet = JSON.parse(msg.toString());
      
      if (packet.type === 'udp_register') {
        clients.set(packet.sessionId, {
          address: rinfo.address,
          port: rinfo.port,
          channelId: packet.channelId
        });
        console.log(`📡 UDP registered: ${packet.sessionId} from ${rinfo.address}:${rinfo.port}`);
        return;
      }

      if (packet.type === 'voice_packet' && packet.sessionId) {
        const sender = clients.get(packet.sessionId);
        if (!sender) return;

        let sent = 0;
        clients.forEach((client, sid) => {
          if (sid === packet.sessionId || client.channelId !== sender.channelId) return;
          try {
            server.send(msg, 0, msg.length, client.port, client.address);
            sent++;
          } catch(e) {}
        });
        
        if (sent > 0) console.log(`🔊 UDP broadcast: ${packet.sessionId} → ${sent} clients`);
      }
    } catch(e) {
      console.error('❌ UDP Voice Error:', e.message);
    }
  });

  server.bind(UDP_VOICE_PORT, () => {
    console.log(`🎧 UDP Voice Relay listening on port ${UDP_VOICE_PORT}`);
  });

  exports.stop = () => {
    clients.clear();
    if (server) server.close();
  };
};