# Voice Training & Personalization Implementation Plan

## Overview

This document outlines how to implement personalized voice training from sales call recordings using the **hybrid approach**:
- **Azure TTS** for real-time, low-latency synthesis (~300-500ms)
- **XTTS v2** for offline voice profile extraction and analysis
- **Optional**: Export profiles to Azure Custom Neural Voice or ElevenLabs for personalized real-time synthesis

Based on `Training_IMPROVEMENTS.md` but adapted for production use.

---

## Architecture: Hybrid Approach

```
┌─────────────────────────────────────────────────────────────┐
│                    OFFLINE TRAINING                         │
│  Sales Call Recordings → Voice Profile Extraction          │
│  (XTTS v2 + Analysis Tools)                                │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
        ┌──────────────────────────────┐
        │   Voice Profile Storage       │
        │ (speaker embeddings, prosody) │
        └──────────────┬────────────────┘
                       │
           ┌───────────┴───────────┐
           │                       │
           ▼                       ▼
┌──────────────────┐    ┌─────────────────────┐
│   Azure TTS      │    │ Azure Custom Neural │
│  (Real-time)     │    │ Voice (Personalized)│
│  Low Latency     │    │ + Low Latency       │
│  300-500ms       │    │ 300-500ms           │
└──────────────────┘    └─────────────────────┘
```

---

## Phase 1: Data Ingestion & Preprocessing

### 1.1 Sales Call Recording Ingestion

**Input Format:**
- Dual-channel WAV files (Agent = channel 0, Customer = channel 1)
- 16 kHz, 16-bit PCM
- 15-60 minutes per agent

**Storage Structure:**
```
voice-training/
├── raw_calls/
│   ├── agent_A123/
│   │   ├── call_001.wav    # Dual-channel
│   │   ├── call_002.wav
│   │   └── metadata.json
│   └── agent_B456/
│       └── ...
├── processed/
│   ├── agent_A123/
│   │   ├── agent_segments/  # Isolated agent audio
│   │   ├── transcripts/     # WhisperX alignment
│   │   └── analysis/        # Prosody data
│   └── ...
└── profiles/
    ├── agent_A123.json      # Final voice profile
    └── agent_A123/
        ├── speaker_embedding.npy
        ├── style_embedding.npy
        └── xtts_adapter.pt (optional)
```

### 1.2 Channel Isolation Script

Create `/Users/sagivstavinsky/realtime-translation-app/voice-training/scripts/01_isolate_channels.py`:

```python
#!/usr/bin/env python3
"""
Isolate agent and customer channels from dual-channel recordings
"""
import os
import soundfile as sf
import numpy as np
from pathlib import Path

def isolate_channels(input_wav, output_dir):
    """Split dual-channel WAV into agent.wav and customer.wav"""
    # Read stereo WAV
    audio, sr = sf.read(input_wav)

    if len(audio.shape) != 2 or audio.shape[1] != 2:
        raise ValueError("Input must be dual-channel (stereo) audio")

    # Extract channels
    agent_audio = audio[:, 0]      # Left channel
    customer_audio = audio[:, 1]   # Right channel

    # Save isolated channels
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    sf.write(output_dir / "agent.wav", agent_audio, sr)
    sf.write(output_dir / "customer.wav", customer_audio, sr)

    print(f"✓ Isolated channels: {output_dir}")
    return output_dir / "agent.wav", output_dir / "customer.wav"

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 3:
        print("Usage: python 01_isolate_channels.py <input_wav> <output_dir>")
        sys.exit(1)

    isolate_channels(sys.argv[1], sys.argv[2])
```

### 1.3 Preprocessing: Denoise & Quality Filter

Create `voice-training/scripts/02_preprocess.py`:

```python
#!/usr/bin/env python3
"""
Denoise, filter low-quality segments, compute SNR
"""
import noisereduce as nr
import soundfile as sf
import numpy as np
from pathlib import Path

def compute_snr(audio, sr):
    """Compute Signal-to-Noise Ratio"""
    # Simple energy-based SNR estimation
    signal_power = np.mean(audio ** 2)
    noise_power = np.min(np.abs(audio)) ** 2
    snr_db = 10 * np.log10(signal_power / (noise_power + 1e-10))
    return snr_db

def preprocess_audio(input_wav, output_wav, min_snr_db=10):
    """Denoise and validate audio quality"""
    audio, sr = sf.read(input_wav)

    # Denoise (light, preserve voice characteristics)
    denoised = nr.reduce_noise(y=audio, sr=sr, prop_decrease=0.5)

    # Compute SNR
    snr = compute_snr(denoised, sr)

    if snr < min_snr_db:
        print(f"⚠️  Low SNR ({snr:.1f} dB) - might affect quality")
        return False

    # Save
    sf.write(output_wav, denoised, sr)
    print(f"✓ Preprocessed: {output_wav} (SNR: {snr:.1f} dB)")
    return True

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 3:
        print("Usage: python 02_preprocess.py <input_wav> <output_wav>")
        sys.exit(1)

    preprocess_audio(sys.argv[1], sys.argv[2])
```

