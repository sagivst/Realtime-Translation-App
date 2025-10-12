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

// Latency tracking for rolling average
let latencyHistory = [];
const LATENCY_WINDOW_MS = 60000; // 1 minute window

// VAD (Voice Activity Detection) state
let vadConfig = {
    threshold: 30,          // Speech detection threshold (will be calibrated)
    noiseFloor: 0,         // Background noise level (calibrated)
    avgSpeechLevel: 0,     // Average speech volume (calibrated)
    peakLevel: 0,          // Peak speech volume (calibrated)
    silenceDuration: 800,  // ms of silence before stopping recording
    minSpeechDuration: 300 // ms of speech before starting recording
};
let lastSpeechTime = 0;
let lastSilenceTime = 0;
let isSpeaking = false;
let vadCheckInterval = null;

// Cycle tracking for accurate latency measurement
let currentCycleId = null;
let currentCycleStartTime = null;
let cycleLog = []; // Store all cycle events for export

// Calibration state
let calibrationStream = null;
let calibrationAnalyser = null;
let calibrationContext = null;
let isCalibrating = false;

// DOM Elements
const joinScreen = document.getElementById('joinScreen');
const calibrationScreen = document.getElementById('calibrationScreen');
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
const connectionStatus = document.getElementById('connectionStatus');
const audioPlayer = document.getElementById('audioPlayer');
const audioVisualizer = document.getElementById('audioVisualizer');
const pipelineLog = document.getElementById('pipelineLog');
const clearLogBtn = document.getElementById('clearLogBtn');

// Calibration DOM elements
const startCalibrationBtn = document.getElementById('startCalibrationBtn');
const retryCalibrationBtn = document.getElementById('retryCalibrationBtn');
const continueBtn = document.getElementById('continueBtn');
const calibrationVisualizer = document.getElementById('calibrationVisualizer');
const levelBar = document.getElementById('levelBar');
const calibrationStatus = document.getElementById('calibrationStatus');
const avgLevel = document.getElementById('avgLevel');
const peakLevel = document.getElementById('peakLevel');
const noiseFloor = document.getElementById('noiseFloor');
const vadStatus = document.getElementById('vadStatus');
const calibrationTranscript = document.getElementById('calibrationTranscript');

// Audio visualization
const canvasCtx = audioVisualizer.getContext('2d');
const calibrationCanvasCtx = calibrationVisualizer ? calibrationVisualizer.getContext('2d') : null;

// Socket event listeners
socket.on('connect', () => {
    console.log('Connected to server');
    updateConnectionStatus('Connected', true);
});

socket.on('disconnect', () => {
    console.log('Disconnected from server');
    updateConnectionStatus('Disconnected', false);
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
});

