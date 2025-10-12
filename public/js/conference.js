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

    // Check if user has previous calibration data
    const hasExistingCalibration = checkExistingCalibration(username, language);

    if (hasExistingCalibration) {
        // Skip calibration, go directly to conference
        calibrationStatus.textContent = '✓ Using previous calibration data';
        vadStatus.textContent = `Threshold: ${vadConfig.threshold.toFixed(1)} | Ready to join!`;

        // IMPORTANT: Enable Continue button immediately since calibration is skipped
        continueBtn.disabled = false;
        continueBtn.style.display = 'inline-block'; // Make visible

        startCalibrationBtn.disabled = true;

        // Show step 2 (with Continue button visible)
        document.getElementById('step1').classList.remove('active');
        document.getElementById('step2').classList.add('active');
    } else {
        // IMPORTANT: Hide Continue button until calibration is complete
        continueBtn.disabled = true;
        continueBtn.style.display = 'none';
    }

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

// Phonetically-balanced calibration sentences for comprehensive speech testing
// These sentences are designed to cover difficult phonemes and pronunciation patterns
const CALIBRATION_SENTENCES = {
    'en': [
        "The quick brown fox jumps over the lazy dog near the bank.",
        "She sells seashells by the seashore while ships sail past.",
        "How much wood would a woodchuck chuck if a woodchuck could chuck wood?",
        "Peter Piper picked a peck of pickled peppers from the garden.",
        "The sixth sick sheik's sixth sheep's sick and needs medical attention."
    ],
    'es': [
        "El perro de San Roque no tiene rabo porque Ramón Ramírez se lo ha robado.",
        "Tres tristes tigres tragaban trigo en un trigal mientras trabajaban.",
        "Pablito clavó un clavito en la calva de un calvito pequeño.",
        "Cuando cuentes cuentos cuenta cuantos cuentos cuentas correctamente.",
        "La gallina degollada y la gallina degolladora están en el gallinero grande."
    ],
    'fr': [
        "Un chasseur sachant chasser doit savoir chasser sans son chien.",
        "Les chaussettes de l'archiduchesse sont-elles sèches ou archi-sèches?",
        "Si six scies scient six cyprès, six cent six scies scient six cent six cyprès.",
        "Je veux et j'exige d'exquises excuses pour cette excuse inexcusable.",
        "Ton thé t'a-t-il ôté ta toux tenace et ton terrible torticolis?"
    ],
    'de': [
        "Fischers Fritz fischt frische Fische, frische Fische fischt Fischers Fritz.",
        "Blaukraut bleibt Blaukraut und Brautkleid bleibt Brautkleid in der Brauerei.",
        "Der Cottbuser Postkutscher putzt den Cottbuser Postkutschkasten sehr sorgfältig.",
        "Zehn zahme Ziegen zogen zehn Zentner Zucker zum Zoo nach Zürich.",
        "Wenn Schnecken an Schnecken schlecken merken Schnecken zu ihrem Schrecken dass Schnecken nicht schmecken."
    ],
    'it': [
        "Trentatré trentini entrarono a Trento tutti e trentatré trotterellando rapidamente.",
        "Sopra la panca la capra campa, sotto la panca la capra crepa sempre.",
        "Apelle figlio di Apollo fece una palla di pelle di pollo nella bottega.",
        "Se l'arcivescovo di Costantinopoli si disarcivescoviscostantinopolizzasse vi disarcivescoviscostantinopolizzereste voi?",
        "Tre tigri contro tre tigri stavano tranquilli in mezzo ai tronchi secchi."
    ],
    'pt': [
        "O rato roeu a roupa do rei de Roma e a rainha com raiva resolveu remendar.",
        "Um ninho de mafagafos com cinco mafagafinhos quando a mafagafa gafa todos os mafagafinhos gafam.",
        "O tempo perguntou ao tempo quanto tempo o tempo tem o tempo respondeu que tem tanto tempo quanto tempo o tempo tem.",
        "Três pratos de trigo para três tigres tristes comerem tranquilamente.",
        "A aranha arranha a jarra e a jarra arranha a aranha na sala grande."
    ],
    'ja': [
        "東京特許許可局長は今日も急遽休暇許可却下を決定しました。",
        "隣の客はよく柿食う客だと近所の人々が言っていました。",
        "生麦生米生卵を生で食べるのは生々しい経験です。",
        "赤巻き紙青巻き紙黄巻き紙が机の上に並んでいます。",
        "坊主が屏風に上手に坊主の絵を描きました。"
    ],
    'ko': [
        "간장 공장 공장장은 강 공장장이고 된장 공장 공장장은 공 공장장입니다.",
        "저기 저 콩깍지는 깐 콩깍지인가 안 깐 콩깍지인가 확인해주세요.",
        "네가 그린 기린 그림은 잘 그린 기린 그림이고 내가 그린 기린 그림은 잘못 그린 기린 그림입니다.",
        "철수 책상 철 책상이고 영희 책상 나무 책상입니다.",
        "상표 붙인 큰 깡통은 깡통 두 깡통이고 상표 붙이지 않은 작은 깡통은 깡통 한 깡통입니다."
    ],
    'zh': [
        "四是四十是十四十四是四十四十四只石狮子不能说成十四只石狮子。",
        "吃葡萄不吐葡萄皮不吃葡萄倒吐葡萄皮这是很奇怪的现象。",
        "八百标兵奔北坡炮兵并排北边跑炮兵怕把标兵碰标兵怕碰炮兵炮。",
        "黑化肥发灰会挥发灰化肥发黑会挥发黑化肥挥发会发灰灰化肥挥发会发黑。",
        "门口有四辆四轮大马车你爱拉哪两辆来拉哪两辆不要拉错了方向。"
    ],
    'ru': [
        "Карл у Клары украл кораллы а Клара у Карла украла кларнет вечером.",
        "Шла Саша по шоссе и сосала сушку пока солнце светило ярко.",
        "На дворе трава на траве дрова не руби дрова на траве двора.",
        "Расскажите про покупки про какие про покупки про покупки про покупки про покупочки свои.",
        "Ехал Грека через реку видит Грека в реке рак сунул Грека руку в реку рак за руку Греку цап."
    ]
};