---

## Phase 2: Transcription & Alignment (WhisperX)

### 2.1 Install WhisperX

```bash
cd /Users/sagivstavinsky/realtime-translation-app
source venv-xtts/bin/activate
pip install whisperx
```

### 2.2 Transcription Script

Create `voice-training/scripts/03_transcribe.py`:

```python
#!/usr/bin/env python3
"""
Transcribe and align with WhisperX for word-level timestamps
"""
import whisperx
import json
from pathlib import Path

def transcribe_and_align(audio_path, output_json):
    """Generate word-aligned transcript"""
    # Load model
    model = whisperx.load_model("large-v2", device="cpu")  # or "mps" for Mac

    # Transcribe
    audio = whisperx.load_audio(audio_path)
    result = model.transcribe(audio, batch_size=16)

    # Align
    model_a, metadata = whisperx.load_align_model(
        language_code=result["language"],
        device="cpu"
    )
    result = whisperx.align(
        result["segments"],
        model_a,
        metadata,
        audio,
        device="cpu"
    )

    # Save
    output_json = Path(output_json)
    output_json.parent.mkdir(parents=True, exist_ok=True)

    with open(output_json, 'w') as f:
        json.dump(result, f, indent=2)

    print(f"✓ Transcript saved: {output_json}")
    return result

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 3:
        print("Usage: python 03_transcribe.py <audio_path> <output_json>")
        sys.exit(1)

    transcribe_and_align(sys.argv[1], sys.argv[2])
```

---

## Phase 3: Voice Profile Extraction

### 3.1 Speaker Embedding (ECAPA-TDNN via SpeechBrain)

Create `voice-training/scripts/04_extract_speaker_embedding.py`:

```python
#!/usr/bin/env python3
"""
Extract speaker identity embedding using ECAPA-TDNN
"""
import torch
import torchaudio
from speechbrain.pretrained import EncoderClassifier
import numpy as np
from pathlib import Path

def extract_speaker_embedding(audio_path, output_npy):
    """Extract 192D speaker embedding"""
    # Load pretrained model
    classifier = EncoderClassifier.from_hparams(
        source="speechbrain/spkrec-ecapa-voxceleb",
        savedir="voice-training/models/ecapa"
    )

    # Load audio
    signal, sr = torchaudio.load(audio_path)

    # Extract embedding
    with torch.no_grad():
        embedding = classifier.encode_batch(signal)
        embedding = embedding.squeeze().cpu().numpy()

    # Save
    output_npy = Path(output_npy)
    output_npy.parent.mkdir(parents=True, exist_ok=True)
    np.save(output_npy, embedding)

    print(f"✓ Speaker embedding saved: {output_npy} (shape: {embedding.shape})")
    return embedding

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 3:
        print("Usage: python 04_extract_speaker_embedding.py <audio_path> <output_npy>")
        sys.exit(1)

    extract_speaker_embedding(sys.argv[1], sys.argv[2])
```

### 3.2 Prosody Analysis

Create `voice-training/scripts/05_analyze_prosody.py`:

```python
#!/usr/bin/env python3
"""
Extract prosody features: pitch, energy, speaking rate
"""
import parselmouth
import numpy as np
import json
from pathlib import Path

def analyze_prosody(audio_path, output_json):
    """Extract prosody statistics"""
    # Load audio with Praat
    snd = parselmouth.Sound(audio_path)

    # Extract pitch (F0)
    pitch = snd.to_pitch()
    pitch_values = pitch.selected_array['frequency']
    pitch_values = pitch_values[pitch_values > 0]  # Remove unvoiced

    # Extract intensity (energy)
    intensity = snd.to_intensity()
    intensity_values = intensity.values[0]

    # Speaking rate (rough estimate from pitch contour)
    speaking_rate_spm = len(pitch_values) / snd.duration * 60

    # Compute stats
    stats = {
        "f0_mean": float(np.mean(pitch_values)),
        "f0_std": float(np.std(pitch_values)),
        "f0_min": float(np.min(pitch_values)),
        "f0_max": float(np.max(pitch_values)),
        "energy_mean": float(np.mean(intensity_values)),
        "energy_std": float(np.std(intensity_values)),
        "speaking_rate_spm": speaking_rate_spm,
        "duration_sec": snd.duration
    }

    # Save
    output_json = Path(output_json)
    output_json.parent.mkdir(parents=True, exist_ok=True)

    with open(output_json, 'w') as f:
        json.dump(stats, f, indent=2)

    print(f"✓ Prosody stats saved: {output_json}")
    return stats

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 3:
        print("Usage: python 05_analyze_prosody.py <audio_path> <output_json>")
        sys.exit(1)

    analyze_prosody(sys.argv[1], sys.argv[2])
```

