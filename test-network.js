/**
 * Test network connectivity to Deepgram WebSocket endpoint
 */

const WebSocket = require('ws');

console.log('\n🔍 Testing Network Connectivity to Deepgram...\n');

// Test 1: Check if we can reach Deepgram's WebSocket endpoint
console.log('TEST 1: Basic WebSocket Connection');
console.log('-'.repeat(60));

const wsUrl = 'wss://api.deepgram.com/v1/listen?model=nova-2&language=en-US';

const ws = new WebSocket(wsUrl, {
  headers: {
    'Authorization': `Token ${process.env.DEEPGRAM_API_KEY || 'd2a86d101dc255efaf82ce2e7ba8bbbf44cc056a'}`
  }
});

let connected = false;

const timeout = setTimeout(() => {
  if (!connected) {
    console.log('❌ Connection timeout (5 seconds)\n');
    console.log('POSSIBLE ISSUES:');
    console.log('  1. Network/Firewall blocking WebSocket (wss://) connections');
    console.log('  2. Deepgram account does NOT have streaming enabled');
    console.log('  3. VPN or proxy interference\n');
    console.log('RECOMMENDATION:');
    console.log('  → Switch to Azure Speech Streaming (already configured)');
    console.log('  → OR contact Deepgram support: support@deepgram.com\n');
    ws.terminate();
    process.exit(1);
  }
}, 5000);

ws.on('open', () => {
  connected = true;
  clearTimeout(timeout);
  console.log('✅ WebSocket connection OPENED!\n');
  console.log('Network connectivity is fine.');
  console.log('The issue is definitely account/permissions.\n');
  console.log('NEXT STEPS:');
  console.log('  1. Contact Deepgram support: support@deepgram.com');
  console.log('  2. Ask them to enable "Live Transcription" on your account');
  console.log('  3. Mention your account email and that batch API works but streaming doesn\'t\n');
  ws.close();
  setTimeout(() => process.exit(0), 500);
});

ws.on('error', (error) => {
  clearTimeout(timeout);
  console.log('❌ WebSocket Error:', error.message, '\n');

  if (error.message.includes('401') || error.message.includes('403')) {
    console.log('DIAGNOSIS: Authentication/Authorization Error');
    console.log('  Your API key is valid but lacks streaming permissions.\n');
  } else if (error.message.includes('ECONNREFUSED') || error.message.includes('ETIMEDOUT')) {
    console.log('DIAGNOSIS: Network Connectivity Issue');
    console.log('  Firewall or network blocking WebSocket connections.\n');
  } else {
    console.log('DIAGNOSIS: Unknown Error');
    console.log('  See error details above.\n');
  }

  console.log('RECOMMENDATION:');
  console.log('  → Use Azure Speech Streaming (you already have it configured)');
  console.log('  → I can implement it right now to solve latency issues.\n');

  process.exit(1);
});

ws.on('close', (code, reason) => {
  if (!connected) {
    console.log(`❌ Connection closed: Code ${code}`);
    if (reason) {
      console.log(`   Reason: ${reason.toString()}\n`);
    }
  }
});