let calibrationLevels = [];
let calibrationRecorder = null;
let calibrationVisualizerInterval = null;
let currentSentenceIndex = 0;
let allCalibrationRecordings = [];
let allCalibrationLevels = [];
let sentenceTranscriptions = []; // Store transcription for each sentence
let currentRecordingIndex = 0; // Track which recording we're on (1-10)
let remainingRecordings = 10; // Countdown of recordings left
let lastRecordingData = null; // Store last recording in case we need to repeat

// ============================================================================
// AUDIO FEEDBACK FUNCTIONS - Beeps and TTS Preview
// ============================================================================

// Play a beep sound (using Web Audio API) - REUSES calibration context for immediate playback
function playBeep(frequency = 800, duration = 200, type = 'sine') {
    // Use existing calibration context for immediate playback (no delay)
    const audioCtx = calibrationContext || new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);

    oscillator.frequency.value = frequency;
    oscillator.type = type;

    gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + duration / 1000);

    const startTime = audioCtx.currentTime;
    oscillator.start(startTime);
    oscillator.stop(startTime + duration / 1000);

    // Return immediately - don't wait for beep to finish
    return Promise.resolve();
}

// Play start beep (higher pitch)
async function playStartBeep() {
    await playBeep(1000, 150, 'sine');
}

// Play end beep (lower pitch)
async function playEndBeep() {
    await playBeep(600, 200, 'sine');
}

// Play TTS preview of the calibration sentence
async function playTTSPreview(text, language) {
    try {
        calibrationStatus.textContent = '🔊 Listen: Playing the sentence for you...';
        vadStatus.textContent = '👂 Pay attention to the pronunciation';

        // Request TTS from server
        const response = await fetch('/api/tts-preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, language })
        });

        if (!response.ok) {
            console.warn('TTS preview not available - no internet connection');
            calibrationStatus.textContent = '⚠️ No internet - Cannot play audio preview';
            vadStatus.textContent = 'Read the sentence on screen carefully';
            await new Promise(resolve => setTimeout(resolve, 2000)); // Wait 2 sec
            return;
        }

        const audioBlob = await response.blob();
        const audioUrl = URL.createObjectURL(audioBlob);
        const audio = new Audio(audioUrl);
        audio.volume = 1.0;

        return new Promise((resolve) => {
            audio.onended = () => {
                URL.revokeObjectURL(audioUrl);
                calibrationStatus.textContent = '✓ Finished playing. Click "I\'m Ready" when you\'re prepared.';
                resolve();
            };
            audio.onerror = () => {
                URL.revokeObjectURL(audioUrl);
                console.warn('TTS playback error');
                calibrationStatus.textContent = '⚠️ Audio playback error';
                vadStatus.textContent = 'Read the sentence carefully and click when ready';
                resolve();
            };

            // Show that audio is playing
            calibrationStatus.textContent = '🔊 PLAYING: Listen to the correct pronunciation...';
            audio.play().catch(err => {
                console.error('Play error:', err);
                URL.revokeObjectURL(audioUrl);
                calibrationStatus.textContent = '⚠️ Could not play audio';
                resolve();
            });
        });
    } catch (error) {
        console.warn('TTS preview error:', error);
        calibrationStatus.textContent = '⚠️ TTS unavailable (check internet connection)';
        vadStatus.textContent = 'Read the sentence carefully';
        await new Promise(resolve => setTimeout(resolve, 1500));
    }
}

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

