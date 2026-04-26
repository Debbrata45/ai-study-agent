// --- Configuration ---
const ROBOFLOW_API_KEY = "lAcOz9PVeKyuhcUSc0tj";
const ROBOFLOW_PROJECT = "study_agent";
const ROBOFLOW_VERSION = "3";
// Force the API to return any prediction with >5% confidence so we don't miss weak detections
const ROBOFLOW_URL = `https://detect.roboflow.com/${ROBOFLOW_PROJECT}/${ROBOFLOW_VERSION}?api_key=${ROBOFLOW_API_KEY}&confidence=5`;
const DETECTION_THRESHOLD = 0.15; // Lowered to 15% confidence required
const INFERENCE_INTERVAL_MS = 1000; // Check every 1 second

// --- State ---
let isMonitoring = false;
let studyStartTime = null;
let totalStudyTimeSeconds = 0;
let focusScore = 100;
let studyTimer = null;
let inferenceTimer = null;

let alerts = {
    phone: 0,
    sleep: 0
};

// --- DOM Elements ---
const pages = {
    monitor: document.getElementById('monitor-page'),
    dashboard: document.getElementById('dashboard-page')
};

const navBtns = {
    toDashboard: document.getElementById('nav-to-dashboard'),
    toMonitor: document.getElementById('nav-to-monitor')
};

const camBtns = {
    start: document.getElementById('start-camera'),
    stop: document.getElementById('stop-camera')
};

const videoEl = document.getElementById('webcam');
const canvasEl = document.getElementById('capture-canvas');
const overlayEl = document.getElementById('video-overlay');
const ctx = canvasEl.getContext('2d');

const statusDisplay = {
    score: document.getElementById('focus-score-value'),
    badge: document.getElementById('current-status')
};

const dashDisplay = {
    time: document.getElementById('total-time'),
    avgFocus: document.getElementById('avg-focus'),
    totalAlerts: document.getElementById('total-alerts'),
    phone: document.getElementById('phone-alerts'),
    sleep: document.getElementById('sleep-alerts')
};

const debugOutput = document.getElementById('debug-output');

// --- Audio Context for Beep ---
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

function playBeep() {
    if (audioCtx.state === 'suspended') {
        audioCtx.resume();
    }
    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, audioCtx.currentTime); // A5 note
    
    gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.5);
    
    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    
    oscillator.start();
    oscillator.stop(audioCtx.currentTime + 0.5);
}

// --- Navigation ---
function switchPage(pageId) {
    Object.values(pages).forEach(p => p.classList.remove('active'));
    pages[pageId].classList.add('active');
    updateDashboard();
}

navBtns.toDashboard.addEventListener('click', () => switchPage('dashboard'));
navBtns.toMonitor.addEventListener('click', () => switchPage('monitor'));

// --- Camera Handling ---
async function startCamera() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
        videoEl.srcObject = stream;
        
        videoEl.onloadedmetadata = () => {
            // Downscale to max 640px to ensure fast & reliable network uploads
            const maxDim = 640;
            const ratio = videoEl.videoWidth / videoEl.videoHeight;
            if (ratio > 1) {
                canvasEl.width = maxDim;
                canvasEl.height = Math.round(maxDim / ratio);
            } else {
                canvasEl.height = maxDim;
                canvasEl.width = Math.round(maxDim * ratio);
            }
        };
        
        isMonitoring = true;
        overlayEl.style.opacity = '0';
        setTimeout(() => overlayEl.classList.add('hidden'), 300);
        
        camBtns.start.classList.add('hidden');
        camBtns.stop.classList.remove('hidden');
        
        startTimers();
        setStatus('Focused', 'good');
    } catch (err) {
        console.error("Error accessing webcam:", err);
        alert("Could not access the webcam. Please ensure permissions are granted.");
    }
}

function stopCamera() {
    if (videoEl.srcObject) {
        videoEl.srcObject.getTracks().forEach(track => track.stop());
    }
    isMonitoring = false;
    overlayEl.classList.remove('hidden');
    setTimeout(() => {
        overlayEl.style.opacity = '1';
        overlayEl.innerHTML = '<p>Camera is Off</p>';
    }, 10);
    
    camBtns.stop.classList.add('hidden');
    camBtns.start.classList.remove('hidden');
    
    stopTimers();
    setStatus('Paused', 'good');
}

