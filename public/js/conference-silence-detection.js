/**
 * Conference App with Silence Detection (No External Dependencies)
 *
 * This version uses Web Audio API to detect silence and natural speech boundaries.
 * NO MORE ARBITRARY 1.45s CHUNKING!
 *
 * How it works:
 * 1. Continuously monitors audio volume using Web Audio API analyser
 * 2. Detects when user starts speaking (volume above threshold)
 * 3. Buffers audio while speaking
 * 4. Detects when user stops (800ms of silence)
 * 5. Sends complete utterance to server
 *
 * Benefits:
 * - Natural speech boundaries (no mid-word cuts)
 * - Better STT accuracy
 * - Better translations
 * - HMLCP receives complete sentences
 * - No external CDN dependencies
 *
 * Tunable parameters (lines 21-23):
 * - SILENCE_THRESHOLD: 0.01 (RMS volume threshold)
 * - SILENCE_DURATION_MS: 800 (ms of silence to wait)
 * - MIN_SPEECH_DURATION_MS: 300 (minimum speech length)
 */

// Initialize Socket.io
const socket = io();

// Global state
let currentRoom = null;
let currentUsername = null;
let currentLanguage = null;
let mediaRecorder = null;
let audioContext = null;
let analyser = null;
let isRecording = false;
let audioChunks = [];
let recordingInterval = null;
let audioQueue = [];
let isPlayingAudio = false;

// Silence detection state
let silenceDetectionInterval = null;
let silenceDuration = 0;
let isSpeaking = false;
let speechStartTime = 0;  // Track when speech started
const SILENCE_THRESHOLD = 0.03;  // RMS threshold for silence
const SILENCE_DURATION_MS = 800;  // ms of silence before sending
const MIN_SPEECH_DURATION_MS = 300; // Minimum speech duration to send

// Auto-mute: Pause incoming audio while speaking to prevent acoustic feedback
let mutedDuringOwnSpeech = false;

// Smart audio queue management
const MAX_QUEUE_SIZE = 5;  // Limit queue to 5 items max
const MAX_AUDIO_AGE_MS = 3000;  // Discard audio older than 3 seconds
let audioQueueTimestamps = [];  // Track when each audio was received

// Latency tracking for rolling average
let latencyHistory = [];
const LATENCY_WINDOW_MS = 60000; // 1 minute window
let ownSpeechStartTime = null; // Track when we started speaking (for outgoing latency)
let stalenessCheckInterval = null; // Check if latency data is stale
let lastLatencyTimestamp = null; // Track when last latency was received
const LATENCY_STALE_MS = 10000; // Mark as stale after 10 seconds

// DOM Elements
const joinScreen = document.getElementById('joinScreen');
const conferenceScreen = document.getElementById('conferenceScreen');
const usernameInput = document.getElementById('username');
const languageSelect = document.getElementById('language');
const roomIdInput = document.getElementById('roomId');
const joinBtn = document.getElementById('joinBtn');
const leaveBtn = document.getElementById('leaveBtn');
const toggleMicBtn = document.getElementById('toggleMicBtn');
const statusIndicator = document.getElementById('statusIndicator');
const statusText = document.getElementById('statusText');
const participantsList = document.getElementById('participantsList');
const participantCount = document.getElementById('participantCount');
const transcriptionDisplay = document.getElementById('transcriptionDisplay');
const translationFeed = document.getElementById('translationFeed');
const currentRoomId = document.getElementById('currentRoomId');
const currentLanguageDisplay = document.getElementById('currentLanguage');
const latencyStat = document.getElementById('latencyStat');
const avgLatencyStat = document.getElementById('avgLatencyStat');
const timingBreakdown = document.getElementById('timingBreakdown');
const sttTime = document.getElementById('sttTime');
const translationTime = document.getElementById('translationTime');
const ttsTime = document.getElementById('ttsTime');
const connectionStatus = document.getElementById('connectionStatus');
const audioPlayer = document.getElementById('audioPlayer');
const audioVisualizer = document.getElementById('audioVisualizer');
const pipelineLog = document.getElementById('pipelineLog');
const clearLogBtn = document.getElementById('clearLogBtn');

// Audio visualization
const canvasCtx = audioVisualizer.getContext('2d');

// Socket event listeners
socket.on('connect', () => {
    console.log('Connected to server');
    updateConnectionStatus('Connected', true);
});

socket.on('disconnect', () => {
    console.log('Disconnected from server');
    updateConnectionStatus('Disconnected', false);

    // Reset latency tracking
    latencyHistory = [];
    ownSpeechStartTime = null;
    lastLatencyTimestamp = null;

    // Clear staleness check interval
    if (stalenessCheckInterval) {
        clearInterval(stalenessCheckInterval);
        stalenessCheckInterval = null;
    }

    if (latencyStat) {
        latencyStat.textContent = '-';
        latencyStat.style.color = '';
        latencyStat.style.opacity = '';
    }
    if (avgLatencyStat) {
        avgLatencyStat.textContent = '-';
        avgLatencyStat.style.color = '';
        avgLatencyStat.style.opacity = '';
    }

    // Hide and reset timing breakdown
    if (timingBreakdown) {
        timingBreakdown.style.display = 'none';
    }
    if (sttTime) sttTime.textContent = '-';
    if (translationTime) translationTime.textContent = '-';
    if (ttsTime) ttsTime.textContent = '-';

    console.log('[Latency] Reset on disconnect');
});