// Record one sentence during calibration - FULLY INTERACTIVE VERSION
async function recordCalibrationSentence(sentenceIndex, sentences, repetition) {
    calibrationLevels = [];
    const sentence = sentences[sentenceIndex];
    const totalSentences = sentences.length;
    currentRecordingIndex = (sentenceIndex * 2) + repetition + 1; // 1-10
    const totalRecordings = totalSentences * 2;
    remainingRecordings = totalRecordings - currentRecordingIndex + 1;

    // Update UI with current sentence
    document.getElementById('testPhrase').textContent = `"${sentence}"`;

    const repLabel = repetition === 0 ? "1st reading" : "2nd reading";
    calibrationStatus.textContent = `📝 Recording ${currentRecordingIndex}/${totalRecordings}: Sentence ${sentenceIndex + 1} (${repLabel})`;
    vadStatus.textContent = `📊 ${remainingRecordings} recordings remaining - Click "I'm Ready" when prepared`;

    return new Promise(async (mainResolve) => {
        const readyBtn = document.createElement('button');
        readyBtn.textContent = '✓ I\'m Ready';
        readyBtn.className = 'btn btn-success btn-large';
        readyBtn.style.margin = '20px auto';
        readyBtn.style.display = 'block';

        const buttonContainer = document.querySelector('.transcription-preview');

        // Clear previous buttons
        const oldButtons = buttonContainer.querySelectorAll('button');
        oldButtons.forEach(btn => btn.remove());

        buttonContainer.appendChild(readyBtn);

        readyBtn.addEventListener('click', async () => {
            readyBtn.remove();

            // NEW FLOW: Play TTS preview AFTER clicking "I'm Ready"
            calibrationStatus.textContent = '🔊 Listen to the correct pronunciation...';
            vadStatus.textContent = '👂 Pay attention - recording will start after this';

            await playTTSPreview(sentence, currentLanguage);

            // IMMEDIATE BEEP after TTS finishes
            await playStartBeep();

            calibrationStatus.textContent = `🎙️ Recording NOW! Read the sentence clearly...`;
            vadStatus.textContent = `📢 RECORDING - Speak clearly (will auto-stop after silence)`;

            // Start visualizing
            if (!calibrationVisualizerInterval) {
                calibrationVisualizerInterval = setInterval(visualizeCalibration, 50);
            }

            // Start recording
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

            let recordingStartTime = Date.now();
            let lastSoundTime = Date.now();
            let hasSoundDetected = false;

            // Monitor silence for auto-stop - IMPROVED THRESHOLDS
            const silenceCheckInterval = setInterval(() => {
                const currentLevel = getCalibrationLevel();
                const elapsed = Date.now() - recordingStartTime;

                // Detect sound - LOWERED threshold for better detection (15 instead of 20)
                if (currentLevel > 15) {
                    lastSoundTime = Date.now();
                    hasSoundDetected = true;
                }

                // Auto-stop after 1.5 seconds of silence (REDUCED from 2 seconds)
                const silenceDuration = Date.now() - lastSoundTime;
                if (hasSoundDetected && silenceDuration > 1500) {
                    console.log(`✓ Silence detected after ${silenceDuration}ms - stopping recording`);
                    clearInterval(silenceCheckInterval);
                    if (calibrationRecorder && calibrationRecorder.state === 'recording') {
                        calibrationRecorder.stop();
                    }
                }

                // Max recording time: 15 seconds (fallback only)
                if (elapsed > 15000) {
                    console.log('⚠ Max recording time reached (15s) - stopping');
                    clearInterval(silenceCheckInterval);
                    if (calibrationRecorder && calibrationRecorder.state === 'recording') {
                        calibrationRecorder.stop();
                    }
                }
            }, 100);

            // ADD "NEXT" BUTTON to skip waiting for silence detection
            const nextBtn = document.createElement('button');
            nextBtn.textContent = 'Next →';
            nextBtn.className = 'btn btn-info';
            nextBtn.style.margin = '10px auto';
            nextBtn.style.display = 'block';
            nextBtn.id = 'skipRecordingBtn';

            buttonContainer.appendChild(nextBtn);

            nextBtn.addEventListener('click', () => {
                console.log('User clicked Next - stopping recording early');
                clearInterval(silenceCheckInterval);
                if (calibrationRecorder && calibrationRecorder.state === 'recording') {
                    calibrationRecorder.stop();
                }
                nextBtn.remove();
            }, { once: true });

            calibrationRecorder.onstop = async () => {
                clearInterval(silenceCheckInterval);

                // Remove Next button if still present
                const remainingNextBtn = document.getElementById('skipRecordingBtn');
                if (remainingNextBtn) {
                    remainingNextBtn.remove();
                }

                // Play end beep
                await playEndBeep();

                const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
                const arrayBuffer = await audioBlob.arrayBuffer();

                // Store recording data
                lastRecordingData = {
                    audio: arrayBuffer,
                    audioBlob: audioBlob, // Store blob for playback
                    levels: [...calibrationLevels],
                    sentence: sentence,
                    sentenceIndex: sentenceIndex,
                    repetition: repetition
                };

                allCalibrationRecordings.push(lastRecordingData);

                vadStatus.textContent = `✓ Recording complete! Waiting for transcription...`;
                calibrationStatus.textContent = `⏳ Verifying recording ${currentRecordingIndex}/${totalRecordings}...`;

                // Show play icon and set up playback (doesn't block flow)
                const playRecordingBtn = document.getElementById('playRecordingBtn');
                if (playRecordingBtn) {
                    playRecordingBtn.style.display = 'inline-block';

                    // Remove old listeners
                    const newPlayBtn = playRecordingBtn.cloneNode(true);
                    playRecordingBtn.parentNode.replaceChild(newPlayBtn, playRecordingBtn);

                    // Add new listener
                    newPlayBtn.addEventListener('click', async () => {
                        const originalText = newPlayBtn.textContent;
                        newPlayBtn.textContent = '▶️';
                        newPlayBtn.disabled = true;

                        const audio = new Audio(URL.createObjectURL(audioBlob));
                        audio.volume = 1.0;

                        audio.onended = () => {
                            URL.revokeObjectURL(audio.src);
                            newPlayBtn.textContent = originalText;
                            newPlayBtn.disabled = false;
                        };

                        audio.onerror = () => {
                            URL.revokeObjectURL(audio.src);
                            newPlayBtn.textContent = '⚠️';
                            newPlayBtn.disabled = false;
                        };

                        await audio.play();
                    });
                }

                // Send to server for transcription (flow continues immediately)
                socket.emit('calibration-test', {
                    audioBuffer: arrayBuffer,
                    language: currentLanguage,
                    sentenceIndex: sentenceIndex,
                    repetition: repetition,
                    recordingNumber: currentRecordingIndex,
                    totalRecordings: totalRecordings,
                    expectedText: sentence
                });

                // Wait for transcription result (handled by socket.on('calibration-result'))
                // The result handler will call mainResolve() or show repeat button

                // Store the resolve function so we can call it from the result handler
                window.currentCalibrationResolve = mainResolve;
            };

            calibrationRecorder.start();
        }, { once: true });
    });
}

