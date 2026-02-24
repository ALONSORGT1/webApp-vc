import {
  FilesetResolver,
  HandLandmarker,
  DrawingUtils
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/+esm";

const UI = {
  video: document.getElementById("video"),
  overlay: document.getElementById("overlay"),
  btnToggle: document.getElementById("btnToggle"),
  statusDot: document.getElementById("statusDot"),
  statusText: document.getElementById("statusText"),
  modeText: document.getElementById("modeText"),
  commandArea: document.getElementById("commandArea"),
  fpsBadge: document.getElementById("fpsBadge"),
};

const CFG = {
  SUSPEND_AFTER_MS: 4500,        // aumentado para más tolerancia
  WAKE_MOTION_THRESHOLD: 10,      // reducido para ser más sensible
  WAKE_CONFIRM_FRAMES: 3,         // frames consecutivos para confirmar wake
  WAKE_HAND_CHECK_MS: 200,        // cada cuánto revisar mano en suspendido
  SWIPE_WINDOW_MS: 750,
  SWIPE_MIN_NORM: 0.08,
  CIRCLE_BUFFER: 18,
  COMMAND_COOLDOWN_MS: 700,
};

let running = false;
let mode = "SUSPENDED"; // LISTENING | SUSPENDED
let handLandmarker = null;
let drawingUtils = null;

let lastValidCommandAt = 0;
let lastAnyHandAt = 0;
let lastMotionAt = 0;
let lastCommandName = "";

let lastFrameTime = performance.now();
let fpsSmooth = 0;

// 2) Nuevas variables para wake-up robusto
let wakeHits = 0;
let lastWakeHandCheck = 0;

// Motion detection buffers
let motionCanvas = document.createElement("canvas");
let motionCtx = motionCanvas.getContext("2d", { willReadFrequently: true });
let prevSmall = null;

// Dynamic gesture buffers
let swipeTrack = []; // {t,x,y,indexUp}
let indexTrail = []; // [{x,y,fist}]

// 1) Función de timestamp basada en video (recomendada por MediaPipe)
function mpNowMs() {
  // Timestamp estable y monotónico basado en el video (lo recomienda MediaPipe para VIDEO mode)
  return Math.round((UI.video.currentTime || 0) * 1000);
}

// 1) Funciones helper
function resetGestureBuffers() {
  swipeTrack = [];
  indexTrail = [];
  wakeHits = 0;
  // resetea motion para que no compare con frame viejo
  prevSmall = null;
}

// C) warmUpDetector actualizado
function warmUpDetector() {
  if (!handLandmarker) return;
  const t = mpNowMs();
  handLandmarker.detectForVideo(UI.video, t);
  handLandmarker.detectForVideo(UI.video, t + 16); // ~1 frame
}

function setMode(nextMode) {
  mode = nextMode;
  UI.modeText.textContent = mode;

  UI.statusDot.classList.remove("listening", "suspended", "stopped");
  if (mode === "LISTENING") {
    UI.statusDot.classList.add("listening");
    UI.statusText.textContent = "ESCUCHANDO";
    // ✅ si estaba mostrando suspendido, vuelve a normal
    if (UI.commandArea.textContent.includes("Suspendido")) {
      renderWaiting("Listo. Muestra un gesto...");
    }
  } else {
    UI.statusDot.classList.add("suspended");
    UI.statusText.textContent = "SUSPENDIDO";
  }
}

function renderCommand(name, icon = "bi-check2-circle") {
  if (!name) return;
  UI.commandArea.className = "command-executed d-flex align-items-center";
  UI.commandArea.innerHTML = `
    <i class="bi ${icon}"></i>
    <div>
      <div class="small opacity-75">Orden detectada</div>
      <div class="command-name">${name}</div>
    </div>
  `;
}

function renderWaiting(msg = "Esperando una orden por gesto...") {
  UI.commandArea.className = "command-waiting";
  UI.commandArea.innerHTML = `<i class="bi bi-hourglass-split me-2"></i>${msg}`;
}

// 4) Cooldown mejorado - no bloquea justo después de despertar
function isCooldown() {
  const now = performance.now();
  // si pasó poco desde que despertó, no bloquees
  if (now - lastValidCommandAt < 250) return false;
  return now - lastValidCommandAt < CFG.COMMAND_COOLDOWN_MS;
}

/**
 * Fetch del modelo (cumple tu requisito Async/Await/Fetch)
 * Descarga el .task como Blob y lo pasamos como URL local.
 */
async function loadHandModelWithFetch() {
  const modelURL =
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task";

  const res = await fetch(modelURL);
  if (!res.ok) throw new Error("No se pudo descargar el modelo HandLandmarker");
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

async function initMediaPipe() {
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm"
  );

  const modelBlobURL = await loadHandModelWithFetch();

  handLandmarker = await HandLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: modelBlobURL,
      delegate: "CPU", // Cambiado a CPU para mayor estabilidad
    },
    runningMode: "VIDEO",
    numHands: 1,
  });

  drawingUtils = new DrawingUtils(UI.overlay.getContext("2d"));
}