socket.on('room-joined', (data) => {
    console.log('Joined room:', data);

    // Update UI with existing participants
    data.participants.forEach(participant => {
        addParticipant(participant);
    });

    updateStatus('Connected to room', 'success');
});

socket.on('participant-joined', (data) => {
    console.log('Participant joined:', data);
    addParticipant(data);
    showNotification(`${data.username} joined (${data.language.toUpperCase()})`);
});

socket.on('participant-left', (data) => {
    console.log('Participant left:', data);
    removeParticipant(data.participantId);
    showNotification(`${data.username} left`);
});

socket.on('transcription-result', (data) => {
    console.log('Transcription:', data);
    displayTranscription(data.text);

    // Track own transcription latency (outgoing)
    if (ownSpeechStartTime) {
        const ownLatency = Date.now() - ownSpeechStartTime;
        console.log('[Latency] Own transcription latency:', ownLatency, 'ms');

        // Update last latency timestamp and start staleness check
        lastLatencyTimestamp = Date.now();
        startStalenessCheck();

        // Update last latency display
        if (latencyStat) {
            latencyStat.textContent = `${ownLatency}ms`;
            latencyStat.style.opacity = '1';
            if (ownLatency > 2000) {
                latencyStat.style.color = '#e74c3c';
            } else {
                latencyStat.style.color = '#2ecc71';
            }
        }

        // Update rolling average
        updateLatencyAverage(ownLatency);

        ownSpeechStartTime = null; // Reset for next utterance
    }
});

socket.on('translated-audio', async (data) => {
    console.log('Received translation:', data);

    // Display translation text
    addTranslationToFeed(data);

    // Update latency stat
    if (data.latency) {
        console.log('[Latency] Updating latency stats:', data.latency, 'ms');

        // Update last latency timestamp and start staleness check
        lastLatencyTimestamp = Date.now();
        startStalenessCheck();

        // Check if elements exist (defensive programming for mobile)
        if (latencyStat) {
            latencyStat.textContent = `${data.latency}ms`;
            latencyStat.style.opacity = '1';

            // Warn if latency exceeds 2000ms
            if (data.latency > 2000) {
                latencyStat.style.color = '#e74c3c';
            } else {
                latencyStat.style.color = '#2ecc71';
            }
        } else {
            console.error('[Latency] latencyStat element not found!');
        }

        // Update timing breakdown if available
        if (data.timing && timingBreakdown) {
            console.log('[Latency] Timing breakdown:', data.timing);

            // Show breakdown display
            timingBreakdown.style.display = 'block';

            // Update individual timings
            if (sttTime && data.timing.stt !== undefined) {
                sttTime.textContent = `${Math.round(data.timing.stt)}ms`;
            }
            if (translationTime && data.timing.translation !== undefined) {
                translationTime.textContent = `${Math.round(data.timing.translation)}ms`;
            }
            if (ttsTime && data.timing.tts !== undefined) {
                ttsTime.textContent = `${Math.round(data.timing.tts)}ms`;
            }
        }

        // Update rolling average
        updateLatencyAverage(data.latency);
    }

    // Queue audio for playback with smart queue management
    if (data.audioData) {
        try {
            const audioBlob = base64ToBlob(data.audioData, 'audio/mp3');
            const now = Date.now();

            // Clear stale audio from queue (older than MAX_AUDIO_AGE_MS)
            while (audioQueueTimestamps.length > 0 && (now - audioQueueTimestamps[0]) > MAX_AUDIO_AGE_MS) {
                const removed = audioQueue.shift();
                const removedTimestamp = audioQueueTimestamps.shift();
                console.log(`[Smart Queue] Removed stale audio (${now - removedTimestamp}ms old)`);
            }

            // Limit queue size to prevent backlog
            if (audioQueue.length >= MAX_QUEUE_SIZE) {
                const removed = audioQueue.shift();
                const removedTimestamp = audioQueueTimestamps.shift();
                console.log(`[Smart Queue] Queue full (${MAX_QUEUE_SIZE}), removed oldest item (${now - removedTimestamp}ms old)`);
            }

            // Add new audio to queue
            audioQueue.push(audioBlob);
            audioQueueTimestamps.push(now);
            console.log(`[Smart Queue] Audio added. Queue length: ${audioQueue.length}`);

            // Start playing if not already playing AND not currently speaking
            if (!isPlayingAudio && !isSpeaking) {
                playNextAudio();
            } else if (isSpeaking) {
                console.log('[Auto-Mute] Audio queued but not playing - user is speaking');
            }
        } catch (error) {
            console.error('Error setting up audio:', error);
        }
    }
});

socket.on('error', (error) => {
    console.error('Server error:', error);
    updateStatus('Error: ' + error.message, 'error');
});

socket.on('pipeline-log', (data) => {
    console.log('Pipeline log:', data);
    addPipelineLog(data);
});