camBtns.start.addEventListener('click', startCamera);
camBtns.stop.addEventListener('click', stopCamera);

// --- State Updates ---
function startTimers() {
    if (!studyStartTime) studyStartTime = Date.now();
    
    // Update study time every second
    studyTimer = setInterval(() => {
        totalStudyTimeSeconds++;
        // Slowly regenerate focus score if focused
        if (focusScore < 100) {
            focusScore = Math.min(100, focusScore + 0.5); // Regain 0.5% per second focused
            updateScoreDisplay();
        }
    }, 1000);

    // Run Inference
    inferenceTimer = setInterval(runInference, INFERENCE_INTERVAL_MS);
}

function stopTimers() {
    clearInterval(studyTimer);
    clearInterval(inferenceTimer);
}

function setStatus(text, type) {
    statusDisplay.badge.textContent = text;
    if (type === 'bad') {
        statusDisplay.badge.className = 'status-badge status-bad';
    } else {
        statusDisplay.badge.className = 'status-badge status-good';
    }
}

function updateScoreDisplay() {
    statusDisplay.score.textContent = Math.round(focusScore);
}

function handleAlert(type) {
    playBeep();
    alerts[type]++;
    focusScore = Math.max(0, focusScore - 5); // Lose 5% per distraction tick
    updateScoreDisplay();
    
    const displayNames = { phone: 'Phone Usage', sleep: 'Sleeping' };
    setStatus(`${displayNames[type]} Detected!`, 'bad');
    
    // Reset status to focused after 2 seconds if no new alerts
    setTimeout(() => {
        if (statusDisplay.badge.textContent.includes(displayNames[type])) {
            setStatus('Focused', 'good');
        }
    }, 2000);
}

// --- Roboflow Inference ---
async function runInference() {
    if (!isMonitoring || !videoEl.videoWidth) return;

    // 1. Draw current video frame to canvas
    ctx.drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);
    
    // 2. Get base64 representation of the frame
    const base64Image = canvasEl.toDataURL("image/jpeg", 0.8).split(',')[1];
    
    try {
        // 3. Send to Roboflow API
        const response = await fetch(ROBOFLOW_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body: base64Image
        });

        if (!response.ok) throw new Error("API Request Failed");
        
        const data = await response.json();
        processPredictions(data.predictions);
    } catch (error) {
        console.error("Inference Error:", error);
    }
}

function processPredictions(predictions) {
    if (!predictions || predictions.length === 0) {
        if (debugOutput) debugOutput.textContent = "No objects detected";
        return;
    }
    
    if (debugOutput) {
        const predStrings = predictions.map(p => `${p.class} (${(p.confidence*100).toFixed(0)}%)`);
        debugOutput.textContent = predStrings.join(', ');
    }
    
    let distracted = false;

    // Check if any predictions pass the threshold and match our target classes
    predictions.forEach(pred => {
        if (pred.confidence >= DETECTION_THRESHOLD) {
            const cls = pred.class.toLowerCase();
            
            // Check for Mobile Phone
            if (cls.includes('phone') || cls.includes('mobile')) {
                handleAlert('phone');
                distracted = true;
            } 
            // Check for closed_eyes
            else if (cls.includes('closed') || cls === 'closed_eyes') {
                handleAlert('sleep');
                distracted = true;
            }
            // Ignore open_eyes as it indicates focus
        }
    });
}

// --- Dashboard Logic ---
function updateDashboard() {
    // Format Time
    const mins = Math.floor(totalStudyTimeSeconds / 60);
    const secs = totalStudyTimeSeconds % 60;
    dashDisplay.time.textContent = `${mins}m ${secs}s`;
    
    // Avg Focus (Just display current for now, or track average)
    dashDisplay.avgFocus.textContent = `${Math.round(focusScore)}%`;
    
    // Alerts
    const total = alerts.phone + alerts.sleep;
    dashDisplay.totalAlerts.textContent = total;
    dashDisplay.phone.textContent = alerts.phone;
    dashDisplay.sleep.textContent = alerts.sleep;
}
