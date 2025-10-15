# Voice Training - Quick Start Guide

## Directory Structure

```
voice-training/
├── raw_calls/          # Place your dual-channel WAV recordings here
│   └── agent_A123/
│       ├── call_001.wav
│       ├── call_002.wav
│       └── metadata.json
├── processed/          # Intermediate processed files (auto-generated)
├── profiles/           # Final voice profiles (auto-generated)
├── models/             # Downloaded ML models (auto-generated)
└── scripts/            # Processing scripts (from VOICE_TRAINING_IMPLEMENTATION.md)
```

## Prerequisites

```bash
# Activate voice training environment
source ../venv-xtts/bin/activate

# Install dependencies
pip install whisperx speechbrain parselmouth noisereduce soundfile
```

## Quick Start

### 1. Prepare Recording

Place your dual-channel sales call recording in:
```bash
voice-training/raw_calls/agent_A123/call_001.wav
```

Format requirements:
- **Dual-channel stereo WAV**
- **16 kHz, 16-bit PCM**
- **Channel 0** = Agent
- **Channel 1** = Customer
- **Duration**: 15-60 minutes

### 2. Process Recording

Run the full pipeline (once scripts are created):

```bash
cd voice-training/scripts

# Step 1: Isolate channels
python 01_isolate_channels.py ../raw_calls/agent_A123/call_001.wav ../processed/agent_A123/call_001

# Step 2: Preprocess (denoise, quality check)
python 02_preprocess.py ../processed/agent_A123/call_001/agent.wav ../processed/agent_A123/call_001/agent_clean.wav

# Step 3: Transcribe & align
python 03_transcribe.py ../processed/agent_A123/call_001/agent_clean.wav ../processed/agent_A123/call_001/transcript.json

# Step 4: Extract speaker embedding
python 04_extract_speaker_embedding.py ../processed/agent_A123/call_001/agent_clean.wav ../processed/agent_A123/call_001/speaker_emb.npy

# Step 5: Analyze prosody
python 05_analyze_prosody.py ../processed/agent_A123/call_001/agent_clean.wav ../processed/agent_A123/call_001/prosody.json

# Step 6: Create voice profile
python 06_create_profile.py agent_A123 ../processed/agent_A123/call_001/speaker_emb.npy ../processed/agent_A123/call_001/prosody.json ../profiles/agent_A123.json
```

### 3. Use Profile in Real-Time System

The voice profile (`../profiles/agent_A123.json`) can now be loaded at runtime to personalize TTS settings for that agent.

See `VOICE_TRAINING_IMPLEMENTATION.md` Phase 5 for integration details.

---

## Current Status

- ✅ Directory structure created
- ✅ Implementation plan documented (`../VOICE_TRAINING_IMPLEMENTATION.md`)
- ⏳ Scripts need to be created (copy from implementation plan)
- ⏳ Dependencies need to be installed
- ⏳ Test with sample recording

## Next Steps

1. **Install dependencies** (see Prerequisites)
2. **Create processing scripts** (copy from `VOICE_TRAINING_IMPLEMENTATION.md`)
3. **Obtain sample dual-channel recording**
4. **Run pipeline** (see Quick Start step 2)
5. **Test profile** in conference app

---

## Notes

- **Hybrid Approach**: Voice training is offline, real-time TTS uses Azure
- **XTTS v2**: Used only for voice analysis/training, not real-time synthesis
- **Privacy**: Customer audio is processed but not stored in final profiles
- **Quality**: Need 15-60 minutes of clean agent audio for best results
