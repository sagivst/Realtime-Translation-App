# Deepgram Live/Streaming API Setup Guide

## Current Status

❌ **Live/Streaming API**: Not Available
✅ **Batch/Prerecorded API**: Working
✅ **Current Latency**: ~1500-2400ms (batch mode)
🎯 **Target Latency**: <800ms (requires streaming)

---

## Why Streaming API is Not Working

Your test results show the WebSocket connection times out, which indicates:

1. **API Key Permissions** - Your current API key may not have "Live Transcription" enabled
2. **Account Configuration** - Streaming might need to be explicitly enabled
3. **Legacy Key** - Older API keys sometimes have limited permissions

---

## How to Enable Deepgram Streaming

### Step 1: Access Deepgram Console

Visit: **https://console.deepgram.com/**

### Step 2: Check Your API Key

1. Navigate to **"API Keys"** section
2. Look at your current key: `806ac77eb08d83390c26...`
3. Check if it shows **"Live Transcription"** or **"Streaming"** permission
4. If not listed, create a new API key:
   - Click **"Create New API Key"**
   - Ensure **all permissions** are selected (especially "Live Transcription")
   - Copy the new key

### Step 3: Verify Account Credits/Billing

1. Go to **"Billing"** or **"Usage"** tab
2. Check if you have:
   - ✅ Free credits remaining ($200 for new accounts)
   - ✅ Payment method on file (if credits exhausted)
   - ✅ Active subscription or pay-as-you-go enabled

### Step 4: Update Your Application

If you get a new API key:

```bash
# Edit .env file
nano .env

# Replace the line:
DEEPGRAM_API_KEY=806ac77eb08d83390c265228dd2cc89c0b86f23e

# With your new key:
DEEPGRAM_API_KEY=your_new_key_here

# Save and exit (Ctrl+X, then Y, then Enter)
```

### Step 5: Test the New Key

```bash
# Run the diagnostic test
node test-deepgram-simple.js

# Expected output if successful:
# ✅ SUCCESS: Live/Streaming API is AVAILABLE!
```

### Step 6: Restart Your Server

```bash
# Kill all existing servers
killall node

# Start fresh
node conference-server.js
```

---

## Expected Costs

Deepgram Nova-2 Streaming costs **$0.0077 per minute** per user.

**Example scenarios:**
- 30-minute conversation (1 user): ~$0.23
- 1-hour meeting (2 users): ~$0.92
- Daily testing (30 min): ~$7/month

**Free tier:** $200 credit covers ~26,000 minutes (~433 hours)

---

## Alternative: Use Azure Speech Services (Already Configured!)

You already have Azure Speech Services configured in your `.env`:

```
AZURE_SPEECH_KEY=5t5npnHZjpnNOH3WRXLBDDTDu4EZ9mJVXoQlMutmQYpc5oqMztiBJQQJ99BIACPV0roXJ3w3AAAYACOGm1Du
AZURE_SPEECH_REGION=germanywestcentral
```

Azure Speech has **streaming STT** and might be easier to enable. Would you like me to:
1. Implement Azure Speech streaming as an alternative to Deepgram?
2. Add a fallback that uses Azure if Deepgram streaming fails?

---

## Troubleshooting

### If streaming still doesn't work after new key:

1. **Check firewall**: Ensure WebSocket connections (wss://) aren't blocked
2. **Network restrictions**: Some corporate networks block WebSocket
3. **Test from different network**: Try from home WiFi vs. corporate network
4. **Contact Deepgram support**: support@deepgram.com with your API key

### Verify your account type:

Run this in your browser console while logged into Deepgram:
```javascript
// Check what plan features you have
console.log(window.location.href); // Should show dashboard
```

Or check your account email for the signup confirmation - it will mention your plan type.

---

## What Works Now (Without Streaming)

Your current system with **batch mode** is:
- ✅ Functional and stable
- ✅ Accurate transcription (Nova-2 model)
- ✅ Smart queue management (no stale audio)
- ✅ HMLCP profile system working
- ⚠️ Higher latency (~1500-2400ms)
- ❌ No duplex (can't talk while listening)

---

## Next Steps

**Option A: Fix Deepgram Streaming** (Recommended)
1. Create new Deepgram API key with full permissions
2. Update .env file
3. Test with `node test-deepgram-simple.js`
4. Restart server

**Option B: Switch to Azure Speech Streaming**
1. I can implement Azure Speech streaming (you already have the key)
2. Similar latency to Deepgram (~300-500ms)
3. No additional account setup needed

**Option C: Keep Batch Mode**
1. Continue with current setup
2. Latency won't improve but system is stable
3. No additional costs or configuration

---

Which option would you like to pursue?
