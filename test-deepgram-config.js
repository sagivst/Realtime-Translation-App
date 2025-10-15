/**
 * Deepgram Account Configuration Test
 *
 * This script tests:
 * 1. API key validity
 * 2. Batch/Prerecorded API access
 * 3. Live/Streaming API access
 * 4. Account limits and permissions
 */

const { createClient } = require('@deepgram/sdk');
require('dotenv').config();

const deepgramApiKey = process.env.DEEPGRAM_API_KEY;

console.log('='.repeat(60));
console.log('DEEPGRAM ACCOUNT CONFIGURATION TEST');
console.log('='.repeat(60));
console.log();

if (!deepgramApiKey) {
  console.error('❌ DEEPGRAM_API_KEY not found in .env file');
  process.exit(1);
}

console.log('✓ API Key found:', deepgramApiKey.substring(0, 20) + '...');
console.log();

async function testDeepgramConfig() {
  const deepgram = createClient(deepgramApiKey);

  // Test 1: Check API key with a simple prerecorded request
  console.log('TEST 1: Prerecorded/Batch API Access');
  console.log('-'.repeat(60));
  try {
    // Create a minimal audio buffer (silence)
    const sampleRate = 16000;
    const duration = 0.1; // 100ms
    const numSamples = Math.floor(sampleRate * duration);
    const audioBuffer = Buffer.alloc(numSamples * 2); // 16-bit audio

    const { result, error } = await deepgram.listen.prerecorded.transcribeFile(
      audioBuffer,
      {
        model: 'nova-2',
        language: 'en-US',
        smart_format: true
      }
    );

    if (error) {
      console.error('❌ Batch API Error:', error);
    } else {
      console.log('✅ Batch/Prerecorded API: WORKING');
      console.log('   Model: nova-2');
      console.log('   Response:', JSON.stringify(result?.results?.channels[0]?.alternatives[0] || {}, null, 2));
    }
  } catch (error) {
    console.error('❌ Batch API Failed:', error.message);
  }

  console.log();

  // Test 2: Try to create a Live/Streaming connection
  console.log('TEST 2: Live/Streaming API Access');
  console.log('-'.repeat(60));

  try {
    const connection = deepgram.listen.live({
      model: 'nova-2',
      language: 'en-US',
      smart_format: true,
      punctuate: true,
      interim_results: false
    });

    let connectionOpened = false;
    let connectionError = null;

    // Set up event handlers
    connection.on('Open', () => {
      console.log('✅ Live/Streaming API: WORKING');
      console.log('   WebSocket connection opened successfully!');
      console.log('   Your plan includes streaming/real-time transcription.');
      connectionOpened = true;

      // Close the connection
      setTimeout(() => {
        connection.finish();
      }, 1000);
    });

    connection.on('Error', (error) => {
      connectionError = error;
    });

    connection.on('Close', () => {
      if (!connectionOpened && connectionError) {
        console.error('❌ Live/Streaming API: NOT AVAILABLE');
        console.error('   Error:', connectionError.message);
        console.error();
        console.error('DIAGNOSIS:');
        console.error('   Your Deepgram API key does not have Live/Streaming API access.');
        console.error('   This feature requires:');
        console.error('   - Pay As You Go plan with streaming enabled (should be default)');
        console.error('   - OR API key created after streaming was enabled on your account');
        console.error();
        console.error('SOLUTIONS:');
        console.error('   1. Log into https://console.deepgram.com/');
        console.error('   2. Check your API key permissions');
        console.error('   3. Create a new API key if needed');
        console.error('   4. Verify your account has credits/billing set up');
        console.error('   5. Contact Deepgram support if issue persists');
      }

      // Exit after test
      setTimeout(() => {
        process.exit(0);
      }, 100);
    });

    // Wait for connection attempt
    await new Promise((resolve) => {
      setTimeout(resolve, 3000);
    });

  } catch (error) {
    console.error('❌ Live/Streaming API Failed:', error.message);
    console.error('   Stack:', error.stack);
  }
}

// Test 3: Fetch account information (if API supports it)
console.log('TEST 3: Account Information');
console.log('-'.repeat(60));
console.log('To check your account details:');
console.log('1. Visit: https://console.deepgram.com/');
console.log('2. Check "Usage" tab for your plan type');
console.log('3. Check "API Keys" tab for key permissions');
console.log('4. Check "Billing" tab for credits/payment method');
console.log();

// Run tests
testDeepgramConfig().catch(error => {
  console.error('Test failed:', error);
  process.exit(1);
});