socket.on('translated-audio', async (data) => {
    console.log('Received translation:', data);

    // CYCLE TRACKING: Log when translated audio arrives
    if (data.cycleId && data.cycleId === currentCycleId) {
        logCycleEvent('translated-audio-received', {
            originalText: data.originalText,
            translatedText: data.translatedText,
            serverLatency: data.latency,
            additionalData: {
                speakerUsername: data.speakerUsername,
                speakerLanguage: data.speakerLanguage
            }
        });
    }

    // Display translation text
    addTranslationToFeed(data);

    // Update latency statistics (both 5-second and 1-minute windows)
    if (data.latency) {
        updateLatencyAverage(data.latency);
    }

    // Queue audio for playback if available
    if (data.audioData) {
        try {
            console.log('📢 Audio data received, base64 length:', data.audioData.length);
            const audioBlob = base64ToBlob(data.audioData, 'audio/mp3');
            console.log('📢 Audio blob created, size:', audioBlob.size, 'bytes, type:', audioBlob.type);

            audioQueue.push(audioBlob);
            console.log('📢 Audio added to queue. Queue length:', audioQueue.length);

            if (data.cycleId && data.cycleId === currentCycleId) {
                logCycleEvent('audio-queued-for-playback', {
                    queueLength: audioQueue.length,
                    audioSize: audioBlob.size
                });
            }

            // Start playing if not already playing
            if (!isPlayingAudio) {
                console.log('📢 Starting audio playback from queue...');
                playNextAudio();
            } else {
                console.log('📢 Audio already playing, queued for later');
            }
        } catch (error) {
            console.error('❌ Error setting up audio:', error);
        }
    } else {
        console.warn('⚠ No audio data received in translation');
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

// Dedicated mobile audio element (reused for better mobile compatibility)
let mobileAudioElement = null;

// Audio playback queue system (mobile-compatible with iOS Safari fix)
async function playNextAudio() {
    if (audioQueue.length === 0) {
        isPlayingAudio = false;
        console.log('Audio queue empty');
        return;
    }

    isPlayingAudio = true;
    const audioBlob = audioQueue.shift();

    try {
        // Create or reuse audio element
        if (!mobileAudioElement) {
            mobileAudioElement = new Audio();
            mobileAudioElement.setAttribute('playsinline', 'true');
            mobileAudioElement.setAttribute('webkit-playsinline', 'true');
            console.log('Created mobile audio element');
        }

        const audioUrl = URL.createObjectURL(audioBlob);
        const audio = mobileAudioElement;

        // Configure for maximum volume and loudspeaker on mobile
        audio.volume = 1.0;
        audio.muted = false;

        // iOS Safari specific: Set these attributes for loudspeaker
        audio.setAttribute('x-webkit-airplay', 'allow');

        // Set audio to use loudspeaker on mobile devices
        if (audio.setSinkId) {
            try {
                await audio.setSinkId('default');
                console.log('Audio sink set to default (loudspeaker)');
            } catch (e) {
                console.log('setSinkId not supported:', e);
            }
        }

        audio.src = audioUrl;
        audio.load(); // Force load on mobile

        console.log('📱 Starting mobile audio playback...');
        console.log('📱 Audio blob size:', audioBlob.size, 'bytes');
        console.log('📱 Audio URL:', audioUrl.substring(0, 50) + '...');

        // iOS Safari: Must call play() synchronously after user gesture
        // Android: Same requirement
        const playPromise = audio.play();

        if (playPromise !== undefined) {
            await playPromise;
            console.log('✅ Audio playing successfully on mobile!');

            // CYCLE TRACKING: Log playback start - this is the end of the latency cycle
            if (currentCycleId && currentCycleStartTime) {
                const totalLatency = Date.now() - currentCycleStartTime;
                logCycleEvent('playback-start', {
                    totalLatency: totalLatency,
                    additionalData: { audioSize: audioBlob.size }
                });
                console.log(`[Cycle ${currentCycleId}] ✓ Total latency (speech → playback): ${totalLatency}ms`);
            }
        }

        // Wait for audio to finish
        await new Promise((resolve, reject) => {
            audio.onended = () => {
                console.log('Audio playback ended');
                URL.revokeObjectURL(audioUrl);
                resolve();
            };

            audio.onerror = (e) => {
                console.error('Audio playback error:', e, audio.error);
                if (audio.error) {
                    console.error('Error code:', audio.error.code);
                    console.error('Error message:', audio.error.message);
                }
                URL.revokeObjectURL(audioUrl);
                reject(e);
            };

            // Timeout after 30 seconds
            setTimeout(() => {
                if (audio && !audio.ended) {
                    console.warn('Audio playback timeout after 30s');
                    URL.revokeObjectURL(audioUrl);
                    resolve();
                }
            }, 30000);
        });

    } catch (error) {
        console.error('❌ Error playing audio:', error);
        console.error('Error name:', error.name);
        console.error('Error message:', error.message);

        // Provide specific user feedback based on error type
        if (error.name === 'NotAllowedError') {
            showNotification('⚠ Tap screen to enable audio');
            // Try to unlock audio again
            await unlockAudio();
            // Retry once
            if (audioQueue.length === 0 && audioBlob) {
                audioQueue.unshift(audioBlob);
            }
        } else if (error.name === 'NotSupportedError') {
            showNotification('⚠ Audio format not supported by browser');
        } else if (error.name === 'AbortError') {
            console.log('Audio playback aborted (normal if user navigated away)');
        } else {
            showNotification(`⚠ Audio error: ${error.message}`);
        }
    }

    // Play next audio in queue
    if (audioQueue.length > 0) {
        setTimeout(() => playNextAudio(), 100); // Small delay for mobile
    } else {
        isPlayingAudio = false;
    }
}

// Join room functionality - now goes to calibration first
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

    currentUsername = username;
    currentLanguage = language;
    currentRoom = roomId;

    // Store these for later
    currentRoomId.textContent = roomId;
    currentLanguageDisplay.textContent = getLanguageName(language);

    // Switch to calibration screen FIRST
    joinScreen.classList.remove('active');
    calibrationScreen.classList.add('active');

    // Initialize audio for calibration
    await initializeCalibrationAudio();

    // CRITICAL: Enable audio playback with user interaction (required by browsers)
    try {
        console.log('Unlocking audio playback...');

        // Method 1: Create and play a silent audio to unlock audio playback
        const silentAudio = new Audio('data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWGluZwAAAA8AAAACAAADhADAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMD/////////////////////////////////////////////////////////////////AAAAAExhdmM1OC4xMzQAAAAAAAAAAAAAAAAkAAAAAAAAAAAAA4T/wgAAAAAAAAAAAAAAAAAAAAAAAP/7kGQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/+5BkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//uQZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/7kGQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
        silentAudio.volume = 1.0;
        const playPromise = silentAudio.play();

        if (playPromise !== undefined) {
            playPromise
                .then(() => {
                    console.log('✓ Audio unlocked successfully!');
                    showNotification('✓ Audio enabled - you will hear translations');
                })
                .catch(e => {
                    console.warn('Audio unlock failed, but continuing:', e);
                    // Show a visible message to user
                    showNotification('⚠ Tap screen if you don\'t hear audio');
                });
        }

        // Method 2: Also resume audio context if it exists
        if (audioContext && audioContext.state === 'suspended') {
            audioContext.resume().then(() => {
                console.log('✓ AudioContext resumed');
            });
        }

    } catch (e) {
        console.error('Could not unlock audio:', e);
        showNotification('⚠ Click screen to enable audio playback');
    }
});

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

// ============================================================================
// CALIBRATION SYSTEM - Test sentences and VAD threshold calculation
// ============================================================================

const TEST_SENTENCES = {
    'en': "Hello, my name is {name} and I am testing the microphone for the translation conference.",
    'es': "Hola, mi nombre es {name} y estoy probando el micrófono para la conferencia de traducción.",
    'fr': "Bonjour, je m'appelle {name} et je teste le microphone pour la conférence de traduction.",
    'de': "Hallo, mein Name ist {name} und ich teste das Mikrofon für die Übersetzungskonferenz.",
    'it': "Ciao, mi chiamo {name} e sto testando il microfono per la conferenza di traduzione.",
    'pt': "Olá, meu nome é {name} e estou testando o microfone para a conferência de tradução.",
    'ja': "こんにちは、私の名前は{name}で、翻訳会議のためにマイクをテストしています。",
    'ko': "안녕하세요, 제 이름은 {name}이고 번역 회의를 위해 마이크를 테스트하고 있습니다.",
    'zh': "你好，我的名字是{name}，我正在为翻译会议测试麦克风。",
    'ru': "Здравствуйте, меня зовут {name}, и я тестирую микрофон для конференции по переводу."
};

let calibrationLevels = [];
let calibrationRecorder = null;
let calibrationVisualizerInterval = null;

// Initialize calibration audio
async function initializeCalibrationAudio() {
    try {
        calibrationStream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            }
        });

        calibrationContext = new (window.AudioContext || window.webkitAudioContext)();
        calibrationAnalyser = calibrationContext.createAnalyser();
        const source = calibrationContext.createMediaStreamSource(calibrationStream);
        source.connect(calibrationAnalyser);
        calibrationAnalyser.fftSize = 256;

        console.log('✓ Calibration audio initialized');
        calibrationStatus.textContent = 'Microphone ready! Click "Start Calibration" to begin.';
        startCalibrationBtn.disabled = false;

    } catch (error) {
        console.error('Error initializing calibration audio:', error);
        calibrationStatus.textContent = 'Error: Could not access microphone';
        alert('Could not access microphone. Please check permissions.');
    }
}