// Mobile audio unlock state
let audioUnlocked = false;
let unlockAttempts = 0;

// Detect mobile device
const isMobileDevice = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
console.log('🔍 Device detection: isMobile =', isMobileDevice, ', userAgent =', navigator.userAgent);

// Audio playback queue system (Web Audio API - iOS Safari compatible)
async function playNextAudio() {
    if (audioQueue.length === 0) {
        isPlayingAudio = false;
        console.log('[Audio] Queue empty');
        return;
    }

    // AUTO-MUTE: Don't play incoming audio while user is speaking (prevents acoustic feedback)
    if (isSpeaking && mutedDuringOwnSpeech) {
        console.log('[Auto-Mute] Skipping playback - user is speaking (prevents echo)');
        isPlayingAudio = false;
        return;
    }

    isPlayingAudio = true;
    const audioBlob = audioQueue.shift();
    const timestamp = audioQueueTimestamps.shift();  // Remove corresponding timestamp
    const age = timestamp ? Date.now() - timestamp : 0;
    console.log(`[Audio] Playing audio (${audioBlob.size} bytes, age: ${age}ms, ${audioQueue.length} remaining in queue)`);
    console.log(`[Audio] Mobile device: ${isMobileDevice}, Audio unlocked: ${audioUnlocked}`);

    try {
        // Ensure AudioContext exists and is running
        if (!audioContext) {
            console.error('[Audio] No AudioContext available!');
            throw new Error('AudioContext not initialized');
        }

        // Resume AudioContext if suspended (important for iOS)
        if (audioContext.state === 'suspended') {
            console.log('[Audio] Resuming suspended AudioContext...');
            await audioContext.resume();
        }

        console.log(`[Audio] AudioContext state: ${audioContext.state}`);

        // Convert Blob to ArrayBuffer
        const arrayBuffer = await audioBlob.arrayBuffer();
        console.log('[Audio] Blob converted to ArrayBuffer');

        // Decode audio data
        const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
        console.log(`[Audio] Audio decoded: ${audioBuffer.duration.toFixed(2)}s`);

        // Create buffer source with reduced volume to prevent mic pickup
        const source = audioContext.createBufferSource();
        source.buffer = audioBuffer;

        // Add gain node to reduce volume (prevents acoustic feedback)
        const gainNode = audioContext.createGain();
        gainNode.gain.value = 0.4;  // 40% volume (adjust between 0.3-0.5 for best results)

        source.connect(gainNode);
        gainNode.connect(audioContext.destination);

        // Wait for playback to finish
        await new Promise((resolve, reject) => {
            source.onended = () => {
                console.log('[Audio] Playback ended normally');
                resolve();
            };

            // Start playback
            source.start(0);
            console.log('✓ [Audio] Playing successfully via Web Audio API');
        });

    } catch (error) {
        console.error('[Audio] Playback failed:', error.name, error.message);

        if (error.name === 'NotAllowedError' || error.name === 'InvalidStateError') {
            console.warn('⚠️ [Audio] Blocked by browser autoplay policy or AudioContext not ready');

            // Try to unlock audio
            if (!audioUnlocked) {
                console.log('[Audio] Attempting to unlock...');
                unlockAudio();
                showNotification('📱 TAP SCREEN to enable sound');

                // Put audio back in queue to retry after unlock
                audioQueue.unshift(audioBlob);
                console.log('[Audio] Audio returned to queue, waiting for unlock');
            } else {
                console.error('[Audio] Already unlocked but still getting error!');
                console.error('[Audio] AudioContext state:', audioContext ? audioContext.state : 'null');
            }

            isPlayingAudio = false;
            return;
        } else {
            console.error('[Audio] Playback error:', error);
        }
    }

    // Play next audio in queue
    if (audioQueue.length > 0) {
        console.log(`[Audio] Playing next in queue (${audioQueue.length} remaining)`);
        playNextAudio();
    } else {
        isPlayingAudio = false;
        console.log('[Audio] Queue finished');
    }
}