// Start calibration button - now processes all 5 sentences
startCalibrationBtn.addEventListener('click', async () => {
    isCalibrating = true;
    currentSentenceIndex = 0;
    allCalibrationRecordings = [];
    allCalibrationLevels = [];
    calibrationLevels = [];
    calibrationResults = [];
    calibrationResultsReceived = 0;
    sentenceTranscriptions = [];
    startCalibrationBtn.disabled = true;

    // Hide retry button during calibration - only show at END
    retryCalibrationBtn.style.display = 'none';
    retryCalibrationBtn.disabled = true;

    const sentences = CALIBRATION_SENTENCES[currentLanguage];

    calibrationStatus.textContent = 'Measuring background noise... Please stay quiet for 3 seconds.';

    // Start visualizer to collect noise levels
    if (!calibrationVisualizerInterval) {
        calibrationVisualizerInterval = setInterval(visualizeCalibration, 50);
    }

    // Step 1: Measure noise floor (3 seconds of silence)
    await new Promise(resolve => setTimeout(resolve, 3000));

    const noiseLevels = calibrationLevels.slice();
    const noiseFloorLevel = noiseLevels.length > 0 ? Math.max(...noiseLevels) : 5;  // Default to 5 if no data
    vadConfig.noiseFloor = noiseFloorLevel;

    console.log('✓ Noise floor measured:', noiseFloorLevel.toFixed(1), `(${noiseLevels.length} samples)`);

    // Show step 2
    document.getElementById('step1').classList.remove('active');
    document.getElementById('step2').classList.add('active');

    // Step 2: Record all 5 sentences TWICE for better accuracy
    const REPETITIONS_PER_SENTENCE = 2;
    for (let i = 0; i < sentences.length; i++) {
        currentSentenceIndex = i;

        for (let rep = 0; rep < REPETITIONS_PER_SENTENCE; rep++) {
            // Small pause between recordings
            if (i > 0 || rep > 0) {
                await new Promise(resolve => setTimeout(resolve, 2000));
            }

            vadStatus.textContent = `Recording sentence ${i + 1} of ${sentences.length} (reading ${rep + 1}/${REPETITIONS_PER_SENTENCE})...`;

            await recordCalibrationSentence(i, sentences, rep);

            vadStatus.textContent = `✓ Sentence ${i + 1}, reading ${rep + 1} recorded!`;
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
    }

    isCalibrating = false;
    clearInterval(calibrationVisualizerInterval);
    calibrationVisualizerInterval = null;

    // Calculate optimal threshold from ALL recordings
    allCalibrationRecordings.forEach(rec => {
        allCalibrationLevels.push(...rec.levels);
    });

    if (allCalibrationLevels.length > 0) {
        const speechLevels = allCalibrationLevels.filter(l => l > noiseFloorLevel * 1.5);
        if (speechLevels.length > 0) {
            const avgSpeech = speechLevels.reduce((a, b) => a + b, 0) / speechLevels.length;
            const peakSpeech = Math.max(...speechLevels);

            vadConfig.avgSpeechLevel = avgSpeech;
            vadConfig.peakLevel = peakSpeech;
            // More conservative threshold for better accuracy
            vadConfig.threshold = Math.max(noiseFloorLevel * 2.5, avgSpeech * 0.35);

            console.log('✓ Comprehensive calibration complete:');
            console.log('  Sentences recorded:', allCalibrationRecordings.length);
            console.log('  Total samples:', allCalibrationLevels.length);
            console.log('  Noise floor:', noiseFloorLevel.toFixed(1));
            console.log('  Avg speech:', avgSpeech.toFixed(1));
            console.log('  Peak speech:', peakSpeech.toFixed(1));
            console.log('  Threshold:', vadConfig.threshold.toFixed(1));

            const totalRecordings = allCalibrationRecordings.length;
            vadStatus.textContent = `✓ All ${totalRecordings} recordings complete! Threshold: ${vadConfig.threshold.toFixed(1)}`;
            calibrationStatus.textContent = 'Sending recordings for verification...';

            // Send all recordings to server for transcription verification
            for (let i = 0; i < allCalibrationRecordings.length; i++) {
                const rec = allCalibrationRecordings[i];
                socket.emit('calibration-test', {
                    audioBuffer: rec.audio,
                    language: currentLanguage,
                    sentenceIndex: rec.sentenceIndex,
                    repetition: rec.repetition,
                    recordingNumber: i + 1,
                    totalRecordings: totalRecordings,
                    expectedText: rec.sentence
                });
            }
        } else {
            vadStatus.textContent = '⚠ No speech detected in recordings. Please try again.';
            calibrationStatus.textContent = 'Could not detect speech. Click "Try Again".';
            retryCalibrationBtn.disabled = false;
        }
    }
});

// Track calibration results
let calibrationResults = [];
let calibrationResultsReceived = 0;

// Hide retry button initially (only show at end)
if (retryCalibrationBtn) {
    retryCalibrationBtn.style.display = 'none';
}

// Handle calibration transcription result - IMMEDIATE DISPLAY WITH REPEAT OPTION
socket.on('calibration-result', (data) => {
    calibrationResultsReceived++;
    const result = {
        recordingNumber: data.recordingNumber || calibrationResultsReceived,
        sentenceIndex: data.sentenceIndex || 0,
        repetition: data.repetition || 0,
        text: data.text || '',
        expected: data.expectedText || '',
        confidence: data.confidence || 0,
        wordAccuracy: data.wordAccuracy || 0
    };
    calibrationResults.push(result);

    console.log(`Recording ${result.recordingNumber}: Sentence ${result.sentenceIndex + 1}, Rep ${result.repetition + 1}`);
    console.log(`  Transcribed: "${result.text}"`);
    console.log(`  Confidence: ${(result.confidence * 100).toFixed(1)}%, Word Accuracy: ${(result.wordAccuracy * 100).toFixed(1)}%`);

    // Display ONLY THIS transcription (REPLACE, don't accumulate)
    const repLabel = result.repetition === 0 ? "1st" : "2nd";
    const qualityIcon = result.confidence > 0.7 ? '✓' : (result.confidence > 0.4 ? '⚠' : '✗');
    const displayText = result.text ?
        `${qualityIcon} Recording ${result.recordingNumber}/${data.totalRecordings || 10}:\n\n"${result.text}"\n\n(${(result.confidence * 100).toFixed(0)}% confidence)` :
        `✗ Recording ${result.recordingNumber}/${data.totalRecordings || 10}:\n\nNot recognized\n\n(Try repeating this recording)`;

    // ALWAYS REPLACE the text - show ONLY current recording
    calibrationTranscript.textContent = displayText;

    const totalExpected = data.totalRecordings || 10;
    remainingRecordings = totalExpected - calibrationResultsReceived;

    // Check if THIS recording needs to be repeated
    const needsRepeat = !result.text || result.text.length < 5 || result.confidence < 0.4;

    if (needsRepeat) {
        // Show "Repeat recording" button instead of continuing
        calibrationStatus.textContent = `⚠ Low quality recording (${(result.confidence * 100).toFixed(0)}% confidence)`;
        vadStatus.textContent = 'Click "Repeat Recording" to try again, or "Continue" to proceed';

        const buttonContainer = document.querySelector('.transcription-preview');
        const oldButtons = buttonContainer.querySelectorAll('button');
        oldButtons.forEach(btn => btn.remove());

        // Add repeat button
        const repeatBtn = document.createElement('button');
        repeatBtn.textContent = '🔄 Repeat Recording';
        repeatBtn.className = 'btn btn-warning btn-large';
        repeatBtn.style.margin = '10px auto';
        repeatBtn.style.display = 'block';

        // Add continue button
        const skipBtn = document.createElement('button');
        skipBtn.textContent = 'Continue →';
        skipBtn.className = 'btn btn-secondary';
        skipBtn.style.margin = '10px auto';
        skipBtn.style.display = 'block';

        buttonContainer.appendChild(repeatBtn);
        buttonContainer.appendChild(skipBtn);

        // Repeat button - redo the same recording WITH TTS + BEEP (same as "I'm Ready")
        repeatBtn.addEventListener('click', async () => {
            repeatBtn.remove();
            skipBtn.remove();

            // Remove the last bad recording from the list
            allCalibrationRecordings.pop();
            calibrationResults.pop();
            calibrationResultsReceived--;

            // Get the sentence to repeat from lastRecordingData
            if (!lastRecordingData || !lastRecordingData.sentence) {
                console.error('No lastRecordingData available for repeat');
                if (window.currentCalibrationResolve) {
                    window.currentCalibrationResolve();
                }
                return;
            }

            const sentence = lastRecordingData.sentence;

            // REPLAY THE FULL FLOW: TTS → Beep → Record
            calibrationStatus.textContent = '🔊 Listen again to the correct pronunciation...';
            vadStatus.textContent = '👂 Pay attention - recording will start after this';

            await playTTSPreview(sentence, currentLanguage);
            await playStartBeep();

            calibrationStatus.textContent = `🎙️ Recording NOW! Read the sentence clearly...`;
            vadStatus.textContent = `📢 RECORDING - Speak clearly (will auto-stop after silence)`;

            // Call resolve to continue the loop (it will repeat the same sentence/rep)
            if (window.currentCalibrationResolve) {
                window.currentCalibrationResolve();
            }
        }, { once: true });

        // Skip button - continue to next recording
        skipBtn.addEventListener('click', () => {
            repeatBtn.remove();
            skipBtn.remove();

            if (window.currentCalibrationResolve) {
                window.currentCalibrationResolve();
            }
        }, { once: true });

    } else {
        // Good recording, continue automatically
        calibrationStatus.textContent = `✓ Recording ${result.recordingNumber} verified (${(result.confidence * 100).toFixed(0)}% confidence)`;
        vadStatus.textContent = `✓ ${remainingRecordings} recordings remaining`;

        // Continue to next recording
        if (window.currentCalibrationResolve) {
            setTimeout(() => {
                window.currentCalibrationResolve();
            }, 500); // Small delay to show the message
        }
    }

    // When all results are received - SHOW RETRY BUTTON ONLY AT END
    if (calibrationResultsReceived >= totalExpected) {
        const validResults = calibrationResults.filter(r => r.text && r.text.length > 5);
        const avgConfidence = validResults.length > 0
            ? validResults.reduce((sum, r) => sum + r.confidence, 0) / validResults.length
            : 0;

        console.log('✓ Calibration summary:');
        console.log(`  Valid recordings: ${validResults.length}/${totalExpected}`);
        console.log(`  Average confidence: ${(avgConfidence * 100).toFixed(1)}%`);

        calibrationStatus.textContent = `✓ Calibration complete! ${validResults.length}/${totalExpected} recordings recognized.`;
        vadStatus.textContent = `✓ Average confidence: ${(avgConfidence * 100).toFixed(1)}% - Ready for conference!`;

        // IMPORTANT: Show Continue button now that calibration is complete
        continueBtn.disabled = false;
        continueBtn.style.display = 'inline-block';
        console.log('✓ Continue button enabled - calibration complete');

        // Show retry button at the END if quality is not perfect
        if (validResults.length < totalExpected * 0.6) {
            vadStatus.textContent += ' (You can retry for better accuracy)';
            retryCalibrationBtn.style.display = 'inline-block';
            retryCalibrationBtn.disabled = false;
        }
    }
});

// Retry calibration
retryCalibrationBtn.addEventListener('click', () => {
    // Reset to step 1
    document.getElementById('step2').classList.remove('active');
    document.getElementById('step1').classList.add('active');

    // Reset all calibration data
    calibrationLevels = [];
    allCalibrationRecordings = [];
    allCalibrationLevels = [];
    calibrationResults = [];
    calibrationResultsReceived = 0;
    currentSentenceIndex = 0;
    sentenceTranscriptions = [];
    calibrationTranscript.textContent = '...';
    continueBtn.disabled = true;
    retryCalibrationBtn.disabled = true;

    // Restart calibration
    startCalibrationBtn.disabled = false;
    startCalibrationBtn.click();
});

// ============================================================================
// CALIBRATION DATA PERSISTENCE - Save and load from localStorage
// ============================================================================

// Save calibration to localStorage
function saveCalibrationData() {
    console.log('🔍 [DEBUG] saveCalibrationData() called');
    console.log('🔍 [DEBUG] currentUsername:', currentUsername);
    console.log('🔍 [DEBUG] currentLanguage:', currentLanguage);
    console.log('🔍 [DEBUG] vadConfig:', vadConfig);
    console.log('🔍 [DEBUG] calibrationResults length:', calibrationResults.length);

    // Validate that calibration is actually complete
    if (!vadConfig.threshold || vadConfig.threshold <= 0) {
        console.error('❌ [DEBUG] Cannot save - calibration not complete (no valid threshold)');
        return false;
    }

    if (!calibrationResults || calibrationResults.length === 0) {
        console.error('❌ [DEBUG] Cannot save - no calibration results');
        return false;
    }

    try {
        const calibrationData = {
            username: currentUsername,
            language: currentLanguage,
            timestamp: Date.now(),
            vadConfig: {
                threshold: vadConfig.threshold,
                noiseFloor: vadConfig.noiseFloor,
                avgSpeechLevel: vadConfig.avgSpeechLevel,
                peakLevel: vadConfig.peakLevel
            },
            results: calibrationResults
        };

        const key = `calibration_${currentUsername}_${currentLanguage}`;
        console.log('🔍 [DEBUG] Storage key:', key);
        console.log('🔍 [DEBUG] Data to save:', calibrationData);

        localStorage.setItem(key, JSON.stringify(calibrationData));

        // Verify it was saved
        const savedData = localStorage.getItem(key);
        console.log('🔍 [DEBUG] Verification - data retrieved from localStorage:', savedData ? 'SUCCESS' : 'FAILED');

        console.log(`✓ Calibration data saved for ${currentUsername} (${currentLanguage})`);
        return true;
    } catch (error) {
        console.error('❌ [DEBUG] Failed to save calibration:', error);
        console.error('❌ [DEBUG] Error details:', error.name, error.message);
        return false;
    }
}

// Load calibration from localStorage
function loadCalibrationData(username, language) {
    console.log('🔍 [DEBUG] loadCalibrationData() called');
    console.log('🔍 [DEBUG] username:', username, 'language:', language);

    try {
        const key = `calibration_${username}_${language}`;
        console.log('🔍 [DEBUG] Looking for key:', key);

        const data = localStorage.getItem(key);
        console.log('🔍 [DEBUG] Data found:', data ? 'YES' : 'NO');

        if (!data) {
            console.log('🔍 [DEBUG] No calibration data found in localStorage');
            return null;
        }

        const calibrationData = JSON.parse(data);
        console.log('🔍 [DEBUG] Parsed calibration data:', calibrationData);

        // Check if data is not too old (7 days)
        const age = Date.now() - calibrationData.timestamp;
        const maxAge = 7 * 24 * 60 * 60 * 1000; // 7 days
        console.log('🔍 [DEBUG] Data age:', Math.round(age / (1000 * 60 * 60)), 'hours');

        if (age > maxAge) {
            console.log('⚠ [DEBUG] Calibration data too old, removing');
            localStorage.removeItem(key);
            return null;
        }

        console.log('✓ [DEBUG] Calibration data loaded successfully');
        return calibrationData;
    } catch (error) {
        console.error('❌ [DEBUG] Failed to load calibration:', error);
        return null;
    }
}

// Apply loaded calibration data
function applyCalibrationData(data) {
    vadConfig.threshold = data.vadConfig.threshold;
    vadConfig.noiseFloor = data.vadConfig.noiseFloor;
    vadConfig.avgSpeechLevel = data.vadConfig.avgSpeechLevel;
    vadConfig.peakLevel = data.vadConfig.peakLevel;

    calibrationResults = data.results || [];

    console.log('✓ Applied saved calibration:', vadConfig);
}

// Check for existing calibration on page load
function checkExistingCalibration(username, language) {
    console.log('🔍 [DEBUG] checkExistingCalibration() called');
    console.log('🔍 [DEBUG] username:', username, 'language:', language);

    const data = loadCalibrationData(username, language);

    if (!data) {
        console.log('🔍 [DEBUG] No existing calibration found');
        return false;
    }

    console.log('✓ [DEBUG] Existing calibration found!');

    const age = Date.now() - data.timestamp;
    const hours = Math.floor(age / (1000 * 60 * 60));
    const days = Math.floor(hours / 24);

    let ageText = days > 0 ? `${days} day${days > 1 ? 's' : ''} ago` :
                  hours > 0 ? `${hours} hour${hours > 1 ? 's' : ''} ago` :
                  'recently';

    console.log('🔍 [DEBUG] Calibration age:', ageText);

    // Validate that the calibration data has actual values
    if (!data.vadConfig.threshold || data.vadConfig.threshold <= 0) {
        console.log('⚠ [DEBUG] Invalid calibration data (no threshold), ignoring');
        localStorage.removeItem(`calibration_${username}_${language}`);
        return false;
    }

    // Also validate noiseFloor and avgSpeechLevel exist
    if (data.vadConfig.noiseFloor === null || data.vadConfig.noiseFloor === undefined ||
        data.vadConfig.avgSpeechLevel === null || data.vadConfig.avgSpeechLevel === undefined) {
        console.log('⚠ [DEBUG] Invalid calibration data (missing noiseFloor or avgSpeechLevel), ignoring');
        localStorage.removeItem(`calibration_${username}_${language}`);
        return false;
    }

    // Show prompt to user
    const shouldUse = confirm(
        `Previous calibration found (${ageText}):\n\n` +
        `Threshold: ${data.vadConfig.threshold.toFixed(1)}\n` +
        `Noise Floor: ${data.vadConfig.noiseFloor.toFixed(1)}\n` +
        `Avg Speech: ${data.vadConfig.avgSpeechLevel.toFixed(1)}\n\n` +
        `Would you like to use this calibration instead of recalibrating?`
    );

    console.log('🔍 [DEBUG] User choice:', shouldUse ? 'USE EXISTING' : 'RECALIBRATE');

    if (shouldUse) {
        applyCalibrationData(data);
        return true;
    }

    return false;
}

// Continue to conference after calibration
continueBtn.addEventListener('click', async () => {
    console.log('🔍 [DEBUG] Continue button clicked!');

    // Save calibration data
    saveCalibrationData();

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