// Get calibration audio level
function getCalibrationLevel() {
    if (!calibrationAnalyser) return 0;
    const dataArray = new Uint8Array(calibrationAnalyser.frequencyBinCount);
    calibrationAnalyser.getByteFrequencyData(dataArray);
    let sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
        sum += dataArray[i];
    }
    return sum / dataArray.length;
}

// Visualize calibration audio levels
function visualizeCalibration() {
    if (!isCalibrating || !calibrationAnalyser) return;

    const level = getCalibrationLevel();
    calibrationLevels.push(level);

    // Update level bar
    levelBar.style.width = `${(level / 255) * 100}%`;

    // Update stats
    if (calibrationLevels.length > 0) {
        const avg = calibrationLevels.reduce((a, b) => a + b, 0) / calibrationLevels.length;
        const peak = Math.max(...calibrationLevels);
        const noise = Math.min(...calibrationLevels);

        avgLevel.textContent = avg.toFixed(1);
        peakLevel.textContent = peak.toFixed(1);
        noiseFloor.textContent = noise.toFixed(1);
    }

    // Draw waveform
    if (calibrationCanvasCtx) {
        const bufferLength = calibrationAnalyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        calibrationAnalyser.getByteFrequencyData(dataArray);

        calibrationCanvasCtx.fillStyle = '#f8f9fa';
        calibrationCanvasCtx.fillRect(0, 0, calibrationVisualizer.width, calibrationVisualizer.height);

        const barWidth = (calibrationVisualizer.width / bufferLength) * 2.5;
        let barHeight;
        let x = 0;

        for (let i = 0; i < bufferLength; i++) {
            barHeight = (dataArray[i] / 255) * calibrationVisualizer.height;

            const gradient = calibrationCanvasCtx.createLinearGradient(0, 0, 0, calibrationVisualizer.height);
            gradient.addColorStop(0, '#667eea');
            gradient.addColorStop(1, '#764ba2');

            calibrationCanvasCtx.fillStyle = gradient;
            calibrationCanvasCtx.fillRect(x, calibrationVisualizer.height - barHeight, barWidth, barHeight);

            x += barWidth + 1;
        }
    }
}

