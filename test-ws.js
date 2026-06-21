const WebSocket = require('ws');

console.log('🧪 Testing WebSocket connection...');

// CLIENT WEBSOCKET - CONNECT KE PROXY
const ws = new WebSocket('ws://localhost:64739');

ws.onopen = () => {
  console.log('✅ WebSocket OPEN');
  
  // Send auth
  ws.send(JSON.stringify({
    type: 'auth',
    username: 'TestUser',
    password: '',
    channelId: 'root'
  }));
  console.log('📤 Auth sent');
};

ws.onmessage = (ev) => {
  const data = JSON.parse(ev.data);
  console.log('📩 Received:', data.type);
  
  if (data.type === 'auth_success') {
    console.log('✅ Auth Success! Connection stable.');
    
  
    setTimeout(() => {
      console.log('📤 Sending test chat message...');
      ws.send(JSON.stringify({
        type: 'chat_message',
        text: 'Hello from Node.js test!',
        channelId: 'root'
      }));
      console.log('✅ Chat message sent successfully!');
      
   
      setTimeout(() => {
        console.log('🔌 Closing test connection...');
        ws.close();
        process.exit(0);
      }, 1000);
    }, 1000);
  }
  else if (data.type === 'auth_failed') {
    console.error('❌ Auth failed:', data.reason);
    ws.close();
    process.exit(1);
  }
};

ws.onclose = (event) => {
  console.log('🔌 WebSocket CLOSED - Code:', event.code, 'WasClean:', event.wasClean);
  process.exit(event.code === 1000 ? 0 : 1);
};

ws.onerror = (err) => {
  console.error('❌ WebSocket ERROR:', err.message);
  process.exit(1);
};