// Función para redimensionar overlay al tamaño real del video
function resizeOverlayToVideo() {
  const rect = UI.video.getBoundingClientRect();
  UI.overlay.width = Math.round(rect.width);
  UI.overlay.height = Math.round(rect.height);
}

async function startCamera() {
  // Cámara más rápida con resolución optimizada
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: "user",
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 60 }
    },
    audio: false,
  });
  UI.video.srcObject = stream;
  await UI.video.play();

  // 6) Reintentar si el video se pausa solo
  UI.video.addEventListener("pause", async () => {
    if (!running) return;
    try {
      await UI.video.play();
    } catch (e) {
      console.warn("No se pudo reanudar video:", e);
    }
  });

  // Configurar resize del overlay
  UI.video.addEventListener("loadedmetadata", () => {
    resizeOverlayToVideo();
    window.addEventListener("resize", resizeOverlayToVideo);
  });

  // También al iniciar
  resizeOverlayToVideo();

  // motion canvas pequeño (más rápido)
  motionCanvas.width = 96;
  motionCanvas.height = 54;

  prevSmall = null;

  // Eventos de video para debug
  UI.video.onpause = () => console.warn("Video pausado");
  UI.video.onended = () => console.warn("Video terminado");
  UI.video.onerror = (e) => console.error("Error video", e);
}

function stopCamera() {
  const stream = UI.video.srcObject;
  if (stream) stream.getTracks().forEach(t => t.stop());
  UI.video.srcObject = null;
  
  // Limpiar event listener de resize
  window.removeEventListener("resize", resizeOverlayToVideo);
}

function avgMotionScore() {
  // Downscale frame -> getImageData -> diff con prevSmall
  motionCtx.drawImage(UI.video, 0, 0, motionCanvas.width, motionCanvas.height);
  const img = motionCtx.getImageData(0, 0, motionCanvas.width, motionCanvas.height);

  if (!prevSmall) {
    prevSmall = img;
    return 0;
  }

  let sum = 0;
  // usa solo canal R (suficiente para detectar movimiento)
  for (let i = 0; i < img.data.length; i += 4) {
    sum += Math.abs(img.data[i] - prevSmall.data[i]);
  }

  prevSmall = img;
  const pixels = motionCanvas.width * motionCanvas.height;
  return sum / pixels; // promedio
}

function updateFPS(now) {
  const dt = now - lastFrameTime;
  lastFrameTime = now;
  const fps = dt > 0 ? 1000 / dt : 0;
  fpsSmooth = fpsSmooth ? (fpsSmooth * 0.9 + fps * 0.1) : fps;
  UI.fpsBadge.textContent = `FPS: ${fpsSmooth.toFixed(0)}`;
}

/** Helpers landmarks */
function lmToPoint(lm) {
  return { x: lm.x, y: lm.y, z: lm.z ?? 0 };
}

