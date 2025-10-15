/**
 * Test actual streaming audio transcription
 */

const { createClient } = require('@deepgram/sdk');
const fs = require('fs');
require('dotenv').config();

console.log('\n🔍 Testing Deepgram Streaming with Actual Audio...\n');

const deepgramApiKey = process.env.DEEPGRAM_API_KEY;
const deepgram = createClient(deepgramApiKey);

console.log('Creating streaming connection...');

const connection = deepgram.listen.live({
  model: 'nova-2',
  language: 'en-US',
  smart_format: true,
  punctuate: true,
  interim_results: false,
  encoding: 'linear16',
  sample_rate: 16000
});

let hasOpened = false;
let hasResults = false;

// Timeout after 10 seconds
const timeout = setTimeout(() => {
  console.log('\n❌ Test timed out after 10 seconds\n');

  if (hasOpened && !hasResults) {
    console.log('DIAGNOSIS: Connection opened but no results received');
    console.log('  This could mean:');
    console.log('  - Streaming is partially working');
    console.log('  - Audio format or encoding issue');
    console.log('  - SDK version compatibility problem\n');
  } else if (!hasOpened) {
    console.log('DIAGNOSIS: Connection never opened');
    console.log('  Event listeners might not be working correctly\n');
  }

  process.exit(1);
}, 10000);

connection.on('open', () => {
  hasOpened = true;
  console.log('✅ Connection opened!\n');
  console.log('Sending test audio data...');

  // Generate a simple tone (1 second of audio at 440Hz)
  const sampleRate = 16000;
  const duration = 1; // 1 second
  const frequency = 440; // A note
  const numSamples = sampleRate * duration;
  const audioBuffer = Buffer.alloc(numSamples * 2); // 16-bit audio

  for (let i = 0; i < numSamples; i++) {
    const sample = Math.sin(2 * Math.PI * frequency * i / sampleRate);
    const value = Math.floor(sample * 32767);
    audioBuffer.writeInt16LE(value, i * 2);
  }

  // Send audio in chunks (simulating real-time streaming)
  const chunkSize = 3200; // 100ms chunks at 16kHz
  let offset = 0;

  const sendInterval = setInterval(() => {
    if (offset >= audioBuffer.length) {
      clearInterval(sendInterval);
      console.log('All audio sent. Waiting for results...\n');

      // Close connection after sending all audio
      setTimeout(() => {
        connection.finish();
      }, 2000);

      return;
    }

    const chunk = audioBuffer.slice(offset, offset + chunkSize);
    connection.send(chunk);
    offset += chunkSize;
  }, 100);
});

connection.on('Results', (data) => {
  hasResults = true;
  console.log('✅ Received transcription results!');
  console.log('Data:', JSON.stringify(data, null, 2));

  const transcript = data.channel?.alternatives[0]?.transcript;
  if (transcript) {
    console.log(`\nTranscript: "${transcript}"`);
  }

  console.log('\n✅✅✅ STREAMING IS WORKING! ✅✅✅\n');
  console.log('Your Deepgram account HAS streaming access!');
  console.log('The issue was with how we were testing it.\n');

  clearTimeout(timeout);
  setTimeout(() => process.exit(0), 1000);
});

connection.on('Metadata', (data) => {
  console.log('📊 Metadata:', JSON.stringify(data, null, 2));
});

connection.on('Error', (error) => {
  console.error('❌ Error:', error);
  clearTimeout(timeout);
  process.exit(1);
});

connection.on('Warning', (warning) => {
  console.warn('⚠️  Warning:', warning);
});

connection.on('close', () => {
  console.log('\nConnection closed.');
  clearTimeout(timeout);

  if (!hasResults) {
    console.log('\n❌ No results received before connection closed');
    console.log('This might be normal if the audio was just a tone (no speech)\n');
  }

  setTimeout(() => process.exit(hasResults ? 0 : 1), 500);
});

console.log('Waiting for connection to open...\n');