---

## Phase 4: Voice Profile Management

### 4.1 Create Master Profile

Create `voice-training/scripts/06_create_profile.py`:

```python
#!/usr/bin/env python3
"""
Aggregate all voice characteristics into a single profile
"""
import json
import numpy as np
from pathlib import Path

def create_voice_profile(agent_id, speaker_emb_path, prosody_json, output_profile):
    """Create master voice profile"""
    # Load embeddings
    speaker_emb = np.load(speaker_emb_path)

    # Load prosody
    with open(prosody_json) as f:
        prosody = json.load(f)

    # Create profile
    profile = {
        "agent_id": agent_id,
        "version": "1.0",
        "created": str(Path(speaker_emb_path).stat().st_mtime),
        "speaker_embedding": {
            "shape": list(speaker_emb.shape),
            "file": str(speaker_emb_path)
        },
        "prosody": prosody,
        "tts_settings": {
            "azure": {
                # Recommend closest Azure voice based on prosody
                "voice_name": "en-US-JennyNeural",  # Placeholder
                "style": "friendly",
                "pitch": f"{prosody['f0_mean'] - 120}%",  # Relative to baseline
                "rate": f"{prosody['speaking_rate_spm'] / 160}x"  # Relative to 160 spm
            }
        }
    }

    # Save
    output_profile = Path(output_profile)
    output_profile.parent.mkdir(parents=True, exist_ok=True)

    with open(output_profile, 'w') as f:
        json.dump(profile, f, indent=2)

    print(f"✓ Voice profile created: {output_profile}")
    return profile

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 5:
        print("Usage: python 06_create_profile.py <agent_id> <speaker_emb.npy> <prosody.json> <output_profile.json>")
        sys.exit(1)

    create_voice_profile(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4])
```

---

## Phase 5: Runtime Integration

### 5.1 Load Voice Profile at Runtime

Add to `conference-server.js`:

```javascript
// Load voice profiles
const voiceProfiles = new Map();

function loadVoiceProfile(agentId) {
    const profilePath = `./voice-training/profiles/${agentId}.json`;
    if (fs.existsSync(profilePath)) {
        const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
        voiceProfiles.set(agentId, profile);
        console.log(`✓ Loaded voice profile: ${agentId}`);
        return profile;
    }
    return null;
}

// Modify synthesizeSpeech to use profile
async function synthesizeSpeech(text, language, agentId = null) {
    const profile = agentId ? voiceProfiles.get(agentId) : null;

    if (profile && profile.tts_settings.azure) {
        // Use personalized settings
        const settings = profile.tts_settings.azure;
        const ssml = `
            <speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${language}">
                <voice name="${settings.voice_name}">
                    <prosody rate="${settings.rate}" pitch="${settings.pitch}">
                        ${text}
                    </prosody>
                </voice>
            </speak>
        `;
        // ... use ssml with Azure SDK
    } else {
        // Default TTS
        // ... existing code
    }
}
```

---

## Next Steps

1. **Install Dependencies** (see Phase 2.1, 3.1)
2. **Process Sample Recording** with scripts 01-06
3. **Test Profile** in runtime
4. **Iterate**: Collect more recordings, refine profiles
5. **Optional**: Export to Azure Custom Neural Voice for true personalization

---

## Future Enhancements

- **Azure Custom Neural Voice**: Train custom voices from extracted profiles (~1 hour audio needed)
- **ElevenLabs Professional**: Upload voice samples for personalized, low-latency TTS
- **Multi-speaker Support**: Handle multiple agents per call
- **Real-time Adaptation**: Update profiles from live call recordings

---

## Resources

- **WhisperX**: https://github.com/m-bain/whisperX
- **SpeechBrain**: https://speechbrain.github.io/
- **Praat/Parselmouth**: https://parselmouth.readthedocs.io/
- **Azure Custom Neural Voice**: https://speech.microsoft.com/customvoice