// fingerStates con MCP para mayor precisión
function fingerStates(landmarks) {
  const wrist = landmarks[0];

  // Thumb
  const thumbTip = landmarks[4], thumbIP = landmarks[3], thumbMCP = landmarks[2];

  // Index
  const indexTip = landmarks[8], indexPIP = landmarks[6], indexMCP = landmarks[5];
  // Middle
  const middleTip = landmarks[12], middlePIP = landmarks[10], middleMCP = landmarks[9];
  // Ring
  const ringTip = landmarks[16], ringPIP = landmarks[14], ringMCP = landmarks[13];
  // Pinky
  const pinkyTip = landmarks[20], pinkyPIP = landmarks[18], pinkyMCP = landmarks[17];

  // Margen (más amigable para cámara frontal)
  const MARGIN_Y = 0.02;

  // ✅ Dedo extendido si TIP está claramente arriba de PIP y también arriba de MCP
  const isUp = (tip, pip, mcp) =>
    (pip.y - tip.y) > MARGIN_Y && (mcp.y - tip.y) > MARGIN_Y;

  const indexUp  = isUp(indexTip, indexPIP, indexMCP);
  const middleUp = isUp(middleTip, middlePIP, middleMCP);
  const ringUp   = isUp(ringTip, ringPIP, ringMCP);
  const pinkyUp  = isUp(pinkyTip, pinkyPIP, pinkyMCP);

  // Pulgar afuera (robusto)
  const dist = (a,b)=>Math.hypot(a.x-b.x, a.y-b.y);
  const thumbOut = dist(thumbTip, thumbMCP) > dist(thumbIP, thumbMCP) + 0.015;

  // Pulgar arriba/abajo con margen moderado
  const THUMB_Y_MARGIN = 0.05;
  const thumbUp = (wrist.y - thumbTip.y) > THUMB_Y_MARGIN;
  const thumbDown = (thumbTip.y - wrist.y) > THUMB_Y_MARGIN;

  return { thumbOut, thumbUp, thumbDown, indexUp, middleUp, ringUp, pinkyUp };
}

// Funciones auxiliares para gestos específicos
function countFingersUp(f) {
  return (f.indexUp?1:0) + (f.middleUp?1:0) + (f.ringUp?1:0) + (f.pinkyUp?1:0);
}

// Shaka = pulgar + meñique, otros abajo
function isShaka(f) {
  return f.thumbOut && f.pinkyUp && !f.indexUp && !f.middleUp && !f.ringUp;
}

// Peace = índice + medio, otros abajo (pulgar no importa mucho)
function isPeace(f) {
  return f.indexUp && f.middleUp && !f.ringUp && !f.pinkyUp;
}

// classifyStaticGesture con reglas mejoradas
function classifyStaticGesture(landmarks) {
  const f = fingerStates(landmarks);

  // thumbOnly “real”: pulgar afuera y nada de dedos levantados
  const thumbOnly = f.thumbOut && !f.indexUp && !f.middleUp && !f.ringUp && !f.pinkyUp;

  // extra: si el índice está muy extendido hacia adelante, no permitas avanzar/retroceder
  const indexForwardHint = (landmarks[8].x - landmarks[5].x) > 0.08 || (landmarks[5].x - landmarks[8].x) > 0.08;

  if (thumbOnly && f.thumbUp && !indexForwardHint) return "AVANZAR";
  if (thumbOnly && f.thumbDown && !indexForwardHint) return "RETROCEDER";

  const openPalm = f.indexUp && f.middleUp && f.ringUp && f.pinkyUp;
  if (openPalm) return "DETENER";

  // Giros continuos más confiables
  if (isShaka(f)) return "VUELTA_DERECHA";
  if (isPeace(f)) return "VUELTA_IZQUIERDA";

  return null;
}

// trackDynamics mejorado para swipe con índice y círculo con puño
function trackDynamics(landmarks) {
  const now = performance.now();

  const f = fingerStates(landmarks);
  const idx = landmarks[8];

  swipeTrack.push({ t: now, x: idx.x, y: idx.y, indexUp: f.indexUp });

  while (swipeTrack.length && now - swipeTrack[0].t > CFG.SWIPE_WINDOW_MS) swipeTrack.shift();

  // Para 360 usaremos la palma/puño
  const palm = landmarks[9];
  indexTrail.push({ x: palm.x, y: palm.y, fist: !(f.indexUp||f.middleUp||f.ringUp||f.pinkyUp) });

  while (indexTrail.length > CFG.CIRCLE_BUFFER) indexTrail.shift();
}

// detectSwipe90 mejorado (requiere índice extendido)
function detectSwipe90() {
  if (swipeTrack.length < 3) return null;

  // exige que la mayoría del track tenga indexUp=true
  const upCount = swipeTrack.reduce((acc,p)=>acc+(p.indexUp?1:0),0);
  if (upCount < Math.ceil(swipeTrack.length * 0.7)) return null;

  const a = swipeTrack[0];
  const b = swipeTrack[swipeTrack.length - 1];

  const dx = b.x - a.x;
  const dy = b.y - a.y;

  if (Math.abs(dx) > CFG.SWIPE_MIN_NORM && Math.abs(dx) > Math.abs(dy) * 1.3) {
    return dx > 0 ? "GIRO_90_DERECHA" : "GIRO_90_IZQUIERDA";
  }
  return null;
}