// Unlock audio on user interaction (critical for mobile)
function unlockAudio() {
    if (audioUnlocked) {
        console.log('[Unlock] Already unlocked, skipping');
        return;
    }

    unlockAttempts++;
    console.log(`[Unlock] Attempt #${unlockAttempts} - Starting unlock process...`);
    console.log(`[Unlock] AudioContext state: ${audioContext ? audioContext.state : 'null'}`);

    // Method 1: Resume AudioContext if it exists
    if (audioContext) {
        if (audioContext.state === 'suspended') {
            console.log('[Unlock] Resuming suspended AudioContext...');
            audioContext.resume().then(() => {
                console.log('✓ [Unlock] AudioContext resumed:', audioContext.state);
                audioUnlocked = true;
                console.log(`✅ [Unlock] SUCCESS on attempt #${unlockAttempts} (AudioContext resume)!`);

                // Start playing queued audio
                if (audioQueue.length > 0 && !isPlayingAudio) {
                    console.log(`[Unlock] Starting queued audio (${audioQueue.length} items)...`);
                    playNextAudio();
                }
            }).catch(e => {
                console.error('[Unlock] Failed to resume AudioContext:', e);
            });
        } else {
            // AudioContext already running, just mark as unlocked
            audioUnlocked = true;
            console.log(`✅ [Unlock] SUCCESS on attempt #${unlockAttempts} (AudioContext already running)!`);

            // Start playing queued audio
            if (audioQueue.length > 0 && !isPlayingAudio) {
                console.log(`[Unlock] Starting queued audio (${audioQueue.length} items)...`);
                playNextAudio();
            }
        }
    } else {
        // Method 2: Use AudioContext to create and play silent buffer
        console.log('[Unlock] Creating temporary AudioContext for unlock...');
        try {
            const tempContext = new (window.AudioContext || window.webkitAudioContext)();

            // Create a silent buffer (0.1 seconds)
            const buffer = tempContext.createBuffer(1, tempContext.sampleRate * 0.1, tempContext.sampleRate);
            const source = tempContext.createBufferSource();
            source.buffer = buffer;
            source.connect(tempContext.destination);
            source.start(0);

            console.log('[Unlock] Silent buffer played');

            // Resume context if suspended
            if (tempContext.state === 'suspended') {
                tempContext.resume().then(() => {
                    audioUnlocked = true;
                    console.log(`✅ [Unlock] SUCCESS on attempt #${unlockAttempts} (temp AudioContext)!`);
                });
            } else {
                audioUnlocked = true;
                console.log(`✅ [Unlock] SUCCESS on attempt #${unlockAttempts} (temp AudioContext)!`);
            }

            // Start playing queued audio
            if (audioQueue.length > 0 && !isPlayingAudio) {
                console.log(`[Unlock] Starting queued audio (${audioQueue.length} items)...`);
                playNextAudio();
            }
        } catch (e) {
            console.error(`❌ [Unlock] FAILED on attempt #${unlockAttempts}:`, e.name, e.message);
            console.log('[Unlock] Will retry on next user interaction');
        }
    }
}

// Store pending join info
let pendingJoin = null;

// DOM elements for calibration options screen
const calibrationOptionsScreen = document.getElementById('calibrationOptionsScreen');
const useExistingProfileBtn = document.getElementById('useExistingProfileBtn');
const startCalibrationFromJoinBtn = document.getElementById('startCalibrationFromJoinBtn');
const skipCalibrationFromJoinBtn = document.getElementById('skipCalibrationFromJoinBtn');

// Join room functionality - now shows calibration options first
joinBtn.addEventListener('click', async () => {
    const username = usernameInput.value.trim();
    const language = languageSelect.value;
    let roomId = roomIdInput.value.trim();

    if (!username) {
        alert('Please enter your name');
        return;
    }

    // Generate room ID if not provided
    if (!roomId) {
        roomId = generateRoomId();
    }

    // Store join information
    pendingJoin = { username, language, roomId };

    // Show calibration options screen
    showCalibrationOptions(language);
});

// Show calibration options based on language AND username
function showCalibrationOptions(language) {
    const voiceProfileId = localStorage.getItem('voiceProfileId');
    const voiceLanguage = localStorage.getItem('voiceLanguage');
    const voiceUsername = localStorage.getItem('voiceUsername'); // Username associated with the profile

    // Get current username from pending join
    const currentUsername = pendingJoin ? pendingJoin.username : null;

    // SECURITY: Only show existing profile if ALL of these match:
    // 1. Profile ID exists
    // 2. Language matches
    // 3. Username matches (prevents users from using each other's profiles)
    const hasMatchingProfile = voiceProfileId &&
                               voiceLanguage === language &&
                               voiceUsername === currentUsername;

    // Update language-specific text
    const langName = getLanguageName(language);
    document.getElementById('calibrationLanguageName').textContent = langName;
    document.getElementById('profileLangDisplay').textContent = langName;
    document.getElementById('defaultLangDisplay').textContent = langName;

    // Show/hide Option #1 based on complete profile match
    const existingProfileOption = document.getElementById('existingProfileOption');
    if (hasMatchingProfile) {
        existingProfileOption.style.display = 'block';
        document.getElementById('usernameDisplay').textContent = voiceUsername;
        document.getElementById('profileIdDisplay').textContent = voiceProfileId;
        console.log(`✓ Profile match found - Username: ${voiceUsername}, Language: ${langName}, Profile: ${voiceProfileId}`);
    } else {
        existingProfileOption.style.display = 'none';
        if (voiceProfileId && voiceLanguage === language && voiceUsername !== currentUsername) {
            console.log(`⚠️ Profile exists for ${langName} but username mismatch (stored: "${voiceUsername}", current: "${currentUsername}")`);
        } else {
            console.log(`No matching profile for username "${currentUsername}" + ${langName}`);
        }
    }

    // Switch to calibration options screen
    joinScreen.classList.remove('active');
    calibrationOptionsScreen.classList.add('active');
}

// Option 1: Use existing profile
useExistingProfileBtn.addEventListener('click', async () => {
    console.log('User chose: Continue with existing profile');
    proceedToConference();
});

