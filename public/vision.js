// 让角色"看见"你：用摄像头判断脸在哪、是不是在笑、比了什么手势、人在不在。
//
// 隐私规则（改这个文件时必须守住）：
//   1. 默认关闭，用户自己打开；关掉立刻释放摄像头。
//   2. 画面只在这个页面的内存里用来识别，不上传、不保存、不录像，也不发给本机服务。
//   3. 识别组件和模型都从本机加载（/vendor/mediapipe、/models），运行时不联网。
//   4. 对外只给出几个数字和标签：位置、是否在笑、手势名、在不在。不做身份识别，不保存人脸特征。
//   5. 把这些标签告诉对话模型是另一个开关（见 app.js），也默认关闭，发的只有文字标签。
//
// 对外：window.vision = { start(), stop(), running, onChange(fn) }
// 识别结果写到 window.voice.attention（视线）、window.voice.mirrorEmotion（跟着笑）、window.voice.actions（回应手势）
import { FilesetResolver, FaceLandmarker, GestureRecognizer } from "/vendor/mediapipe/vision_bundle.mjs";

const INTERVAL_MS = 100; // 每秒识别约 10 次，够用也不占太多电脑
let stream = null, video = null, timer = null, face = null, hands = null, loading = null;
const listeners = new Set();
const state = { present: false, smiling: false, gesture: null, hand: null }; // hand：此刻认出的手型（Closed_Fist / Open_Palm / Victory…），没有就是空
let lastSeen = 0, absentSince = performance.now(), smileScore = 0;
let gestureName = null, gestureSince = 0;
const lastReact = {}; // 每种手势上次回应的时间，避免连续触发

const emit = (event) => { for (const fn of listeners) fn({ ...state }, event); };

async function loadModels() {
  loading ??= (async () => {
    const files = await FilesetResolver.forVisionTasks("/vendor/mediapipe/wasm");
    const make = async (Cls, opts) => {
      // 优先用显卡，不行就退回处理器
      try { return await Cls.createFromOptions(files, { ...opts, baseOptions: { ...opts.baseOptions, delegate: "GPU" } }); }
      catch { return await Cls.createFromOptions(files, { ...opts, baseOptions: { ...opts.baseOptions, delegate: "CPU" } }); }
    };
    face = await make(FaceLandmarker, { baseOptions: { modelAssetPath: "/models/face_landmarker.task" }, runningMode: "VIDEO", numFaces: 1, outputFaceBlendshapes: true });
    hands = await make(GestureRecognizer, { baseOptions: { modelAssetPath: "/models/gesture_recognizer.task" }, runningMode: "VIDEO", numHands: 1 });
  })();
  return loading;
}

// 手势 → 角色的回应（动作标记）。只回应明确、友好的几种。
const GESTURE_ACTION = { Open_Palm: "wave", Thumb_Up: "nod", Victory: "wink", ILoveYou: "cheer" };
const GESTURE_LABEL = { Open_Palm: "wave", Thumb_Up: "thumbs_up", Victory: "victory", ILoveYou: "heart" };

function step() {
  if (!video || video.readyState < 2) return;
  const now = performance.now();
  let f = null, g = null;
  try { f = face.detectForVideo(video, now); g = hands.recognizeForVideo(video, now); } catch { return; }
  const v = window.voice;

  // ---- 脸：位置、在不在、是不是在笑 ----
  const lm = f?.faceLandmarks?.[0];
  if (lm) {
    const nose = lm[1];
    // 摄像头画面没有镜像：你往自己的右边挪，在画面里是往左。角色要看向你实际所在的一侧
    v.attention = { x: Math.max(-1, Math.min(1, (0.5 - nose.x) * 2.2)), y: Math.max(-1, Math.min(1, (0.5 - nose.y) * 2.2)) };
    const shapes = Object.fromEntries((f.faceBlendshapes?.[0]?.categories ?? []).map((c) => [c.categoryName, c.score]));
    const smile = ((shapes.mouthSmileLeft ?? 0) + (shapes.mouthSmileRight ?? 0)) / 2;
    smileScore += (smile - smileScore) * 0.3; // 平滑一下，避免一闪一闪
    lastSeen = now;
    if (!state.present) {
      state.present = true;
      const away = now - absentSince;
      // 离开超过 8 秒再回来：抬头打个招呼
      if (away > 8000) { v.actions.push("wave"); v.mirrorEmotion = "happy"; setTimeout(() => { if (!state.smiling) v.mirrorEmotion = null; }, 3000); emit("returned"); }
      else emit("present");
    }
    // 进入和退出用不同的门槛，避免在边界上来回跳
    const smiling = state.smiling ? smileScore > 0.3 : smileScore > 0.5;
    if (smiling !== state.smiling) { state.smiling = smiling; v.mirrorEmotion = smiling ? "happy" : null; emit(smiling ? "smiling" : "calm"); }
  } else if (state.present && now - lastSeen > 1500) {
    state.present = false; state.smiling = false; absentSince = now;
    v.attention = null; v.mirrorEmotion = null;
    emit("absent");
  }

  // ---- 手势：同一个手势保持 0.4 秒才算，回应后 5 秒内不重复 ----
  const top = g?.gestures?.[0]?.[0];
  state.hand = top && top.score > 0.5 && top.categoryName !== "None" ? top.categoryName : null;
  if (v.gameOn) { gestureName = null; return; } // 正在玩游戏：手势是出拳，不是打招呼
  const name = top && top.score > 0.6 && GESTURE_ACTION[top.categoryName] ? top.categoryName : null;
  if (name !== gestureName) { gestureName = name; gestureSince = now; }
  if (name && now - gestureSince > 400 && now - (lastReact[name] ?? 0) > 5000) {
    lastReact[name] = now;
    state.gesture = GESTURE_LABEL[name];
    v.actions.push(GESTURE_ACTION[name]);
    if (name !== "Open_Palm") { v.mirrorEmotion = "happy"; setTimeout(() => { if (!state.smiling) v.mirrorEmotion = null; }, 2500); }
    emit(GESTURE_LABEL[name]);
    state.gesture = null;
  }
}

async function start() {
  if (stream) return;
  // 先要到摄像头再加载模型：用户拒绝授权就什么都不加载
  stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: "user" }, audio: false });
  try {
    await loadModels();
    video = document.createElement("video"); // 不放进页面：画面不显示、不保存，只用来识别
    video.muted = true; video.playsInline = true; video.srcObject = stream;
    await video.play();
    absentSince = performance.now();
    timer = setInterval(step, INTERVAL_MS);
    emit("started");
  } catch (e) {
    stop();
    throw e;
  }
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  for (const t of stream?.getTracks() ?? []) t.stop(); // 释放摄像头，指示灯会灭
  stream = null;
  if (video) { video.srcObject = null; video = null; }
  state.present = false; state.smiling = false;
  if (window.voice) { window.voice.attention = null; window.voice.mirrorEmotion = null; }
  emit("stopped");
}

window.vision = {
  start, stop,
  get running() { return Boolean(stream); },
  get state() { return { ...state }; },
  onChange(fn) { listeners.add(fn); },
};
window.dispatchEvent(new Event("vision-ready"));