function polygonSignedArea(points) {
  // área firmada (shoelace); signo indica sentido de giro
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    area += (p.x * q.y - q.x * p.y);
  }
  return area / 2;
}

// detectCircle360 mejorado (requiere puño)
function detectCircle360() {
  if (indexTrail.length < CFG.CIRCLE_BUFFER) return null;

  // exige que la mayoría sea puño (fist=true)
  const fistCount = indexTrail.reduce((a,p)=>a+(p.fist?1:0),0);
  if (fistCount < Math.ceil(indexTrail.length * 0.7)) return null;

  const first = indexTrail[0];
  const last = indexTrail[indexTrail.length - 1];
  const distClose = Math.hypot(last.x - first.x, last.y - first.y);

  const xs = indexTrail.map(p => p.x);
  const ys = indexTrail.map(p => p.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);

  if (distClose < 0.09 && (spanX > 0.12 || spanY > 0.12)) {
    const area = polygonSignedArea(indexTrail);
    return area < 0 ? "GIRO_360_DERECHA" : "GIRO_360_IZQUIERDA";
  }
  return null;
}

function drawLandmarks(ctx, landmarks) {
  ctx.clearRect(0, 0, UI.overlay.width, UI.overlay.height);

  // Dibuja puntos y conexiones
  drawingUtils.drawLandmarks(landmarks, { radius: 2 });
  drawingUtils.drawConnectors(landmarks, HandLandmarker.HAND_CONNECTIONS);
}

function interpretGesture(landmarks) {
  // Debug - mostrar estado de dedos en consola
  const f = fingerStates(landmarks);
  console.log("Fingers:", f);

  // 1) Gestos estáticos
  const staticCmd = classifyStaticGesture(landmarks);
  if (staticCmd) return staticCmd;

  // 2) Gestos dinámicos
  const swipeCmd = detectSwipe90();
  if (swipeCmd) return swipeCmd;

  const circleCmd = detectCircle360();
  if (circleCmd) return circleCmd;

  return null;
}

function commandToLabel(cmd) {
  switch (cmd) {
    case "AVANZAR": return { label: "Avanzar", icon: "bi-arrow-up-circle" };
    case "RETROCEDER": return { label: "Retroceder", icon: "bi-arrow-down-circle" };
    case "DETENER": return { label: "Detener", icon: "bi-stop-circle" };
    case "VUELTA_DERECHA": return { label: "Vuelta derecha", icon: "bi-arrow-repeat" };
    case "VUELTA_IZQUIERDA": return { label: "Vuelta izquierda", icon: "bi-arrow-repeat" };
    case "GIRO_90_DERECHA": return { label: "90° derecha", icon: "bi-arrow-right-square" };
    case "GIRO_90_IZQUIERDA": return { label: "90° izquierda", icon: "bi-arrow-left-square" };
    case "GIRO_360_DERECHA": return { label: "360° derecha", icon: "bi-arrow-clockwise" };
    case "GIRO_360_IZQUIERDA": return { label: "360° izquierda", icon: "bi-arrow-counterclockwise" };
    default: return { label: "Orden no reconocida", icon: "bi-x-circle" };
  }
}

function onNoRecognized() {
  const { label, icon } = commandToLabel("UNKNOWN");
  renderCommand(label, icon);
}