// Option 2: Start calibration
startCalibrationFromJoinBtn.addEventListener('click', () => {
    console.log('User chose: Start calibration');
    // Redirect to onboarding with language pre-selected
    const lang = pendingJoin.language;
    localStorage.setItem('pendingJoin', JSON.stringify(pendingJoin));
    window.location.href = '/onboarding.html?lang=' + lang;
});

// Option 3: Skip calibration (use default profile)
skipCalibrationFromJoinBtn.addEventListener('click', async () => {
    console.log('User chose: Skip calibration (use default profile)');

    // Create default profile for this language + username
    const profileId = generateProfileId();
    localStorage.setItem('voiceProfileId', profileId);
    localStorage.setItem('voiceLanguage', pendingJoin.language);
    localStorage.setItem('voiceUsername', pendingJoin.username); // Link profile to username
    localStorage.setItem('calibrationSkipped', 'true');

    console.log('Creating default profile for', pendingJoin.username, '+', pendingJoin.language);

    // Notify server to create a basic profile with defaults
    socket.emit('create-voice-profile', {
        profileId: profileId,
        language: pendingJoin.language,
        username: pendingJoin.username, // Include username in server profile
        phrasesCount: 0,
        skipped: true
    });

    // Proceed to conference
    proceedToConference();
});

// Proceed to conference with pending join info
async function proceedToConference() {
    if (!pendingJoin) return;

    const { username, language, roomId } = pendingJoin;

    currentUsername = username;
    currentLanguage = language;
    currentRoom = roomId;

    // Save username to localStorage for future sessions
    localStorage.setItem('savedUsername', username);
    console.log('Username saved to localStorage:', username);

    // Join the room
    socket.emit('join-room', {
        roomId,
        username,
        language
    });

    // Update UI
    currentRoomId.textContent = roomId;
    currentLanguageDisplay.textContent = getLanguageName(language);

    // Switch to conference screen - hide ALL screens first
    joinScreen.classList.remove('active');
    calibrationOptionsScreen.classList.remove('active');
    conferenceScreen.classList.add('active');

    // Initialize audio
    await initializeAudio();

    // Unlock audio immediately with user interaction
    unlockAudio();

    // Clear pending join
    pendingJoin = null;
}

// Generate profile ID
function generateProfileId() {
    return 'profile-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9);
}

// Leave room functionality
leaveBtn.addEventListener('click', () => {
    if (isRecording) {
        stopRecording();
    }

    socket.disconnect();
    socket.connect();

    // Reset state
    currentRoom = null;
    currentUsername = null;
    currentLanguage = null;
    participantsList.innerHTML = '';
    translationFeed.innerHTML = '<p class="placeholder">Translations will appear here...</p>';
    transcriptionDisplay.innerHTML = '<p class="placeholder">Your speech will appear here...</p>';

    // Switch back to join screen
    conferenceScreen.classList.remove('active');
    joinScreen.classList.add('active');
});

// Toggle microphone
toggleMicBtn.addEventListener('click', () => {
    if (isRecording) {
        stopRecording();
    } else {
        startRecording();
    }
});

// Clear log button
clearLogBtn.addEventListener('click', () => {
    pipelineLog.innerHTML = '<p class="placeholder">Pipeline events will appear here...</p>';
});

// Initialize audio context and media recorder
async function initializeAudio() {
    try {
        // Initialize audio player first
        audioPlayer.volume = 1.0;
        audioPlayer.muted = false;

        // Resume audio context if suspended (important for autoplay policies)
        if (audioContext && audioContext.state === 'suspended') {
            await audioContext.resume();
        }

        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            }
        });

        // Set up audio context for visualization
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        analyser = audioContext.createAnalyser();
        const source = audioContext.createMediaStreamSource(stream);
        source.connect(analyser);
        analyser.fftSize = 256;

        // Resume audio context immediately after creation
        if (audioContext.state === 'suspended') {
            await audioContext.resume();
        }

        // Set up media recorder
        mediaRecorder = new MediaRecorder(stream, {
            mimeType: 'audio/webm',
            audioBitsPerSecond: 128000
        });

        mediaRecorder.ondataavailable = (event) => {
            if (event.data.size > 0) {
                audioChunks.push(event.data);
            }
        };

        mediaRecorder.onstop = async () => {
            if (audioChunks.length > 0) {
                // Create complete WebM blob from accumulated chunks
                const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
                const audioSize = audioBlob.size;
                console.log('Sending audio blob:', audioSize, 'bytes');

                // Capture timestamp for latency tracking (outgoing)
                ownSpeechStartTime = Date.now();

                // Convert to array buffer and send
                const arrayBuffer = await audioBlob.arrayBuffer();
                socket.emit('audio-stream', {
                    audioBuffer: arrayBuffer,
                    roomId: currentRoom
                });

                // Clear chunks for next recording cycle
                audioChunks = [];
            }
        };

        console.log('Audio initialized');
        updateStatus('Ready to speak', 'idle');

    } catch (error) {
        console.error('Error initializing audio:', error);
        alert('Could not access microphone. Please check permissions.');
    }
}