// Start calibration button
startCalibrationBtn.addEventListener('click', async () => {
    isCalibrating = true;
    calibrationLevels = [];
    startCalibrationBtn.disabled = true;

    // Show test phrase
    const testPhrase = TEST_SENTENCES[currentLanguage].replace('{name}', currentUsername);
    document.getElementById('testPhrase').textContent = `"${testPhrase}"`;

    calibrationStatus.textContent = 'Measuring background noise... Please stay quiet for 3 seconds.';

    // Step 1: Measure noise floor (3 seconds of silence)
    await new Promise(resolve => setTimeout(resolve, 3000));

    const noiseLevels = calibrationLevels.slice();
    const noiseFloorLevel = Math.max(...noiseLevels);
    vadConfig.noiseFloor = noiseFloorLevel;

    console.log('✓ Noise floor measured:', noiseFloorLevel.toFixed(1));

    // Step 2: Voice test
    calibrationLevels = [];
    calibrationStatus.textContent = 'Now read the sentence above clearly in a normal voice.';
    vadStatus.textContent = 'Waiting for speech...';

    // Show step 2
    document.getElementById('step1').classList.remove('active');
    document.getElementById('step2').classList.add('active');

    // Start visualizing
    calibrationVisualizerInterval = setInterval(visualizeCalibration, 50);

    // Start recording for transcription
    calibrationRecorder = new MediaRecorder(calibrationStream, {
        mimeType: 'audio/webm',
        audioBitsPerSecond: 128000
    });

    const audioChunks = [];
    calibrationRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
            audioChunks.push(event.data);
        }
    };

    calibrationRecorder.onstop = async () => {
        // Send audio for transcription to verify microphone quality
        const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
        const arrayBuffer = await audioBlob.arrayBuffer();

        socket.emit('calibration-test', {
            audioBuffer: arrayBuffer,
            language: currentLanguage
        });
    };

    calibrationRecorder.start();

    // Record for 10 seconds
    setTimeout(() => {
        if (calibrationRecorder && calibrationRecorder.state === 'recording') {
            calibrationRecorder.stop();
            isCalibrating = false;
            clearInterval(calibrationVisualizerInterval);

            // Calculate optimal threshold
            if (calibrationLevels.length > 0) {
                const speechLevels = calibrationLevels.filter(l => l > noiseFloorLevel * 1.5);
                if (speechLevels.length > 0) {
                    const avgSpeech = speechLevels.reduce((a, b) => a + b, 0) / speechLevels.length;
                    const peakSpeech = Math.max(...speechLevels);

                    vadConfig.avgSpeechLevel = avgSpeech;
                    vadConfig.peakLevel = peakSpeech;
                    vadConfig.threshold = Math.max(noiseFloorLevel * 2, avgSpeech * 0.4);

                    console.log('✓ Calibration complete:');
                    console.log('  Noise floor:', noiseFloorLevel.toFixed(1));
                    console.log('  Avg speech:', avgSpeech.toFixed(1));
                    console.log('  Peak speech:', peakSpeech.toFixed(1));
                    console.log('  Threshold:', vadConfig.threshold.toFixed(1));

                    vadStatus.textContent = `✓ Calibration successful! Threshold: ${vadConfig.threshold.toFixed(1)}`;
                    calibrationStatus.textContent = 'Calibration complete! Waiting for transcription...';
                } else {
                    vadStatus.textContent = '⚠ No speech detected. Please try again.';
                    calibrationStatus.textContent = 'Could not detect speech. Click "Try Again".';
                    retryCalibrationBtn.disabled = false;
                }
            }
        }
    }, 10000);
});