async function loop() {
  if (!running) return;

  const now = performance.now();
  updateFPS(now);

  // 1) Wake-up robusto: motion + detección rápida de mano
  const motion = avgMotionScore();

  if (mode === "SUSPENDED") {
    const motionHit = motion > CFG.WAKE_MOTION_THRESHOLD;

    // Confirma motion en varios frames seguidos (histéresis)
    wakeHits = motionHit ? (wakeHits + 1) : Math.max(0, wakeHits - 1);

    // Cada X ms, checa si hay mano (aunque sea suspendido)
    let handHit = false;
    if (handLandmarker && (now - lastWakeHandCheck > CFG.WAKE_HAND_CHECK_MS)) {
      lastWakeHandCheck = now;
      // A) detectForVideo con mpNowMs
      const r = handLandmarker.detectForVideo(UI.video, mpNowMs());
      handHit = !!(r.landmarks && r.landmarks.length > 0);
    }

    // 3) Wake-up con reset y warm-up + confirmación de mano real
    if (wakeHits >= CFG.WAKE_CONFIRM_FRAMES || handHit) {
      setMode("LISTENING");

      resetGestureBuffers();
      warmUpDetector();

      // ✅ Forzar un primer detect para "enganchar" y marcar mano reciente
      const first = handLandmarker.detectForVideo(UI.video, mpNowMs());
      if (first.landmarks && first.landmarks.length > 0) {
        lastAnyHandAt = performance.now(); // ya hay mano, no te vuelves a dormir
      }

      lastValidCommandAt = performance.now();
      lastCommandName = "";

      renderWaiting("Despertó. Reconociendo gestos...");
    }
  }

  // 2) Si está escuchando, reconoce manos
  if (mode === "LISTENING" && handLandmarker) {
    // B) detectForVideo con mpNowMs
    const results = handLandmarker.detectForVideo(UI.video, mpNowMs());
    const ctx = UI.overlay.getContext("2d");

    // 3) Si ya despertó pero en 1.2s no detecta mano, muestra estado normal
    if (UI.commandArea.textContent.includes("Despertó") && (now - lastValidCommandAt) > 1200) {
      renderWaiting("Listo. Muestra un gesto...");
    }

    if (results.landmarks && results.landmarks.length > 0) {
      lastAnyHandAt = now;
      const landmarks = results.landmarks[0];

      drawLandmarks(ctx, landmarks);
      trackDynamics(landmarks);

      const cmd = interpretGesture(landmarks);

      if (cmd && !isCooldown()) {
        lastValidCommandAt = now;
        lastCommandName = cmd;
        const { label, icon } = commandToLabel(cmd);
        renderCommand(label, icon);
      } else if (!cmd) {
        // mano detectada pero nada coincide
        if (now - lastValidCommandAt > 900 && now - lastAnyHandAt < 250) {
          onNoRecognized();
        }
      }
    } else {
      // No hay mano: limpia overlay
      ctx.clearRect(0, 0, UI.overlay.width, UI.overlay.height);
      // resetea buffers dinámicos
      swipeTrack = [];
      indexTrail = [];
    }

    // 5) No suspender si hay mano reciente
    const recentlySawHand = (now - lastAnyHandAt) < 700;
    if (!recentlySawHand && (now - lastValidCommandAt > CFG.SUSPEND_AFTER_MS)) {
      setMode("SUSPENDED");
      wakeHits = 0;
      // 5) Limpia overlay para que no se vea "congelado"
      const ctx = UI.overlay.getContext("2d");
      ctx.clearRect(0, 0, UI.overlay.width, UI.overlay.height);
      renderWaiting("Suspendido por inactividad. Muévete o muestra la mano para despertar.");
    }
  }

  requestAnimationFrame(loop);
}

async function start() {
  running = true;
  UI.btnToggle.innerHTML = `<i class="bi bi-stop me-1"></i>Detener`;
  UI.btnToggle.classList.remove("btn-outline-light");
  UI.btnToggle.classList.add("btn-light");

  renderWaiting("Iniciando cámara y modelo...");
  setMode("SUSPENDED");

  await startCamera();
  await initMediaPipe();

  // Al iniciar, empezamos escuchando unos segundos
  lastValidCommandAt = performance.now();
  setMode("LISTENING");
  renderWaiting("Listo. Muestra un gesto...");

  requestAnimationFrame(loop);
}

function stop() {
  running = false;
  UI.btnToggle.innerHTML = `<i class="bi bi-camera-video me-1"></i>Iniciar`;
  UI.btnToggle.classList.add("btn-outline-light");
  UI.btnToggle.classList.remove("btn-light");

  stopCamera();
  const ctx = UI.overlay.getContext("2d");
  ctx.clearRect(0, 0, UI.overlay.width, UI.overlay.height);

  swipeTrack = [];
  indexTrail = [];
  prevSmall = null;
  wakeHits = 0;

  setMode("SUSPENDED");
  renderWaiting("Detenido.");
}

UI.btnToggle.addEventListener("click", async () => {
  try {
    if (!running) await start();
    else stop();
  } catch (err) {
    console.error(err);
    setMode("SUSPENDED");
    renderWaiting("Error: no se pudo iniciar cámara/modelo. Revisa permisos.");
  }
});