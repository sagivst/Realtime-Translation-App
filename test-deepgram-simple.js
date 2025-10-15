/**
 * Simple Deepgram Live API Test
 */

const { createClient } = require('@deepgram/sdk');
require('dotenv').config();

const deepgramApiKey = process.env.DEEPGRAM_API_KEY;

console.log('\n🔍 Testing Deepgram Live/Streaming API Access...\n');

const deepgram = createClient(deepgramApiKey);

// Set a timeout to exit if connection doesn't open
const timeout = setTimeout(() => {
  console.log('❌ RESULT: Live/Streaming API NOT AVAILABLE\n');
  console.log('The WebSocket connection timed out, which indicates:');
  console.log('  - Your API key does not have streaming permissions');
  console.log('  - OR your account doesn\'t have streaming enabled\n');
  console.log('═'.repeat(60));
  console.log('NEXT STEPS:');
  console.log('═'.repeat(60));
  console.log('\n1. Visit your Deepgram Console:');
  console.log('   https://console.deepgram.com/\n');
  console.log('2. Check your API key:');
  console.log('   - Go to "API Keys" section');
  console.log('   - Check if this key has "Live Transcription" permission');
  console.log('   - Try creating a NEW API key with all permissions\n');
  console.log('3. Check your account plan:');
  console.log('   - Go to "Billing" or "Usage" tab');
  console.log('   - Verify you have credits or payment method');
  console.log('   - Check if "Streaming" is enabled on your plan\n');
  console.log('4. Test with new key:');
  console.log('   - Replace DEEPGRAM_API_KEY in .env');
  console.log('   - Run: node test-deepgram-simple.js\n');
  console.log('5. Alternative: Use a different STT provider:');
  console.log('   - Google Cloud Speech-to-Text (has streaming)');
  console.log('   - Azure Speech Services (has streaming)');
  console.log('   - AWS Transcribe Streaming\n');
  console.log('═'.repeat(60));
  console.log();
  process.exit(1);
}, 5000);

try {
  const connection = deepgram.listen.live({
    model: 'nova-2',
    language: 'en-US',
    smart_format: true
  });

  connection.on('Open', () => {
    console.log('✅ SUCCESS: Live/Streaming API is AVAILABLE!\n');
    console.log('Your Deepgram account has streaming access.');
    console.log('You can now use low-latency real-time transcription.\n');
    console.log('The connection issue in your app might be due to:');
    console.log('  - Network/firewall blocking WebSocket connections');
    console.log('  - Need to restart your server after fixing');
    console.log('  - Different environment variables\n');

    clearTimeout(timeout);
    connection.finish();

    setTimeout(() => process.exit(0), 500);
  });

  connection.on('Error', (error) => {
    console.error('❌ Connection Error:', error.message);
    console.error('\nError details:', error);

    clearTimeout(timeout);
    setTimeout(() => process.exit(1), 500);
  });

  connection.on('Close', () => {
    // Connection closed
  });

} catch (error) {
  clearTimeout(timeout);
  console.error('❌ Failed to create connection:', error.message);
  process.exit(1);
}