// Handle calibration transcription result
socket.on('calibration-result', (data) => {
    console.log('Calibration transcription:', data.text);
    calibrationTranscript.textContent = data.text || '(no speech detected)';

    if (data.text && data.text.length > 10) {
        calibrationStatus.textContent = '✓ Great! Your microphone is working well.';
        continueBtn.disabled = false;
    } else {
        calibrationStatus.textContent = '⚠ Weak signal. You may try again or continue anyway.';
        continueBtn.disabled = false;
        retryCalibrationBtn.disabled = false;
    }
});

// Retry calibration
retryCalibrationBtn.addEventListener('click', () => {
    // Reset to step 1
    document.getElementById('step2').classList.remove('active');
    document.getElementById('step1').classList.add('active');

    calibrationLevels = [];
    calibrationTranscript.textContent = '...';
    continueBtn.disabled = true;
    retryCalibrationBtn.disabled = true;

    // Restart calibration
    startCalibrationBtn.disabled = false;
    startCalibrationBtn.click();
});

// Continue to conference after calibration
continueBtn.addEventListener('click', async () => {
    // Stop calibration audio
    if (calibrationStream) {
        calibrationStream.getTracks().forEach(track => track.stop());
    }
    if (calibrationContext) {
        calibrationContext.close();
    }

    // Join the room
    socket.emit('join-room', {
        roomId: currentRoom,
        username: currentUsername,
        language: currentLanguage
    });

    // Switch to conference screen
    calibrationScreen.classList.remove('active');
    conferenceScreen.classList.add('active');

    // Initialize conference audio
    await initializeAudio();

    // Unlock audio
    try {
        console.log('Unlocking audio playback...');
        const silentAudio = new Audio('data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWGluZwAAAA8AAAACAAADhADAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMD/////////////////////////////////////////////////////////////////AAAAAExhdmM1OC4xMzQAAAAAAAAAAAAAAAAkAAAAAAAAAAAAA4T/wgAAAAAAAAAAAAAAAAAAAAAAAP/7kGQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/+5BkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//uQZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/7kGQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
        silentAudio.volume = 1.0;
        await silentAudio.play();
        console.log('✓ Audio unlocked');
        showNotification('✓ Audio enabled - you will hear translations');
    } catch (e) {
        console.warn('Audio unlock failed:', e);
        showNotification('⚠ Tap screen if you don\'t hear audio');
    }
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
                console.log('Audio data available:', event.data.size, 'bytes');
                audioChunks.push(event.data);
            }
        };

        mediaRecorder.onstop = async () => {
            if (audioChunks.length > 0) {
                // Create complete WebM blob from accumulated chunks
                const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
                const audioSize = audioBlob.size;

                // CYCLE TRACKING: Generate unique cycle ID for this speech-to-playback cycle
                currentCycleId = generateCycleId();
                currentCycleStartTime = Date.now();

                console.log(`[Cycle ${currentCycleId}] Speech started, sending ${audioSize} bytes`);
                logCycleEvent('speech-start', {
                    audioSize: audioSize,
                    additionalData: { format: 'audio/webm' }
                });

                // Convert to array buffer and send
                const arrayBuffer = await audioBlob.arrayBuffer();

                logCycleEvent('audio-sent-to-server', {
                    audioSize: arrayBuffer.byteLength
                });

                socket.emit('audio-stream', {
                    audioBuffer: arrayBuffer,
                    roomId: currentRoom,
                    cycleId: currentCycleId,
                    cycleStartTime: currentCycleStartTime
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

// Get current audio level for voice detection
function getAudioLevel() {
    if (!analyser) return 0;

    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(dataArray);

    // Calculate average level
    let sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
        sum += dataArray[i];
    }
    return sum / dataArray.length;
}

// Check if user is speaking based on audio level
function checkSpeechActivity() {
    const currentLevel = getAudioLevel();
    const now = Date.now();

    // Use calibrated threshold (default 25 if not calibrated)
    const speechThreshold = vadConfig.threshold || 25;

    if (currentLevel > speechThreshold) {
        // Speech detected
        if (!isSpeaking) {
            // Just started speaking
            isSpeaking = true;
            lastSpeechTime = now;
            console.log('🎙️ Speech started, level:', currentLevel.toFixed(1));
        } else {
            // Still speaking
            lastSpeechTime = now;
        }
    } else {
        // Silence detected
        if (isSpeaking) {
            // Check if silence lasted long enough (600ms)
            if (now - lastSpeechTime > 600) {
                // Natural pause detected - send audio
                isSpeaking = false;
                console.log('🔇 Speech ended after', now - lastSpeechTime, 'ms silence');

                // Stop and restart recording to send chunk
                if (mediaRecorder && mediaRecorder.state === 'recording') {
                    mediaRecorder.stop();
                    setTimeout(() => {
                        if (isRecording) {
                            audioChunks = [];
                            mediaRecorder.start();
                        }
                    }, 50);
                }
            }
        }
    }
}

// Start recording with voice activity detection
function startRecording() {
    if (!mediaRecorder) {
        alert('Please wait for audio initialization');
        return;
    }

    // INTERRUPTION FIX: Stop any playing audio when user starts speaking
    if (isPlayingAudio || audioQueue.length > 0) {
        console.log('🎙️ User speaking - interrupting playback');
        if (mobileAudioElement) {
            try {
                mobileAudioElement.pause();
                mobileAudioElement.currentTime = 0;
            } catch (e) {
                console.log('Could not pause audio:', e);
            }
        }
        audioQueue = [];
        isPlayingAudio = false;
        console.log('✓ Playback interrupted, queue cleared');
    }

    isRecording = true;
    audioChunks = [];
    isSpeaking = false;
    lastSpeechTime = Date.now();

    // Start first recording cycle
    mediaRecorder.start();
    console.log('Recording started with voice activity detection');

    // IMPROVED: Use voice activity detection instead of fixed intervals
    // Check for speech every 100ms and send chunks after natural pauses
    vadCheckInterval = setInterval(checkSpeechActivity, 100);

    // Fallback: Maximum 5 seconds per chunk to prevent too-long segments
    recordingInterval = setInterval(() => {
        if (mediaRecorder && mediaRecorder.state === 'recording') {
            console.log('⏰ Max duration reached (5s), sending chunk');
            mediaRecorder.stop();
            setTimeout(() => {
                if (isRecording) {
                    audioChunks = [];
                    mediaRecorder.start();
                    isSpeaking = false;
                }
            }, 50);
        }
    }, 5000);

    // Start visualization
    visualizeAudio();

    // Update UI
    toggleMicBtn.classList.add('recording');
    toggleMicBtn.querySelector('.btn-text').textContent = 'Stop Speaking';
    updateStatus('Speaking...', 'recording');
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

    if (recordingInterval) {
        clearInterval(recordingInterval);
        recordingInterval = null;
    }

    if (vadCheckInterval) {
        clearInterval(vadCheckInterval);
        vadCheckInterval = null;
    }

    // Update UI
    toggleMicBtn.classList.remove('recording');
    toggleMicBtn.querySelector('.btn-text').textContent = 'Start Speaking';
    updateStatus('Ready to speak', 'idle');

    // Clear visualization
    canvasCtx.clearRect(0, 0, audioVisualizer.width, audioVisualizer.height);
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

    // Calculate "Last Latency" - average of last 5 seconds
    const last5SecPoints = latencyHistory.filter(point =>
        now - point.timestamp <= 5000
    );

    if (last5SecPoints.length > 0) {
        const last5SecSum = last5SecPoints.reduce((acc, point) => acc + point.latency, 0);
        const last5SecAvg = Math.round(last5SecSum / last5SecPoints.length);

        latencyStat.textContent = `${last5SecAvg}ms`;

        // Color code based on latency
        if (last5SecAvg > 2000) {
            latencyStat.style.color = '#e74c3c';
        } else if (last5SecAvg > 1500) {
            latencyStat.style.color = '#f39c12';
        } else {
            latencyStat.style.color = '#2ecc71';
        }
    } else {
        latencyStat.textContent = '-';
    }

    // Calculate "Avg (1min)" - average of last 60 seconds
    if (latencyHistory.length > 0) {
        const sum = latencyHistory.reduce((acc, point) => acc + point.latency, 0);
        const avg = Math.round(sum / latencyHistory.length);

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
        avgLatencyStat.textContent = '-';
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

// Cycle tracking functions for latency measurement
function generateCycleId() {
    // Use timestamp + random component for unique cycle ID
    const timestamp = Date.now();
    const random = Math.random().toString(36).substr(2, 5);
    return `${timestamp}-${random}`;
}

function logCycleEvent(eventName, data = {}) {
    if (!currentCycleId || !currentCycleStartTime) return;

    const now = Date.now();
    const elapsedMs = now - currentCycleStartTime;

    const logEntry = {
        cycleId: currentCycleId,
        cycleStartTime: currentCycleStartTime,
        eventName: eventName,
        eventTimestamp: now,
        elapsedMs: elapsedMs,
        roomId: currentRoom || '',
        username: currentUsername || '',
        language: currentLanguage || '',
        ...data
    };

    cycleLog.push(logEntry);
    console.log(`[Cycle ${currentCycleId}] +${elapsedMs}ms: ${eventName}`, data);
}

// Export logs to CSV for analysis
function exportLogsToCSV() {
    if (cycleLog.length === 0) {
        alert('No log data to export');
        return;
    }

    // CSV headers
    const headers = [
        'Cycle ID',
        'Cycle Start Time',
        'Event Name',
        'Event Timestamp',
        'Elapsed from Start (ms)',
        'Room ID',
        'Username',
        'Language',
        'Original Text',
        'Translated Text',
        'Duration (ms)',
        'Additional Data'
    ];

    // Convert log entries to CSV rows
    const rows = cycleLog.map(entry => {
        const cycleStartDate = new Date(entry.cycleStartTime).toISOString();
        const eventDate = new Date(entry.eventTimestamp).toISOString();

        return [
            entry.cycleId || '',
            cycleStartDate,
            entry.eventName || '',
            eventDate,
            entry.elapsedMs || '',
            entry.roomId || '',
            entry.username || '',
            entry.language || '',
            entry.originalText ? `"${entry.originalText.replace(/"/g, '""')}"` : '',
            entry.translatedText ? `"${entry.translatedText.replace(/"/g, '""')}"` : '',
            entry.duration || '',
            entry.additionalData ? JSON.stringify(entry.additionalData) : ''
        ].join(',');
    });

    // Combine headers and rows
    const csv = [headers.join(','), ...rows].join('\n');

    // Create blob and download
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);

    link.setAttribute('href', url);
    link.setAttribute('download', `translation-performance-${Date.now()}.csv`);
    link.style.visibility = 'hidden';

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    console.log(`✓ Exported ${cycleLog.length} log entries to CSV`);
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

// Global audio unlock flag
let audioUnlocked = false;

// Function to unlock audio (called on any user interaction)
async function unlockAudio() {
    try {
        // Play silent audio to unlock
        const silentAudio = new Audio('data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWGluZwAAAA8AAAACAAADhADAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMD/////////////////////////////////////////////////////////////////AAAAAExhdmM1OC4xMzQAAAAAAAAAAAAAAAAkAAAAAAAAAAAAA4T/wgAAAAAAAAAAAAAAAAAAAAAAAP/7kGQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/+5BkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//uQZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/7kGQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
        silentAudio.volume = 0.1;
        silentAudio.setAttribute('playsinline', 'true');
        await silentAudio.play();

        // Resume audio context if suspended
        if (audioContext && audioContext.state === 'suspended') {
            await audioContext.resume();
            console.log('✓ AudioContext resumed');
        }

        // Create mobile audio element early (iOS Safari requirement)
        if (!mobileAudioElement) {
            mobileAudioElement = new Audio();
            mobileAudioElement.setAttribute('playsinline', 'true');
            mobileAudioElement.setAttribute('webkit-playsinline', 'true');
            mobileAudioElement.setAttribute('x-webkit-airplay', 'allow');
            mobileAudioElement.volume = 1.0;
            mobileAudioElement.muted = false;
            console.log('✓ Mobile audio element created');
        }

        audioUnlocked = true;
        console.log('✓ Audio unlocked via user interaction');
    } catch (e) {
        console.log('Audio unlock attempt:', e.name);
    }
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
    console.log('Conference app loaded');
    updateConnectionStatus('Connecting...', false);

    // Initialize audio player settings
    audioPlayer.volume = 1.0;
    audioPlayer.muted = false;
    console.log('Audio player initialized: volume =', audioPlayer.volume, ', muted =', audioPlayer.muted);

    // Add global click listener to unlock audio on ANY user interaction
    document.addEventListener('click', unlockAudio, { once: false });
    document.addEventListener('touchstart', unlockAudio, { once: false });

    console.log('Audio unlock listeners registered');
});