// Start recording with silence detection
function startRecording() {
    if (!mediaRecorder) {
        alert('Please wait for audio initialization');
        return;
    }

    isRecording = true;
    audioChunks = [];
    silenceDuration = 0;
    isSpeaking = false;
    speechStartTime = 0;

    // Start continuous recording with 100ms chunks
    mediaRecorder.start(100);
    console.log('[Silence Detection] Recording started - monitoring for speech');

    // Start silence detection (check every 50ms)
    silenceDetectionInterval = setInterval(() => {
        detectSilence();
    }, 50);

    // Start visualization
    visualizeAudio();

    // Update UI
    toggleMicBtn.classList.add('recording');
    toggleMicBtn.querySelector('.btn-text').textContent = 'Stop Speaking';
    updateStatus('Ready to speak...', 'idle');
}

// Detect silence and send audio when speech ends
function detectSilence() {
    if (!analyser || !isRecording) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    analyser.getByteTimeDomainData(dataArray);

    // Calculate RMS (Root Mean Square) volume
    let sum = 0;
    for (let i = 0; i < bufferLength; i++) {
        const normalized = (dataArray[i] - 128) / 128;
        sum += normalized * normalized;
    }
    const rms = Math.sqrt(sum / bufferLength);

    // Check if volume is below silence threshold
    if (rms < SILENCE_THRESHOLD) {
        silenceDuration += 50;

        // If we've been silent for long enough AND we were speaking before
        if (silenceDuration >= SILENCE_DURATION_MS && isSpeaking) {
            // Calculate speech duration
            const speechDuration = Date.now() - speechStartTime;

            // Only send if speech was long enough (prevents sending noise/clicks)
            if (speechDuration >= MIN_SPEECH_DURATION_MS) {
                console.log(`[Silence Detection] Silence detected - sending audio (${speechDuration}ms speech)`);
                sendBufferedAudio();
            } else {
                console.log(`[Silence Detection] Speech too short (${speechDuration}ms), ignoring`);
                audioChunks = [];
            }

            isSpeaking = false;
            mutedDuringOwnSpeech = false;
            updateStatus('Processing...', 'processing');

            // Resume playback of queued audio after speech ends
            if (audioQueue.length > 0 && !isPlayingAudio) {
                console.log('[Auto-Mute] Speech ended - resuming queued audio');
                playNextAudio();
            }
        }
    } else {
        // Sound detected - reset silence counter
        silenceDuration = 0;

        if (!isSpeaking) {
            console.log('[Silence Detection] Speech started');
            isSpeaking = true;
            mutedDuringOwnSpeech = true;
            speechStartTime = Date.now();
            updateStatus('Listening...', 'recording');

            // AUTO-MUTE: Clear any currently playing audio to prevent acoustic feedback
            console.log(`[Auto-Mute] Speech started - clearing ${audioQueue.length} queued audio items to prevent echo`);
            audioQueue = [];
            audioQueueTimestamps = [];
            isPlayingAudio = false;
        }
    }
}

// Send buffered audio
async function sendBufferedAudio() {
    console.log('[Silence Detection] Triggering send - stopping recorder');

    // Stop and restart MediaRecorder to get complete WebM file
    if (mediaRecorder.state === 'recording') {
        mediaRecorder.stop();

        // Restart recording after 50ms
        setTimeout(() => {
            if (isRecording) {
                audioChunks = [];
                mediaRecorder.start(100);
                console.log('[Silence Detection] Recording restarted - ready for next utterance');
                updateStatus('Ready to speak...', 'idle');
            }
        }, 50);
    }
}

// Stop recording
function stopRecording() {
    if (!mediaRecorder || !isRecording) return;

    isRecording = false;
    isSpeaking = false;

    // Stop recording
    if (mediaRecorder.state === 'recording') {
        mediaRecorder.stop();
    }

    // Clear silence detection interval
    if (silenceDetectionInterval) {
        clearInterval(silenceDetectionInterval);
        silenceDetectionInterval = null;
    }

    if (recordingInterval) {
        clearInterval(recordingInterval);
        recordingInterval = null;
    }

    // Clear audio queue and timestamps
    console.log(`[Audio] Clearing audio queue (${audioQueue.length} items)`);
    audioQueue = [];
    audioQueueTimestamps = [];
    isPlayingAudio = false;

    // Update UI
    toggleMicBtn.classList.remove('recording');
    toggleMicBtn.querySelector('.btn-text').textContent = 'Start Speaking';
    updateStatus('Ready to speak', 'idle');

    // Clear visualization
    canvasCtx.clearRect(0, 0, audioVisualizer.width, audioVisualizer.height);

    console.log('[Silence Detection] Recording stopped');
}

// Visualize audio
function visualizeAudio() {
    if (!isRecording || !analyser) return;

    requestAnimationFrame(visualizeAudio);

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    analyser.getByteFrequencyData(dataArray);

    canvasCtx.fillStyle = '#f8f9fa';
    canvasCtx.fillRect(0, 0, audioVisualizer.width, audioVisualizer.height);

    const barWidth = (audioVisualizer.width / bufferLength) * 2.5;
    let barHeight;
    let x = 0;

    for (let i = 0; i < bufferLength; i++) {
        barHeight = (dataArray[i] / 255) * audioVisualizer.height;

        const gradient = canvasCtx.createLinearGradient(0, 0, 0, audioVisualizer.height);
        gradient.addColorStop(0, '#667eea');
        gradient.addColorStop(1, '#764ba2');

        canvasCtx.fillStyle = gradient;
        canvasCtx.fillRect(x, audioVisualizer.height - barHeight, barWidth, barHeight);

        x += barWidth + 1;
    }
}

// UI Helper functions
function addParticipant(participant) {
    const existing = document.getElementById(`participant-${participant.id}`);
    if (existing) return;

    const div = document.createElement('div');
    div.id = `participant-${participant.id}`;
    div.className = 'participant-item';
    div.innerHTML = `
        <div class="participant-info">
            <span class="participant-name">${participant.username}</span>
            <span class="participant-lang">${getLanguageName(participant.language)}</span>
        </div>
        <span class="participant-status">🟢</span>
    `;

    participantsList.appendChild(div);
    updateParticipantCount();
}

function removeParticipant(participantId) {
    const element = document.getElementById(`participant-${participantId}`);
    if (element) {
        element.remove();
        updateParticipantCount();
    }
}

function updateParticipantCount() {
    const count = participantsList.children.length;
    participantCount.textContent = count;
}

function displayTranscription(text) {
    const placeholder = transcriptionDisplay.querySelector('.placeholder');
    if (placeholder) {
        transcriptionDisplay.innerHTML = '';
    }

    const p = document.createElement('p');
    p.textContent = text;
    p.className = 'transcription-item';
    transcriptionDisplay.appendChild(p);

    // Keep only last 5 items
    while (transcriptionDisplay.children.length > 5) {
        transcriptionDisplay.removeChild(transcriptionDisplay.firstChild);
    }

    transcriptionDisplay.scrollTop = transcriptionDisplay.scrollHeight;
}

function addTranslationToFeed(data) {
    const placeholder = translationFeed.querySelector('.placeholder');
    if (placeholder) {
        translationFeed.innerHTML = '';
    }

    const div = document.createElement('div');
    div.className = 'translation-item';
    div.innerHTML = `
        <div class="translation-header">
            <strong>${data.speakerUsername}</strong> (${data.speakerLanguage.toUpperCase()})
            <span class="translation-time">${new Date().toLocaleTimeString()}</span>
        </div>
        <div class="translation-original">Original: ${data.originalText}</div>
        <div class="translation-text">Translation: ${data.translatedText}</div>
    `;

    translationFeed.appendChild(div);

    // Keep only last 20 items
    while (translationFeed.children.length > 20) {
        translationFeed.removeChild(translationFeed.firstChild);
    }

    translationFeed.scrollTop = translationFeed.scrollHeight;
}

function updateStatus(text, type) {
    statusText.textContent = text;
    statusIndicator.className = 'status-indicator ' + type;
}

function updateConnectionStatus(text, connected) {
    connectionStatus.textContent = text;
    connectionStatus.style.color = connected ? '#2ecc71' : '#e74c3c';
}

function showNotification(message) {
    // Simple notification in translation feed
    const div = document.createElement('div');
    div.className = 'notification-item';
    div.textContent = message;
    translationFeed.appendChild(div);

    setTimeout(() => div.remove(), 5000);
}

// Utility functions
function generateRoomId() {
    return 'room-' + Math.random().toString(36).substr(2, 9);
}

function updateLatencyAverage(latency) {
    const now = Date.now();

    // Add new latency data point with timestamp
    latencyHistory.push({
        timestamp: now,
        latency: latency
    });

    // Remove data points older than 1 minute
    latencyHistory = latencyHistory.filter(point =>
        now - point.timestamp <= LATENCY_WINDOW_MS
    );

    // Calculate average
    if (latencyHistory.length > 0) {
        const sum = latencyHistory.reduce((acc, point) => acc + point.latency, 0);
        const avg = Math.round(sum / latencyHistory.length);

        console.log('[Latency] Average latency (1min):', avg, 'ms (', latencyHistory.length, 'samples)');

        // Check if element exists (defensive programming for mobile)
        if (avgLatencyStat) {
            avgLatencyStat.textContent = `${avg}ms`;

            // Color code based on average latency
            if (avg > 2000) {
                avgLatencyStat.style.color = '#e74c3c';
            } else if (avg > 1500) {
                avgLatencyStat.style.color = '#f39c12';
            } else {
                avgLatencyStat.style.color = '#2ecc71';
            }
        } else {
            console.error('[Latency] avgLatencyStat element not found!');
        }
    } else {
        if (avgLatencyStat) {
            avgLatencyStat.textContent = '-';
        }
    }
}

// Start staleness check interval (runs every 1 second)
function startStalenessCheck() {
    // Only start if not already running
    if (stalenessCheckInterval) return;

    stalenessCheckInterval = setInterval(checkLatencyStaleness, 1000);
    console.log('[Latency] Staleness check started');
}

// Check if latency data is stale (>10 seconds old)
function checkLatencyStaleness() {
    if (!lastLatencyTimestamp) return;

    const age = Date.now() - lastLatencyTimestamp;
    const isStale = age > LATENCY_STALE_MS;

    if (isStale) {
        // Gray out latency displays to indicate stale data
        if (latencyStat && latencyStat.textContent !== '-') {
            latencyStat.style.opacity = '0.5';
            console.log(`[Latency] Data is stale (${Math.round(age / 1000)}s old)`);
        }
        if (avgLatencyStat && avgLatencyStat.textContent !== '-') {
            avgLatencyStat.style.opacity = '0.5';
        }
    } else {
        // Ensure full opacity when data is fresh
        if (latencyStat) latencyStat.style.opacity = '1';
        if (avgLatencyStat) avgLatencyStat.style.opacity = '1';
    }
}

function getLanguageName(code) {
    const names = {
        'en': 'English',
        'es': 'Spanish',
        'fr': 'French',
        'de': 'German',
        'it': 'Italian',
        'pt': 'Portuguese',
        'ja': 'Japanese',
        'ko': 'Korean',
        'zh': 'Chinese',
        'ru': 'Russian'
    };
    return names[code] || code;
}

function base64ToBlob(base64, contentType) {
    const byteCharacters = atob(base64);
    const byteArrays = [];

    for (let offset = 0; offset < byteCharacters.length; offset += 512) {
        const slice = byteCharacters.slice(offset, offset + 512);
        const byteNumbers = new Array(slice.length);

        for (let i = 0; i < slice.length; i++) {
            byteNumbers[i] = slice.charCodeAt(i);
        }

        const byteArray = new Uint8Array(byteNumbers);
        byteArrays.push(byteArray);
    }

    return new Blob(byteArrays, { type: contentType });
}

function addPipelineLog(data) {
    const placeholder = pipelineLog.querySelector('.placeholder');
    if (placeholder) {
        pipelineLog.innerHTML = '';
    }

    const div = document.createElement('div');
    div.className = `log-entry ${data.type}`;

    const time = new Date(data.timestamp).toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        fractionalSecondDigits: 3
    });

    const durationText = data.duration ? `${data.duration}ms` : '';

    div.innerHTML = `
        <span class="log-timestamp">${time}</span>
        <span class="log-type ${data.type}">${data.type}</span>
        <span class="log-message">${data.message}</span>
        ${durationText ? `<span class="log-duration">${durationText}</span>` : ''}
    `;

    pipelineLog.appendChild(div);

    // Keep only last 100 items
    while (pipelineLog.children.length > 100) {
        pipelineLog.removeChild(pipelineLog.firstChild);
    }

    // Auto-scroll to bottom
    pipelineLog.scrollTop = pipelineLog.scrollHeight;
}

// Add audio player event listeners for debugging
audioPlayer.addEventListener('play', () => {
    console.log('Audio player: play event');
});

audioPlayer.addEventListener('playing', () => {
    console.log('Audio player: playing event');
});

audioPlayer.addEventListener('pause', () => {
    console.log('Audio player: pause event');
});

audioPlayer.addEventListener('ended', () => {
    console.log('Audio player: ended event');
});

audioPlayer.addEventListener('error', (e) => {
    console.error('Audio player error:', e);
    console.error('Audio player error details:', audioPlayer.error);
});

audioPlayer.addEventListener('loadeddata', () => {
    console.log('Audio player: data loaded');
});

audioPlayer.addEventListener('canplay', () => {
    console.log('Audio player: can play');
});

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
    console.log('Conference app loaded');
    updateConnectionStatus('Connecting...', false);

    // Initialize audio player settings
    audioPlayer.volume = 1.0;
    audioPlayer.muted = false;
    console.log('Audio player initialized: volume =', audioPlayer.volume, ', muted =', audioPlayer.muted);

    // Add global audio unlock listeners for mobile
    const unlockEvents = ['touchstart', 'touchend', 'click', 'keydown'];
    unlockEvents.forEach(event => {
        document.addEventListener(event, unlockAudio, { once: false, passive: true });
    });
    console.log('✓ Audio unlock listeners added for mobile');

    // Check if returning from onboarding with pending join
    const pendingJoinData = localStorage.getItem('pendingJoin');
    if (pendingJoinData) {
        try {
            pendingJoin = JSON.parse(pendingJoinData);
            localStorage.removeItem('pendingJoin');

            // Auto-fill form and proceed
            usernameInput.value = pendingJoin.username;
            languageSelect.value = pendingJoin.language;
            roomIdInput.value = pendingJoin.roomId;

            console.log('Returning from onboarding, proceeding to conference');
            proceedToConference();
        } catch (e) {
            console.error('Error processing pending join:', e);
        }
    }

    // Pre-fill username if saved
    const savedUsername = localStorage.getItem('savedUsername');
    if (savedUsername) {
        usernameInput.value = savedUsername;
        console.log('Pre-filled username from localStorage:', savedUsername);
    }

    // Log profile status
    const voiceProfileId = localStorage.getItem('voiceProfileId');
    if (voiceProfileId) {
        console.log('Existing user with profile:', voiceProfileId);
    }
});
