// 角色渲染：加载 VRM、待机动作、眨眼、视线、口型。
// 与语音部分通过 window.voice 交换信息（见 app.js）。
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from "@pixiv/three-vrm-animation";
import { createOrb, ORB_CENTER_Y, knowsForm, addRecipe } from "./orb.js";
import { createWeather } from "./weather.js";

const stage = document.getElementById("avatar");
const hint = document.getElementById("avatar-hint");

// 桌面角色模式：画布要透明，这样角色后面就是桌面
const PET = new URLSearchParams(location.search).has("pet");
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: PET });
// 画质：在屏幕像素的基础上再放大渲染后缩小（超采样），边缘更干净。standard 1 倍、high 1.5 倍、ultra 2 倍。
const QUALITY = { standard: 1, high: 1.5, ultra: 2 };
let quality = "high";
let holoReady = false; // 粒子形态用的东西在文件后面才建好，建好之前不能碰
try { quality = localStorage.getItem("quality") || "high"; } catch {}
if (!QUALITY[quality]) quality = "high";
if (PET) quality = new URLSearchParams(location.search).get("q") || "ultra"; // 桌面角色窗口小：按两倍分辨率画，边缘更清楚
let autoScale = null; // 桌面角色自动调的渲染倍数（帧数不够时往下调）；null 表示按画质设置
function applyQuality() {
  // 总倍率封顶 4，避免在高分屏上把显卡压垮
  renderer.setPixelRatio(Math.min((window.devicePixelRatio || 1) * (autoScale ?? QUALITY[quality]), 4));
  if (typeof orb !== "undefined") orb.setPixelRatio(renderer.getPixelRatio());
  if (typeof weather !== "undefined") weather.setPixelRatio(renderer.getPixelRatio());
  if (holoReady) resizeHolo();
  resize?.();
}
renderer.setClearColor(0x000000, PET ? 0 : 1); // 纯黑：上到斜面反射的设备后，黑色就是"透明"
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 20);
scene.add(new THREE.AmbientLight(0xffffff, 1.1));
const key = new THREE.DirectionalLight(0xffffff, 1.6);
key.position.set(0.6, 1.4, 2);
scene.add(key);
const lookTarget = new THREE.Object3D();
camera.add(lookTarget);
scene.add(camera);

// 粒子角色：没有人形模型，是一团光点（orb.js）。角色包的 manifest 里 "model": "particles" 时用它
// 粒子数跟画质档位走（页面打开时定，换档位要重新加载页面）。手机显示页没有画质选单，用最少的一档
// 桌面角色用最多的粒子：窗口小，显卡带得动；鲲在整个桌面上游的时候才不会显得稀
const ORB_N = Number(new URLSearchParams(location.search).get("n")) || 0; // 调试用：指定粒子数
const ORB_COUNT = ORB_N ? ORB_N : PET ? 60000 : document.getElementById("quality") ? ({ standard: 20000, high: 50000, ultra: 100000 }[quality] ?? 50000) : 20000;
const orb = createOrb(THREE, ORB_COUNT);
// 视角跟随：把屏幕当成一扇窗。知道观众的头在哪（摄像头）就按那个位置去看，前后的粒子会错开移动，
// 这是不用任何特殊硬件就能得到的最强的立体感。没开摄像头时让视角自己缓慢地游移。
const parallax = { x: 0, y: 0 };
// 天气特效（雨、雪），和角色在同一个空间里
const weather = createWeather(THREE);
weather.setPixelRatio(renderer.getPixelRatio());
scene.add(weather.group);
const WEATHER_TAGS = { rain: "rain", snow: "snow", clear: null };
const AMBIENT_BY_MOOD = { neutral: [90, 150, 255], happy: [255, 200, 80], excited: [255, 160, 60], sad: [60, 100, 255], angry: [255, 60, 60], surprised: [240, 245, 255], relaxed: [90, 225, 175], shy: [255, 140, 195], worried: [160, 130, 245], smug: [255, 195, 50], sleepy: [60, 70, 150], pout: [255, 95, 165] };
let sceneHide = 0;
orb.points.visible = false;
orb.setPixelRatio(renderer.getPixelRatio());
scene.add(orb.points);
let loadToken = 0; // 每次换角色加一，用来丢弃已经过时的加载结果

let vrm = null;
let framing = "bust"; // bust 半身 | full 全身
let rest = {}; // 各骨骼的初始姿势
let axisFlip = 1; // 旧版 VRM 是 -1，见 load()
let settleUntil = 0; // 刚加载完的一小段时间里，每帧都重置头发裙摆的物理状态，等姿势稳定
const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));
loader.register((parser) => new VRMAnimationLoaderPlugin(parser));

// 桌面角色"遨游"：窗口临时铺满整个屏幕。镜头不变，只是把原来那一小块画面向四周延伸出去，
// 所以角色还在原来的位置、原来的大小，多出来的地方给鲲游。roam = 小窗口在屏幕里的位置和大小。
let roam = null;
function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  if (holoReady) resizeHolo();
  if (roam) {
    camera.aspect = roam.w / roam.h;
    camera.setViewOffset(roam.w, roam.h, -roam.x, -roam.y, w, h);
  } else {
    camera.clearViewOffset();
    camera.aspect = w / h;
  }
  camera.updateProjectionMatrix();
}
function setRoam(geom) {
  roam = geom && geom.w > 0 && geom.h > 0 ? geom : null;
  if (roam) {
    // 小窗口的高度在角色所在的平面上对应多少米 → 屏幕中心在世界里的位置、屏幕有多宽
    const perPx = (2 * 2.9 * Math.tan((camera.fov * Math.PI) / 360)) / roam.h;
    const cx = (roam.fullW / 2 - (roam.x + roam.w / 2)) * perPx, cy = ORB_CENTER_Y - (roam.fullH / 2 - (roam.y + roam.h / 2)) * perPx;
    const halfW = (roam.fullW / 2) * perPx;
    // 原来的画面半宽约 1 米；放大到屏幕半宽的六成，鲲掠过时占大半个屏幕但不至于只剩一片皮
    const scale = roam.scale || Math.max(1, halfW * 0.6); // 录视频时可以指定
    orb.setKunRegion({ cx, cy, scale });
    camera.far = 20 * scale + 10;
  } else {
    orb.setKunRegion(null);
    camera.far = 20;
  }
  resize();
}
new ResizeObserver(resize).observe(stage);
applyQuality();

function bone(name) {
  return vrm?.humanoid?.getNormalizedBoneNode(name) ?? null;
}

function frame() {
  if (!vrm) return;
  vrm.scene.updateMatrixWorld(true);
  const head = new THREE.Vector3(), hips = new THREE.Vector3();
  (bone("head") ?? vrm.scene).getWorldPosition(head);
  (bone("hips") ?? vrm.scene).getWorldPosition(hips);
  const fov = THREE.MathUtils.degToRad(camera.fov);
  if (framing === "bust") {
    const torso = head.y - hips.y;
    const span = torso * 1.35; // 画面里要装下的高度：腰部以上到头顶上方
    const cy = head.y - torso * 0.1;
    camera.position.set(0, cy, span / (2 * Math.tan(fov / 2)));
    camera.lookAt(0, cy, 0);
  } else {
    const top = head.y + 0.22;
    const cy = top / 2;
    camera.position.set(0, cy, (top * 1.12) / (2 * Math.tan(fov / 2)));
    camera.lookAt(0, cy, 0);
  }
}

async function load(url, label) {
  hint.textContent = t("正在加载 {0}…", label);
  hint.hidden = false;
  const token = ++loadToken;
  try {
    const gltf = await loader.loadAsync(url);
    if (token !== loadToken) return false; // 加载期间又换了角色
    const next = gltf.userData.vrm;
    if (!next) throw new Error(t("这个文件不是 VRM 模型"));
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons?.(gltf.scene);
    VRMUtils.rotateVRM0(next); // 旧版 VRM 朝向相反，转过来
    // 贴图开到显卡支持的最高各向异性过滤：斜着看的头发、衣服纹理更清楚
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    next.scene.traverse((o) => {
      o.frustumCulled = false;
      for (const m of [].concat(o.material ?? [])) {
        for (const v of Object.values(m)) if (v?.isTexture && v.anisotropy !== maxAniso) { v.anisotropy = maxAniso; v.needsUpdate = true; }
        for (const u of Object.values(m.uniforms ?? {})) if (u?.value?.isTexture && u.value.anisotropy !== maxAniso) { u.value.anisotropy = maxAniso; u.value.needsUpdate = true; }
      }
    });
    if (vrm) { scene.remove(vrm.scene); VRMUtils.deepDispose(vrm.scene); }
    vrm = next;
    orb.points.visible = false;
    scene.add(vrm.scene);
    if (vrm.lookAt) vrm.lookAt.target = lookTarget;
    // 从 T 字站姿放下手臂
    // 旧版 VRM（0.x）加载时整体转了 180 度，绕 x 轴和 z 轴的转动方向因此和新版相反；后面所有姿势都乘上这个系数
    axisFlip = vrm.meta?.metaVersion === "0" ? -1 : 1;
    // 手臂用 ZYX 顺序：x 是沿手臂自身轴的旋转（最先做），y 是前后摆，z 是抬起放下（最后做）。
    // 这样"上臂转一下再弯肘"才能让前臂朝正确的方向折，而不是往侧面掰。
    for (const n of ["leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm"]) { const b = bone(n); if (b) b.rotation.order = "ZYX"; }
    const set = (n, x, y, z) => { const b = bone(n); if (b) b.rotation.set(x * axisFlip, y, z * axisFlip); };
    set("leftUpperArm", 0, 0, -1.25);
    set("rightUpperArm", 0, 0, 1.25);
    set("leftLowerArm", 0, 0, -0.12);
    set("rightLowerArm", 0, 0, 0.12);
    rest = {};
    for (const n of ["hips", "spine", "chest", "neck", "head", "leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm"]) {
      const b = bone(n);
      if (b) rest[n] = b.rotation.clone();
    }
    springs.clear();
    buildObstacles();
    // 模型刚被摆到位（旧版格式还整体转了 180 度）。不重置的话，头发和裙摆会把这当成一次瞬移，被甩起来一两秒
    vrm.scene.updateMatrixWorld(true);
    vrm.springBoneManager?.reset();
    settleUntil = performance.now() + 400;
    customFaces = new Set(Object.keys(vrm.expressionManager?.expressionMap ?? {}));
    // 旧版 VRM 没有标准的"惊讶"，VRoid 导出的叫 Surprised：按不分大小写的名字对上
    faceAlias = {};
    for (const k of FACES) if (!customFaces.has(k)) { const hit = [...customFaces].find((n) => n.toLowerCase() === k); if (hit) faceAlias[k] = hit; }
    applyLook(currentLook);
    loadMotions(currentMotions);
    frame();
    hint.hidden = true;
    const meta = vrm.meta ?? {};
    document.getElementById("avatar-name").textContent = meta.name ?? meta.title ?? label;
    return true;
  } catch (e) {
    hint.textContent = t("加载失败：") + tMsg(e.message);
    hint.hidden = false;
    return false;
  }
}

// ---------- 配色 ----------
// 角色包里的 look.json 可以给模型的各个部位重新上色（头发、瞳孔、上衣、下装、鞋、眉毛），不用改模型文件。
// 做法：把原贴图读出来，保留明暗细节，只换颜色。按 VRoid 导出模型的材质命名来认部位；别的模型认不出就保持原样。
const PART_MATCH = { hair: /HAIR/i, eyes: /EyeIris/i, tops: /Tops|Onepi/i, bottoms: /Bottoms/i, shoes: /Shoes/i, brows: /FaceBrow/i };
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
function recolor(tex, spec, cache, darken = 1) {
  const key = tex.uuid + spec.color + (spec.tip ?? "") + darken;
  if (cache.has(key)) return cache.get(key);
  const img = tex.image;
  const c = document.createElement("canvas");
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  const px = data.data;
  // 以原图里偏亮的位置（第 80 百分位）作为"本色"，比它暗的是阴影，比它亮的是高光
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 8) { hist[Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2])]++; n++; }
  let ref = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.8) { ref = v; break; } }
  ref = Math.max(ref, 12);
  const base = hex(spec.color), tip = spec.tip ? hex(spec.tip) : null;
  for (let y = 0; y < c.height; y++) {
    const g = tip ? y / c.height : 0; // 发梢渐变：沿贴图从上到下过渡到另一个颜色
    const col = tip ? [base[0] + (tip[0] - base[0]) * g, base[1] + (tip[1] - base[1]) * g, base[2] + (tip[2] - base[2]) * g] : base;
    for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      if (px[i + 3] === 0) continue;
      const l = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / ref;
      const shade = (0.42 + 0.58 * Math.min(1, l)) * darken;
      const hi = l > 1 ? Math.min(0.6, (l - 1) * 0.8) : 0;
      for (let k = 0; k < 3; k++) px[i + k] = Math.min(255, col[k] * shade * (1 - hi) + 255 * hi);
    }
  }
  ctx.putImageData(data, 0, 0);
  const out = new THREE.CanvasTexture(c);
  out.colorSpace = tex.colorSpace; out.flipY = tex.flipY; out.wrapS = tex.wrapS; out.wrapT = tex.wrapT;
  out.anisotropy = tex.anisotropy; out.channel = tex.channel;
  out.needsUpdate = true;
  cache.set(key, out);
  return out;
}
function applyLook(look) {
  if (!vrm) return;
  const cache = new Map();
  vrm.scene.traverse((o) => {
    for (const m of [].concat(o.material ?? [])) {
      if (!("map" in m)) continue;
      // 记住原样，换角色或去掉配色时能还原
      m.userData.orig ??= { map: m.map, shadeMultiplyTexture: m.shadeMultiplyTexture ?? null };
      const og = m.userData.orig;
      const part = Object.keys(PART_MATCH).find((k) => PART_MATCH[k].test(m.name));
      const spec = part && look?.parts?.[part];
      if (spec && og.map?.image) {
        m.map = recolor(og.map, spec, cache);
        if (og.shadeMultiplyTexture?.image) m.shadeMultiplyTexture = og.shadeMultiplyTexture === og.map ? m.map : recolor(og.shadeMultiplyTexture, spec, cache, 0.85);
      } else {
        m.map = og.map;
        if ("shadeMultiplyTexture" in m) m.shadeMultiplyTexture = og.shadeMultiplyTexture;
      }
      m.needsUpdate = true;
    }
  });
}

// ---------- 动作文件（.vrma） ----------
// 角色包的 motions/ 文件夹里可以放真人动作（VRM 官方的动作格式）。文件名就是动作名：
//   wave.vrma、nod.vrma…  模型写 [wave] 时优先播这个文件，没有才用程序算的动作
//   idle.vrma            待机时循环播放
// 播放时和程序动作按权重混合，开头结尾各有约 0.3 秒过渡，表情、视线、口型不受影响。
let mixer = null;
const clips = new Map(); // 动作名 → THREE.AnimationClip
let clipAction = null, clipEndsAt = 0, clipWeight = 0, idleAction = null;
async function loadMotions(motions) {
  clips.clear();
  if (mixer) { mixer.stopAllAction(); mixer.uncacheRoot(mixer.getRoot()); }
  mixer = null; clipAction = null; idleAction = null; clipWeight = 0;
  if (!vrm || !motions || !Object.keys(motions).length) return;
  const target = vrm;
  mixer = new THREE.AnimationMixer(target.scene);
  for (const [name, url] of Object.entries(motions)) {
    try {
      const gltf = await loader.loadAsync(url);
      const anim = gltf.userData.vrmAnimations?.[0];
      if (!anim) throw new Error("no animation");
      if (target !== vrm) return; // 加载期间换了角色
      clips.set(name, createVRMAnimationClip(anim, target));
    } catch (e) { console.warn("动作文件加载失败：" + url, e); }
  }
  if (clips.has("idle")) { idleAction = mixer.clipAction(clips.get("idle")); idleAction.play(); }
}
/** 播一个动作文件。返回 true 表示有这个文件并已开始播。 */
function playClip(name, t) {
  const clip = clips.get(name);
  if (!clip || !mixer || name === "idle") return false;
  if (clipAction) clipAction.stop();
  clipAction = mixer.clipAction(clip);
  clipAction.reset(); clipAction.setLoop(THREE.LoopOnce, 1); clipAction.clampWhenFinished = true;
  if (idleAction) idleAction.weight = 0;
  clipAction.play();
  clipEndsAt = t + clip.duration;
  return true;
}

// ---------- 口型 ----------
let mouth = { aa: 0, ih: 0, ou: 0 };
let freq = null, wave = null;
let peak = 0.08; // 最近的最大音量，用来把不同音量的声音都撑满口型范围
const CLOSED = { aa: 0, ih: 0, ou: 0 };
function lipTargets(dt) {
  // 手机显示页没有声音，口型由主页面算好后传过来
  const remote = window.voice?.mouthRemote;
  if (remote) return remote;
  const an = window.voice?.analyser;
  if (!an || window.voice?.state !== "speaking") return CLOSED;
  if (!freq || freq.length !== an.frequencyBinCount) {
    freq = new Uint8Array(an.frequencyBinCount);
    wave = new Uint8Array(an.fftSize);
  }
  // 音量取最近约 20ms 的波形，反应快，能跟上每个音节
  an.getByteTimeDomainData(wave);
  let sq = 0;
  for (const v of wave) sq += (v - 128) * (v - 128);
  const rms = Math.sqrt(sq / wave.length) / 128;
  peak = Math.max(rms, peak - dt * 0.05, 0.05);
  const open = Math.pow(Math.min(1, Math.max(0, (rms - peak * 0.12) / (peak * 0.75))), 1.4);
  if (open < 0.03) return CLOSED;
  // 嘴形取频谱：中频强 → 张大嘴"啊"，低频强 → 圆唇"哦"，高频强 → 扁嘴"衣"
  an.getByteFrequencyData(freq);
  const hz = an.context.sampleRate / 2 / freq.length;
  const band = (lo, hi) => {
    let sum = 0, n = 0;
    for (let i = Math.floor(lo / hz); i <= Math.min(freq.length - 1, Math.ceil(hi / hz)); i++) { sum += freq[i]; n++; }
    return n ? sum / n : 0;
  };
  const low = band(150, 600), mid = band(600, 2000), high = band(2000, 4500);
  const sum = low + mid + high + 1e-6;
  return { aa: open * (0.3 + 0.7 * (mid / sum)), ou: open * 0.8 * (low / sum), ih: open * 0.8 * (high / sum) };
}

// ---------- 表情 ----------
const FACES = ["happy", "sad", "angry", "surprised", "relaxed"];
const DEFAULT_STRENGTH = { happy: 0.75, sad: 0.8, angry: 0.7, surprised: 0.85, relaxed: 0.6 };
let FACE_STRENGTH = { ...DEFAULT_STRENGTH }; // 每个角色可以在 expressions.json 里覆盖
let idleSmile = 0.12; // 没有情绪时保留的一点笑意
const face = { happy: 0, sad: 0, angry: 0, surprised: 0, relaxed: 0 };
// 复合情绪：VRM 标准只有上面五种表情，更细的情绪用它们按比例混合，再配上眼睛半闭、视线和头的姿态。
// 如果模型自己带了同名的表情（模型师做的 shy、smug 等），就直接用模型的，效果更好。
const RECIPES = {
  neutral: {}, happy: { happy: 1 }, sad: { sad: 1 }, angry: { angry: 1 }, surprised: { surprised: 1 }, relaxed: { relaxed: 1 },
  excited: { happy: 1.3, surprised: 0.3 },
  shy: { happy: 0.45, relaxed: 0.7, eyes: 0.15, lookX: 0.28, lookY: -0.2 },
  worried: { sad: 0.6, surprised: 0.25 },
  smug: { happy: 0.6, angry: 0.18, eyes: 0.3 },
  sleepy: { relaxed: 1, eyes: 0.55 },
  pout: { angry: 0.55, sad: 0.3, lookX: 0.3, lookY: 0 },
};
let customFaces = new Set(); // 当前模型带的全部表情名
let faceAlias = {}; // 标准表情名 → 这个模型里实际的名字
const custom = {}; // 模型自带的同名表情的当前强度
let eyesClosed = 0; // 情绪带来的眼睛半闭程度
let winkT = 0;

// ---------- 动作 ----------
// 模型在文字里写 [nod] 这样的标记，app.js 按语音的逐字时间把它放进 window.voice.actions。
// 每个动作是一段随时间变化的姿势偏移；每次开始时随机定幅度、快慢、次数、左右，所以同一个动作每次都不太一样。
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (...xs) => xs[Math.floor(Math.random() * xs.length)];
const ACTION_LEN = { nod: 0.9, shake: 1.0, wave: 1.8, tilt: 1.4, bow: 1.7, shrug: 1.3, think: 2.0, cheer: 1.6, wink: 0.8, laugh: 0.9 };
let action = null; // { name, t, len, amp, side, reps }
const NO_POSE = () => ({ headX: 0, headY: 0, headZ: 0, spineX: 0, wave: 0, waveSwing: 0, waveSide: 1, shrug: 0, cheer: 0, lookX: 0, lookY: 0, wink: 0, winkSide: 1 });
function actionPose(dt) {
  const pose = NO_POSE();
  if (!action) {
    const next = window.voice?.actions?.shift();
    if (next && playClip(next, timer.getElapsed())) { window.voice.actionsOut?.push(next); return pose; }
    if (next && ACTION_LEN[next]) {
      action = {
        name: next, t: 0,
        len: ACTION_LEN[next] * rnd(0.85, 1.2),
        amp: rnd(0.75, 1.25),
        side: Math.random() < 0.5 ? 1 : -1,
        reps: rnd(0.8, 1.3),
      };
      window.voice.actionsOut?.push(next);
    }
  }
  if (!action) return pose;
  action.t += dt;
  const { name, len, amp, side, reps } = action;
  const p = action.t / len;
  if (p >= 1) { action = null; return pose; }
  // e：淡入淡出，0→1→0
  const e = Math.sin(Math.min(1, p / 0.2) * Math.PI / 2) * Math.sin(Math.min(1, (1 - p) / 0.25) * Math.PI / 2);
  if (name === "nod") pose.headX = (Math.sin(p * Math.PI * 4 * reps) * 0.22 + 0.06) * e * amp;
  else if (name === "shake") { pose.headY = Math.sin(p * Math.PI * 5 * reps) * 0.3 * e * amp * side; pose.headX = 0.03 * e; }
  else if (name === "wave") { pose.wave = e; pose.waveSide = side > -0.4 ? 1 : -1; pose.waveSwing = Math.sin(action.t * 11 * reps) * 0.38 * amp; pose.headZ = 0.06 * e * pose.waveSide; }
  else if (name === "tilt") { pose.headZ = 0.26 * e * amp * side; pose.headY = 0.06 * e * side; }
  else if (name === "bow") { pose.spineX = 0.32 * e * amp; pose.headX = 0.2 * e * amp; }
  else if (name === "shrug") { pose.shrug = e * amp; pose.headZ = 0.12 * e * side; }
  else if (name === "think") { pose.headZ = 0.14 * e * side; pose.headX = -0.08 * e; pose.lookX = 0.35 * e * side; pose.lookY = 0.22 * e; }
  else if (name === "cheer") { pose.cheer = e * amp; pose.headX = -0.1 * e; pose.spineX = -0.04 * e; }
  else if (name === "wink") { pose.wink = e; pose.winkSide = side; pose.headZ = 0.1 * e * side; }
  else if (name === "laugh") { pose.headX = (-0.06 + Math.abs(Math.sin(p * Math.PI * 5)) * 0.07) * e; pose.spineX = -0.03 * e; } // 笑：头微微后仰，随笑声轻颤
  return pose;
}

// ---------- 视线 ----------
// 角色看的是挂在相机上的 lookTarget；移动它，眼睛就转。三层叠加：
//   注意点：摄像头里人脸的位置（window.voice.attention，没有就是正前方）
//   眼球跳动：真人的眼睛不会一直盯着一点，每隔一两秒小跳一下，偶尔看向别处再看回来
//   状态：思考时看向斜上方
const gaze = { x: 0, y: 0, jx: 0, jy: 0, nextAt: 0, thinkSide: 1, headX: 0, headY: 0 };
function updateGaze(dt, t, state, act) {
  if (t > gaze.nextAt) {
    const listening = state === "listening";
    if (Math.random() < (listening ? 0.08 : 0.2)) {
      // 看向别处一下
      gaze.jx = rnd(0.15, 0.4) * pick(-1, 1);
      gaze.jy = rnd(-0.08, 0.15);
      gaze.nextAt = t + rnd(0.35, 1.1);
    } else {
      // 回到对方身上，带一点点偏移
      gaze.jx = rnd(-0.05, 0.05);
      gaze.jy = rnd(-0.03, 0.03);
      gaze.nextAt = t + rnd(0.8, listening ? 4.5 : 3);
    }
  }
  const att = window.voice?.attention;
  const rec = RECIPES[window.voice?.emotion] ?? {};
  let tx = (att ? att.x * 0.45 : 0) + gaze.jx + act.lookX + (rec.lookX ?? 0) * mood.side;
  let ty = (att ? att.y * 0.3 : 0) + gaze.jy + act.lookY + (rec.lookY ?? 0);
  if (state === "thinking") { tx += 0.3 * gaze.thinkSide; ty += 0.2; } else if (Math.random() < dt * 0.5) gaze.thinkSide = pick(-1, 1);
  // 眼睛动得快，头跟得慢而且只跟一部分
  gaze.x += (tx - gaze.x) * Math.min(1, dt * 16);
  gaze.y += (ty - gaze.y) * Math.min(1, dt * 16);
  gaze.headY += (tx * 0.45 - gaze.headY) * Math.min(1, dt * 3);
  gaze.headX += (-ty * 0.35 - gaze.headX) * Math.min(1, dt * 3);
  lookTarget.position.set(gaze.x, gaze.y, 0);
}

// ---------- 待机时的姿态漂移、情绪带来的姿态、说话时的起伏 ----------
const drift = { spineY: 0, headZ: 0, hipsZ: 0, tSpineY: 0, tHeadZ: 0, tHipsZ: 0, nextAt: 0 };
const mood = { headX: 0, headZ: 0, spineX: 0, side: 1, last: "neutral" };
const MOOD_POSE = {
  neutral: { headX: 0, headZ: 0, spineX: 0 },
  happy: { headX: -0.03, headZ: 0.05, spineX: -0.01 },
  sad: { headX: 0.13, headZ: 0.03, spineX: 0.05 },
  angry: { headX: 0.05, headZ: 0, spineX: 0.03 },
  surprised: { headX: -0.07, headZ: 0, spineX: -0.05 },
  relaxed: { headX: 0, headZ: 0.05, spineX: 0.01 },
  excited: { headX: -0.06, headZ: 0.03, spineX: -0.03 },
  shy: { headX: 0.11, headZ: 0.09, spineX: 0.02 },
  worried: { headX: 0.05, headZ: 0.06, spineX: 0.03 },
  smug: { headX: -0.07, headZ: 0.08, spineX: -0.02 },
  sleepy: { headX: 0.12, headZ: 0.1, spineX: 0.04 },
  pout: { headX: 0.03, headZ: 0.07, spineX: 0 },
};

// ---------- 风 ----------
// window.voice.wind 是 -1..1：负数往画面左边吹，正数往右边吹，0 是没风。
// 头发、裙摆、袖子：模型里的"弹簧骨"本来就按物理算（重力、刚度、阻力）。风就是在重力之外再加一个横向的力，
//   带阵风起伏，每根骨头的起伏略有不同，所以发丝不会整齐划一地摆。
// 身体：逆着风微微倾斜，手臂被吹偏，风大时眯眼。
// 画面：一些顺着风飘过的细线，让人看得出风从哪边来。
const springOrig = new WeakMap(); // 每根弹簧骨原来的重力设置
let windNow = 0; // 平滑后的风力（带方向）
let windGust = 0; // 当前阵风系数 0..1
const windBody = { lean: 0, arm: 0, squint: 0 };
function gustAt(t, phase) {
  return 0.55 + 0.45 * (Math.sin(t * 1.3 + phase) * 0.5 + Math.sin(t * 2.9 + phase * 2.1) * 0.3 + Math.sin(t * 0.37 + phase * 0.7) * 0.2);
}
const _wind = new THREE.Vector3();
function updateWind(dt, t) {
  const target = Math.max(-1, Math.min(1, Number(window.voice?.wind) || 0));
  windNow += (target - windNow) * Math.min(1, dt * 1.5); // 风是慢慢起来、慢慢停的
  const s = Math.abs(windNow), dir = Math.sign(windNow) || 1;
  windGust = s > 0.01 ? gustAt(t, 0) : 0;
  const joints = vrm?.springBoneManager?.joints;
  if (joints) {
    let i = 0;
    for (const j of joints) {
      const st = j.settings;
      if (!st?.gravityDir) continue;
      let o = springOrig.get(j);
      if (!o) { o = { dir: st.gravityDir.clone(), power: st.gravityPower }; springOrig.set(j, o); }
      if (s <= 0.01) { st.gravityDir.copy(o.dir); st.gravityPower = o.power; continue; }
      const g = gustAt(t, (i++ % 17) * 0.9);
      // 合力 = 原来的重力 + 风（横向为主，略微向上掀、向后吹）
      _wind.copy(o.dir).multiplyScalar(o.power).add(new THREE.Vector3(dir * 1, 0.18, -0.25).multiplyScalar(s * g * WIND_POWER));
      st.gravityPower = _wind.length();
      if (st.gravityPower > 1e-5) st.gravityDir.copy(_wind).multiplyScalar(1 / st.gravityPower);
    }
  }
  // 身体的反应（跟着阵风起伏，但比头发慢）
  windBody.lean += (dir * s * (0.03 + 0.04 * windGust) - windBody.lean) * Math.min(1, dt * 2.5);
  windBody.arm += (dir * s * (0.05 + 0.1 * windGust) - windBody.arm) * Math.min(1, dt * 3.5);
  windBody.squint += ((s > 0.55 ? (s - 0.55) * 0.9 * windGust : 0) - windBody.squint) * Math.min(1, dt * 4);
  updateStreaks(dt, s, dir);
}
const WIND_POWER = 0.9;

// 风的画面：一些细线从一侧飘到另一侧
const STREAKS = 70;
const streakPos = new Float32Array(STREAKS * 6);
const streakData = Array.from({ length: STREAKS }, () => ({ x: rnd0(-1.4, 1.4), y: rnd0(0.2, 1.9), z: rnd0(-0.5, 0.7), v: rnd0(0.7, 1.6), len: rnd0(0.05, 0.16) }));
function rnd0(a, b) { return a + Math.random() * (b - a); }
const streakGeo = new THREE.BufferGeometry();
streakGeo.setAttribute("position", new THREE.BufferAttribute(streakPos, 3));
const streakMat = new THREE.LineBasicMaterial({ color: 0xdfefff, transparent: true, opacity: 0, depthWrite: false });
const streaks = new THREE.LineSegments(streakGeo, streakMat);
streaks.frustumCulled = false;
streaks.visible = false;
scene.add(streaks);
function updateStreaks(dt, s, dir) {
  streaks.visible = s > 0.02;
  if (!streaks.visible) return;
  streakMat.opacity = Math.min(0.45, s * 0.5);
  streakData.forEach((p, i) => {
    p.x += dir * p.v * (0.6 + 2.2 * s) * (0.7 + 0.6 * windGust) * dt;
    p.y += Math.sin(p.x * 3 + i) * 0.05 * dt;
    if (p.x > 1.5 || p.x < -1.5) { p.x = -dir * 1.5; p.y = rnd0(0.2, 1.9); p.z = rnd0(-0.5, 0.7); }
    const len = p.len * (0.5 + 1.5 * s);
    streakPos.set([p.x, p.y, p.z, p.x - dir * len, p.y, p.z], i * 6);
  });
  streakGeo.attributes.position.needsUpdate = true;
}

// ---------- 防止手臂穿进身体和裙子 ----------
// 模型自带一套碰撞体（球和胶囊，在躯干、腿、头上，本来是给头发和裙摆用的）。
// 每帧检查手和前臂有没有进到这些碰撞体或裙摆骨骼的范围里：进去了就把这条手臂往外撑开，出来后慢慢放回。
let obstacles = [];
const armPush = { left: 0, right: 0 };
const ZERO = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
function buildObstacles() {
  obstacles = [];
  armPush.left = armPush.right = 0;
  const mgr = vrm?.springBoneManager;
  if (!mgr) return;
  const chain = (side) => new Set(["Shoulder", "UpperArm", "LowerArm", "Hand"].map((n) => vrm.humanoid.getRawBoneNode(side + n)).filter(Boolean));
  const L = chain("left"), R = chain("right");
  const under = (o, set) => { for (let n = o; n; n = n.parent) if (set.has(n)) return true; return false; };
  for (const c of mgr.colliders ?? []) {
    const sh = c.shape;
    if (!sh || typeof sh.radius !== "number" || sh.radius <= 0) continue;
    // 手臂自己身上的碰撞体不算（不然手臂会被自己推开）
    obstacles.push({ node: c, offset: sh.offset ?? ZERO, tail: sh.tail ?? null, radius: sh.radius, skip: { left: under(c, L), right: under(c, R) } });
  }
  // 裙摆、外套下摆没有碰撞体，把它们的每节骨骼当成一个小球
  for (const j of mgr.joints ?? []) {
    if (/skirt|coat/i.test(j.bone?.name ?? "")) obstacles.push({ node: j.bone, offset: ZERO, tail: null, radius: (j.settings?.hitRadius || 0.02) + 0.025, skip: { left: false, right: false } });
  }
}
/** 点 p 插进障碍物多深（米），没插进去返回 0。 */
function depthAt(p, side, r) {
  let worst = -1;
  for (const o of obstacles) {
    if (o.skip[side]) continue;
    _c.copy(o.offset).applyMatrix4(o.node.matrixWorld);
    let dist;
    if (o.tail) {
      // 胶囊：到线段的距离
      _d.copy(o.tail).applyMatrix4(o.node.matrixWorld).sub(_c);
      const len2 = _d.lengthSq();
      const k = len2 > 1e-9 ? Math.max(0, Math.min(1, _b.copy(p).sub(_c).dot(_d) / len2)) : 0;
      dist = _b.copy(_c).addScaledVector(_d, k).distanceTo(p);
    } else dist = _c.distanceTo(p);
    worst = Math.max(worst, o.radius + r - dist);
  }
  return worst;
}
function updateArmPush(dt) {
  if (!obstacles.length) return;
  for (const side of ["left", "right"]) {
    const hand = vrm.humanoid.getRawBoneNode(side + "Hand"), low = vrm.humanoid.getRawBoneNode(side + "LowerArm");
    if (!hand || !low) continue;
    _a.setFromMatrixPosition(hand.matrixWorld);
    let depth = depthAt(_a, side, 0.05); // 手
    _a.lerp(_b.setFromMatrixPosition(low.matrixWorld), 0.5);
    depth = Math.max(depth, depthAt(_a, side, 0.04)); // 前臂中段
    // 插进去越深撑开得越快；离开 2 厘米以上才慢慢放回；在这之间保持不动，避免在边界上来回抖
    const rate = depth > 0 ? depth * 45 : depth < -0.02 ? -0.2 : 0;
    armPush[side] = Math.max(0, Math.min(0.75, armPush[side] + rate * dt));
  }
  // 两边撑开得一样多，站姿才对称
  armPush.left = armPush.right = Math.max(armPush.left, armPush.right);
}

// ---------- 人形角色的粒子形态 ----------
// window.voice.holo 为真时，人形角色不直接画出来，而是：
//   1. 先把角色照常画到一张看不见的画面上（透明底）
//   2. 再画十几万个散布在画面上的粒子，每个粒子去看那张画面上自己所在的位置：有角色才显示，颜色取角色的颜色并偏向全息的青蓝
// 角色的动作、表情、口型、头发裙摆的摆动都原样保留，任何模型都适用。
const HOLO_COUNT = 170000;
const holoRT = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: true });
const holoU = { uTex: { value: holoRT.texture }, uTime: { value: 0 }, uPixelRatio: { value: 1 }, uFade: { value: 0 }, uLevel: { value: 0 } };
const holoGeo = new THREE.BufferGeometry();
{
  const uv = new Float32Array(HOLO_COUNT * 2), rnd = new Float32Array(HOLO_COUNT * 2);
  for (let i = 0; i < HOLO_COUNT * 2; i++) { uv[i] = Math.random(); rnd[i] = Math.random(); }
  holoGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(HOLO_COUNT * 3), 3));
  holoGeo.setAttribute("aUv", new THREE.BufferAttribute(uv, 2));
  holoGeo.setAttribute("aRand", new THREE.BufferAttribute(rnd, 2));
}
const holoPoints = new THREE.Points(holoGeo, new THREE.ShaderMaterial({
  uniforms: holoU, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */ `
    attribute vec2 aUv, aRand;
    uniform sampler2D uTex;
    uniform float uTime, uPixelRatio, uFade, uLevel;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      // 每个粒子在自己的位置附近轻轻游动，所以轮廓是活的、微微闪烁的
      vec2 uv = aUv + vec2(sin(uTime * 1.3 + aRand.x * 40.0), cos(uTime * 1.1 + aRand.y * 40.0)) * 0.0016;
      vec4 c = texture2D(uTex, uv);
      float on = step(0.5, c.a);
      vec2 pos = uv * 2.0 - 1.0;
      // 隐去时粒子向上、向四周飘散
      pos += (aRand - 0.5) * uFade * 0.7;
      pos.y += uFade * aRand.x * 0.35;
      gl_Position = vec4(pos, 0.0, 1.0);
      gl_PointSize = on * uPixelRatio * (1.5 + 1.7 * aRand.x) * (1.0 - uFade * 0.4);
      float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));
      // 保留角色自己的颜色，再混进一层全息的青蓝；说话时整体亮一点
      vColor = mix(c.rgb, vec3(0.4, 0.82, 1.0) * (0.3 + 0.95 * luma), 0.42) * (0.8 + 0.45 * aRand.y + uLevel * 0.35);
      // 从上往下缓缓扫过的明暗条纹，加上每个粒子自己的闪烁
      float scan = 0.82 + 0.18 * sin(uv.y * 520.0 - uTime * 3.5);
      float flick = 0.8 + 0.2 * sin(uTime * 5.0 + aRand.x * 80.0);
      vAlpha = on * (1.0 - uFade) * scan * flick;
    }`,
  fragmentShader: /* glsl */ `
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      float a = smoothstep(1.0, 0.2, d) * vAlpha;
      if (a < 0.01) discard;
      gl_FragColor = vec4(vColor, a);
    }`,
}));
holoPoints.frustumCulled = false;
holoPoints.visible = false;
scene.add(holoPoints);
// 粒子下面垫一层很淡的角色本体：只有粒子的话像电视雪花，五官连不起来；垫一层之后轮廓和脸是连贯的
const holoBase = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: holoU, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D uTex; uniform float uTime, uFade; varying vec2 vUv;
    void main() {
      vec4 c = texture2D(uTex, vUv);
      float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));
      vec3 col = mix(c.rgb, vec3(0.4, 0.82, 1.0) * (0.25 + luma), 0.5);
      float scan = 0.85 + 0.15 * sin(vUv.y * 520.0 - uTime * 3.5);
      gl_FragColor = vec4(col * scan, c.a * 0.3 * (1.0 - uFade));
    }`,
}));
holoBase.frustumCulled = false;
holoBase.visible = false;
scene.add(holoBase);
holoReady = true;
function resizeHolo() {
  const s = renderer.getDrawingBufferSize(new THREE.Vector2());
  // 那张看不见的画面不用太大：宽度最多 1000，粒子本来就是在取样
  const k = Math.min(1, 1000 / Math.max(1, s.x));
  holoRT.setSize(Math.max(4, Math.round(s.x * k)), Math.max(4, Math.round(s.y * k)));
  holoU.uPixelRatio.value = renderer.getPixelRatio();
}
resizeHolo();
/** 画一帧。人形角色开了粒子形态时走两遍：先把角色单独画到看不见的画面上，再画粒子和其余的东西。 */
function renderFrame(dt, level) {
  const holo = Boolean(window.voice?.holo) && vrm && !orb.points.visible;
  if (!holo) { holoPoints.visible = holoBase.visible = false; renderer.render(scene, camera); return; }
  holoU.uTime.value += dt;
  holoU.uFade.value = sceneHide; // 有场景时角色隐去：粒子飘散
  holoU.uLevel.value = level;
  // 第一遍：只画角色
  const others = [weather.group, streaks];
  const was = others.map((o) => o.visible);
  for (const o of others) o.visible = false;
  holoPoints.visible = holoBase.visible = false;
  vrm.scene.visible = true;
  renderer.setRenderTarget(holoRT);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x000000, PET ? 0 : 1);
  // 第二遍：不画角色本体，画粒子和其余的东西
  others.forEach((o, i) => (o.visible = was[i]));
  vrm.scene.visible = false;
  holoPoints.visible = holoBase.visible = true;
  renderer.render(scene, camera);
  vrm.scene.visible = true;
}

// ---------- 手臂的惯性 ----------
// 手臂是挂在肩膀上的：身体转动或倾斜时，手臂会因为惯性慢半拍、往反方向甩一下；身体歪了，手臂仍然大致垂直向下。
const torso = { roll: 0, yaw: 0, vRoll: 0, vYaw: 0 };
function armInertia(dt, roll, yaw) {
  const vr = (roll - torso.roll) / Math.max(dt, 1e-3), vy = (yaw - torso.yaw) / Math.max(dt, 1e-3);
  torso.roll = roll; torso.yaw = yaw;
  torso.vRoll += (vr - torso.vRoll) * Math.min(1, dt * 10);
  torso.vYaw += (vy - torso.vYaw) * Math.min(1, dt * 10);
  return {
    z: -roll * 0.8 - torso.vRoll * 0.09, // 左右：抵消身体的倾斜（保持下垂），再加反向的甩动
    x: torso.vYaw * 0.1, // 前后：身体转动时两臂一前一后甩
  };
}

// ---------- 惯性和关节限制 ----------
// 所有骨骼的目标角度都先过一层"弹簧 + 阻尼"再用到模型上：身体有质量，不会瞬间启动或停住，
// 快动作会有一点跟随和回弹；最后按人体关节的活动范围夹住，不会转到人做不到的角度。
// k 越大越跟手，z 越小回弹越明显。
const SPRING = {
  head: { k: 380, z: 0.72 }, neck: { k: 380, z: 0.8 }, spine: { k: 200, z: 0.85 }, chest: { k: 200, z: 0.85 }, hips: { k: 120, z: 0.9 },
  leftShoulder: { k: 220, z: 0.7 }, rightShoulder: { k: 220, z: 0.7 },
  leftUpperArm: { k: 150, z: 0.6 }, rightUpperArm: { k: 150, z: 0.6 },
  leftLowerArm: { k: 190, z: 0.55 }, rightLowerArm: { k: 190, z: 0.55 },
};
// 相对初始姿势的活动范围 [x最小, x最大, y最小, y最大, z最小, z最大]（弧度）
const LIMIT = {
  head: [-0.6, 0.6, -0.9, 0.9, -0.5, 0.5], neck: [-0.4, 0.4, -0.5, 0.5, -0.3, 0.3],
  spine: [-0.3, 0.6, -0.4, 0.4, -0.25, 0.25], chest: [-0.2, 0.3, -0.2, 0.2, -0.15, 0.15], hips: [-0.1, 0.1, -0.2, 0.2, -0.1, 0.1],
  leftShoulder: [0, 0, 0, 0, -0.1, 0.35], rightShoulder: [0, 0, 0, 0, -0.35, 0.1],
  // 上臂：x 自转，y 前后摆，z 抬起（不能比自然下垂再往身体里收多少）。前臂：只有肘弯（y），而且只能朝一个方向弯
  leftUpperArm: [-1.8, 0.5, -0.9, 0.9, -0.06, 2.7], rightUpperArm: [-1.8, 0.5, -0.9, 0.9, -2.7, 0.06],
  leftLowerArm: [0, 0, -2.4, 0.03, -0.1, 0.1], rightLowerArm: [0, 0, -0.03, 2.4, -0.1, 0.1],
};
const springs = new Map(); // 骨骼名 → { p:[x,y,z], v:[x,y,z] }
const fileQuat = new THREE.Quaternion();
function springTo(n, target, dt) {
  let s = springs.get(n);
  if (!s) { s = { p: [...target], v: [0, 0, 0] }; springs.set(n, s); }
  const { k, z } = SPRING[n];
  const c = 2 * Math.sqrt(k) * z;
  const lim = LIMIT[n];
  const h = dt / 2; // 分两小步积分，帧率低时也稳定
  for (let step = 0; step < 2; step++) {
    for (let i = 0; i < 3; i++) {
      const goal = Math.min(lim[i * 2 + 1], Math.max(lim[i * 2], target[i]));
      s.v[i] += (k * (goal - s.p[i]) - c * s.v[i]) * h;
      s.p[i] += s.v[i] * h;
      // 撞到关节极限就停住
      if (s.p[i] < lim[i * 2]) { s.p[i] = lim[i * 2]; s.v[i] = 0; }
      else if (s.p[i] > lim[i * 2 + 1]) { s.p[i] = lim[i * 2 + 1]; s.v[i] = 0; }
    }
  }
  return s.p;
}

// ---------- 手指 ----------
// 放松的手不是摊平的：四指自然弯曲，越往小指弯得越多；随呼吸轻微开合。挥手、举手时张开。
const FINGERS = ["Index", "Middle", "Ring", "Little"];
function poseFingers(t, openL, openR) {
  for (const [side, sign, open] of [["left", -1, openL], ["right", 1, openR]]) {
    FINGERS.forEach((f, i) => {
      const curl = (0.32 + i * 0.07 + Math.sin(t * 0.7 + i * 1.3 + (sign > 0 ? 2 : 0)) * 0.035) * (1 - open * 0.85);
      for (const [seg, w] of [["Proximal", 1], ["Intermediate", 1.15], ["Distal", 0.8]]) {
        const b = bone(side + f + seg);
        if (b) b.rotation.z = sign * curl * w * axisFlip;
      }
    });
    // 拇指向掌心收一点
    const thumb = bone(side + "ThumbMetacarpal") ?? bone(side + "ThumbProximal");
    if (thumb) thumb.rotation.y = sign * 0.25 * (1 - open * 0.7);
  }
}
const talk = { level: 0, p1: 0, p2: 0, f1: 2.3, f2: 1.4, was: false };

// ---------- 每帧更新 ----------
const timer = new THREE.Timer();
let blinkAt = 2, blinkT = -1, blinkLen = 0.14, blinkAgain = false;
let lean = 0, tilt = 0;
// 录演示视频用：停掉实时循环，由录制程序一帧一帧地推进（每帧固定时长，所以不会掉帧）
let recording = false, recDt = 0, recClock = 0;
function tick() {
  if (!recording) requestAnimationFrame(tick);
  timer.update();
  const dt = recording ? recDt : Math.min(timer.getDelta(), 0.05);
  const t = recording ? recClock : timer.getElapsed();
  // 模型写的 [rain] [snow] [clear] 标签：换天气。排在动作队列最前面时在这里取走
  const head = window.voice?.actions?.[0];
  if (head in WEATHER_TAGS) { window.voice.actions.shift(); window.voice.actionsOut?.push(head); window.voice.weather = WEATHER_TAGS[head]; window.dispatchEvent(new Event("weather-changed")); }
  weather.update(dt, window.voice, orb.points.visible ? 0.5 : 0);
  // 有场景（雨、雪）时角色默认隐去，把画面让给场景；可以在页面上关掉这个行为
  const hideTo = window.voice?.weather && window.voice?.sceneHidesCharacter !== false ? 1 : 0;
  sceneHide += (hideTo - sceneHide) * Math.min(1, dt * 1.5);
  if (vrm) vrm.scene.visible = sceneHide < 0.5;
  if (orb.points.visible) {
    // 粒子角色：说话音量取口型的张开程度（显示页没有声音，口型是主页面传来的，所以这样两边都能用）
    const target = lipTargets(dt);
    if (window.voice) window.voice.mouthOut = target;
    for (const k of ["aa", "ih", "ou"]) mouth[k] += (target[k] - mouth[k]) * Math.min(1, dt * (target[k] > mouth[k] ? 40 : 22));
    orb.update(dt, window.voice, Math.min(1, (mouth.aa + mouth.ou + mouth.ih) * 1.3), hideTo);
    const att = window.voice?.attention;
    parallax.x += ((att ? att.x * 0.42 : Math.sin(t * 0.21) * 0.12) - parallax.x) * Math.min(1, dt * 3);
    parallax.y += ((att ? att.y * 0.22 : Math.sin(t * 0.17 + 1.0) * 0.06) - parallax.y) * Math.min(1, dt * 3);
    camera.position.set(parallax.x, ORB_CENTER_Y + parallax.y, 2.9);
    camera.lookAt(0, ORB_CENTER_Y, 0);
  }
  if (vrm) {
    const state = window.voice?.state ?? "idle";
    // 角色自己没有情绪时，跟着对方的表情走（对方笑它也笑）
    const own = window.voice?.emotion ?? "neutral";
    const emo = own !== "neutral" ? own : (window.voice?.mirrorEmotion ?? "neutral");
    // 呼吸和轻微摇摆
    const breath = Math.sin(t * 1.6) * 0.012;
    const sway = Math.sin(t * 0.55) * 0.02;
    const leanTo = state === "listening" ? 0.05 : 0; // 聆听时略前倾
    const tiltTo = state === "thinking" ? 0.16 * gaze.thinkSide : 0; // 思考时歪头，每次方向可能不同
    lean += (leanTo - lean) * Math.min(1, dt * 4);
    tilt += (tiltTo - tilt) * Math.min(1, dt * 4);
    const act = actionPose(dt);
    updateGaze(dt, t, state, act);
    updateWind(dt, t);
    // 动作文件：一次性动作播放时权重升到 1，结束前 0.3 秒开始降；有待机动作文件时身体一直由它驱动
    if (mixer) {
      const playing = clipAction && t < clipEndsAt - 0.3;
      if (clipAction && t >= clipEndsAt + 0.3) { clipAction.stop(); clipAction = null; }
      if (idleAction) idleAction.weight = clipAction ? 0 : 1;
      clipWeight += ((playing || (idleAction && !clipAction) ? 1 : 0) - clipWeight) * Math.min(1, dt * 8);
      mixer.update(dt);
    }

    // 姿态漂移：每隔几秒换一个很小的新站姿
    if (t > drift.nextAt) {
      drift.tSpineY = rnd(-0.045, 0.045); drift.tHeadZ = rnd(-0.03, 0.03); drift.tHipsZ = rnd(-0.02, 0.02);
      drift.nextAt = t + rnd(4, 9);
    }
    for (const k of ["spineY", "headZ", "hipsZ"]) drift[k] += (drift["t" + k[0].toUpperCase() + k.slice(1)] - drift[k]) * Math.min(1, dt * 0.8);

    // 情绪姿态：换情绪时随机定一次歪头方向
    if (emo !== mood.last) { mood.last = emo; mood.side = pick(-1, 1); }
    const mp = MOOD_POSE[emo] ?? MOOD_POSE.neutral;
    mood.headX += (mp.headX - mood.headX) * Math.min(1, dt * 3);
    mood.headZ += (mp.headZ * mood.side - mood.headZ) * Math.min(1, dt * 3);
    mood.spineX += (mp.spineX - mood.spineX) * Math.min(1, dt * 3);

    // 说话时头随语气轻微起伏；每开口一次换一组节奏
    const speaking = state === "speaking";
    if (speaking && !talk.was) { talk.p1 = rnd(0, 6.28); talk.p2 = rnd(0, 6.28); talk.f1 = rnd(1.8, 2.9); talk.f2 = rnd(1.0, 1.8); }
    talk.was = speaking;
    talk.level += ((speaking ? 1 : 0) - talk.level) * Math.min(1, dt * 5);
    const open = Math.min(1, mouth.aa + mouth.ou + mouth.ih);
    const talkX = (Math.sin(t * talk.f1 + talk.p1) * 0.022 - open * 0.035) * talk.level;
    const talkY = Math.sin(t * talk.f2 + talk.p2) * 0.03 * talk.level;

    const apply = (n, dx, dy, dz) => {
      const b = bone(n), r = rest[n];
      if (!b || !r) return;
      const p = springTo(n, [dx, dy, dz], dt);
      if (clipWeight > 0.001) {
        // 此时骨骼上是动作文件算出的姿势：先记下，再算程序姿势，按权重混合
        fileQuat.copy(b.quaternion);
        b.rotation.set(r.x + p[0] * axisFlip, r.y + p[1], r.z + p[2] * axisFlip);
        b.quaternion.slerp(fileQuat, clipWeight * (idleAction && !clipAction && n === "head" ? 0.5 : 1)); // 待机文件播放时，头留一半给视线跟随
      } else b.rotation.set(r.x + p[0] * axisFlip, r.y + p[1], r.z + p[2] * axisFlip);
    };
    apply("hips", 0, 0, drift.hipsZ);
    const torsoRoll = -drift.hipsZ + windBody.lean, torsoYaw = sway * 0.5 + drift.spineY;
    apply("spine", breath + lean + mood.spineX + act.spineX, torsoYaw, torsoRoll);
    const swing = armInertia(dt, torsoRoll + drift.hipsZ, torsoYaw + gaze.headY * 0.2);
    apply("chest", breath, 0, 0);
    apply("neck", -lean * 0.5, sway * 0.6 + gaze.headY * 0.4, tilt * 0.4);
    apply("head",
      Math.sin(t * 0.9) * 0.015 + act.headX + mood.headX + talkX + gaze.headX,
      Math.sin(t * 0.4) * 0.04 + act.headY + talkY + gaze.headY * 0.6,
      tilt * 0.6 + act.headZ + mood.headZ + drift.headZ);

    // 手臂：垂下时随呼吸微动；耸肩、欢呼、挥手在此基础上叠加
    // 上臂的 z：左臂垂下是负、抬起变正；右臂相反
    // 手臂。每条手臂用四个量描述（两边含义相同）：
    //   raise 抬起：0 是自然下垂，约 1.25 到水平，再大就举过肩
    //   fwd   向前摆
    //   twist 上臂沿自身轴转：负值让"弯肘"从朝前变成朝上
    //   flex  肘弯
    updateArmPush(dt);
    const armBreath = Math.sin(t * 1.6) * 0.012;
    const pose = (side) => {
      const sgn = side === "left" ? 1 : -1;
      const waving = act.wave > 0 && (side === "right") === (act.waveSide > 0) ? act.wave : 0;
      let raise = armBreath + armPush[side], fwd = 0.04 + sgn * swing.x, twist = 0, flex = 0.14;
      // 耸肩：上臂略张，前臂向外上翻
      raise += act.shrug * 0.1; twist += act.shrug * -0.55; flex += act.shrug * 0.6;
      // 举手欢呼：举过肩，略向前，肘微弯
      raise += act.cheer * 2.1; fwd += act.cheer * 0.18; twist += act.cheer * -0.9; flex += act.cheer * 0.35;
      // 挥手：上臂抬到略低于肩并向前，转动上臂让前臂竖起来，肘弯成接近直角；左右摆的是前臂（靠上臂自转）
      raise += waving * 1.0; fwd += waving * 0.4; twist += waving * (-1.3 + act.waveSwing * 0.9); flex += waving * 1.5;
      // 抬高时肩膀会跟着耸起来一点（真人抬手时肩胛骨一起动）
      const shoulder = act.shrug * 0.15 + Math.max(0, raise - 0.7) * 0.16;
      return { sgn, raise, fwd, twist, flex, shoulder, waving };
    };
    const armL = pose("left"), armR = pose("right");
    // 风把两条手臂往同一边吹；身体倾斜时手臂保持下垂（swing.z）。这两项左右同号，其余左右镜像
    const zBoth = windBody.arm + swing.z;
    apply("leftUpperArm", armL.twist, -armL.fwd, armL.raise + zBoth);
    apply("rightUpperArm", armR.twist, armR.fwd, -armR.raise + zBoth);
    apply("leftLowerArm", 0, -armL.flex, 0);
    apply("rightLowerArm", 0, armR.flex, 0);
    apply("leftShoulder", 0, 0, armL.shoulder);
    apply("rightShoulder", 0, 0, -armR.shoulder);
    const openHands = Math.min(1, act.cheer + act.shrug * 0.6);
    if (clipWeight < 0.5) poseFingers(t, Math.max(openHands, armL.waving), Math.max(openHands, armR.waving)); // 动作文件自己带手指时不覆盖

    const ex = vrm.expressionManager;
    if (ex) {
      // 眨眼：间隔和快慢每次不同，偶尔连眨两下
      if (blinkT < 0 && t > blinkAt) { blinkT = 0; blinkLen = rnd(0.11, 0.18); }
      let blink = 0;
      if (blinkT >= 0) {
        blinkT += dt;
        blink = Math.sin(Math.min(1, blinkT / blinkLen) * Math.PI);
        if (blinkT > blinkLen) {
          blinkT = -1;
          if (!blinkAgain && Math.random() < 0.18) { blinkAgain = true; blinkAt = t + rnd(0.08, 0.2); }
          else { blinkAgain = false; blinkAt = t + rnd(1.6, 5.5); }
        }
      }
      // 情绪带来的半闭眼（困、害羞、得意）叠在眨眼上；眨单眼时另一只眼不动
      const rec = RECIPES[emo] ?? {};
      eyesClosed += (Math.min(0.7, (rec.eyes ?? 0) + windBody.squint) - eyesClosed) * Math.min(1, dt * 5);
      const lid = Math.min(1, Math.max(blink, eyesClosed));
      if (act.wink > 0.02) {
        ex.setValue("blink", 0);
        ex.setValue(act.winkSide > 0 ? "blinkLeft" : "blinkRight", Math.max(act.wink, lid));
        ex.setValue(act.winkSide > 0 ? "blinkRight" : "blinkLeft", eyesClosed);
        winkT = 1;
      } else {
        if (winkT) { ex.setValue("blinkLeft", 0); ex.setValue("blinkRight", 0); winkT = 0; }
        ex.setValue("blink", lid);
      }
      // 口型：张嘴快、闭嘴稍慢，避免抖动
      const target = lipTargets(dt);
      if (window.voice) window.voice.mouthOut = target; // 给手机显示页同步用
      for (const k of ["aa", "ih", "ou"]) {
        const rate = target[k] > mouth[k] ? 40 : 22;
        mouth[k] += (target[k] - mouth[k]) * Math.min(1, dt * rate);
        ex.setValue(k, Math.min(1, mouth[k]));
      }
      // 表情：朝当前情绪平滑过渡；没有情绪时保留一点笑意，不显得呆
      // 模型自带同名表情就用它（并且不再用标准表情去混合）；否则按配方混合五种标准表情
      const own = !FACES.includes(emo) && emo !== "neutral" && customFaces.has(emo);
      for (const name of Object.keys(RECIPES)) {
        if (FACES.includes(name) || name === "neutral" || !customFaces.has(name)) continue;
        custom[name] = (custom[name] ?? 0) + ((name === emo ? 1 : 0) - (custom[name] ?? 0)) * Math.min(1, dt * 6);
        ex.setValue(name, custom[name]);
      }
      for (const k of FACES) {
        let to = own ? 0 : (rec[k] ?? 0) * FACE_STRENGTH[k];
        if (k === "happy" && emo === "neutral") to = idleSmile;
        if (act.wink > 0.02 && k === "happy") to = Math.max(to, 0.5 * act.wink); // 眨眼时带一点笑
        face[k] += (Math.min(1, to) - face[k]) * Math.min(1, dt * 6);
        ex.setValue(faceAlias[k] ?? k, face[k]);
      }
    }
    vrm.update(dt);
    if (performance.now() < settleUntil) vrm.springBoneManager?.reset(); // 手臂从 T 字放下的这一瞬间不让衣服乱飞
  }
  renderFrame(dt, Math.min(1, mouth.aa + mouth.ou + mouth.ih));
}

// ---------- 导入自己的角色 ----------
async function loadFile(file) {
  if (!file) return;
  // 单文件角色包交给页面去导入
  if (/\.holochar$/i.test(file.name)) { window.dispatchEvent(new CustomEvent("character-pack", { detail: file })); return; }
  if (!/\.vrm$/i.test(file.name)) { hint.textContent = t("请选择 .vrm 模型或 .holochar 角色包"); hint.hidden = false; return; }
  const url = URL.createObjectURL(file);
  customModel = true;
  const ok = await load(url, file.name);
  // 告诉页面：用户拖入了自己的模型，可以把它存成一个角色
  window.dispatchEvent(new CustomEvent("avatar-custom", { detail: ok ? file : null }));
  URL.revokeObjectURL(url);
}
stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("drop"); });
stage.addEventListener("dragleave", () => stage.classList.remove("drop"));
stage.addEventListener("drop", (e) => {
  e.preventDefault();
  stage.classList.remove("drop");
  loadFile(e.dataTransfer.files[0]);
});
document.getElementById("vrm-file").addEventListener("change", (e) => loadFile(e.target.files[0]));
// 画质选择（显示页没有这个控件）
const qualitySel = document.getElementById("quality");
if (qualitySel) {
  qualitySel.value = quality;
  qualitySel.addEventListener("change", () => {
    window.avatar.setQuality(qualitySel.value);
    if (orb.points.visible) location.reload(); // 粒子数在页面打开时定，换档位后重新加载
  });
}
document.getElementById("framing").addEventListener("click", (e) => {
  framing = framing === "bust" ? "full" : "bust";
  e.currentTarget.textContent = framing === "bust" ? t("切换到全身") : t("切换到半身");
  frame();
});

// ---------- 角色包 ----------
let currentModelUrl = null;
let currentLook = null; // 当前角色的配色
let currentMotions = null; // 当前角色的动作文件
let customModel = false; // 用户拖入了自己的模型，换角色时不要覆盖
function setCharacter(info) {
  if (!info) return;
  if (info.kind === "particles") {
    // 换成粒子角色：拿掉人形模型，把镜头对准那团光点
    loadToken++;
    if (vrm) { scene.remove(vrm.scene); VRMUtils.deepDispose(vrm.scene); vrm = null; }
    currentModelUrl = "particles"; customModel = false;
    orb.points.visible = true;
    camera.position.set(0, ORB_CENTER_Y, 2.9);
    camera.lookAt(0, ORB_CENTER_Y, 0);
    hint.hidden = true;
    document.getElementById("avatar-name").textContent = info.name ?? "";
    window.dispatchEvent(new CustomEvent("avatar-custom", { detail: null }));
    return;
  }
  FACE_STRENGTH = { ...DEFAULT_STRENGTH, ...(info.expressions?.strength ?? {}) };
  idleSmile = typeof info.expressions?.idleSmile === "number" ? info.expressions.idleSmile : 0.12;
  currentLook = info.look ?? null;
  currentMotions = info.motions ?? null;
  if (info.modelUrl && info.modelUrl === currentModelUrl && !customModel) { applyLook(currentLook); loadMotions(currentMotions); } // 模型没换，只换配色和动作
  if (info.modelUrl && (info.modelUrl !== currentModelUrl || customModel)) {
    currentModelUrl = info.modelUrl;
    customModel = false;
    window.dispatchEvent(new CustomEvent("avatar-custom", { detail: null }));
    load(info.modelUrl, info.name);
  }
}

window.avatar = {
  load, setCharacter,
  setFraming(f) { framing = f === "full" ? "full" : "bust"; frame(); },
  get quality() { return quality; },
  setQuality(q) { if (QUALITY[q]) { quality = q; try { localStorage.setItem("quality", q); } catch {} applyQuality(); } },
  expressions: () => [...customFaces],
  motions: () => [...clips.keys()],
  weather: () => ({ ...weather.debug(), hide: +sceneHide.toFixed(2) }),
  holo: () => ({ on: holoPoints.visible, rt: [holoRT.width, holoRT.height], fade: +holoU.uFade.value.toFixed(2) }),
  flashNow: (hold) => weather.flashNow(hold),
  // 给氛围灯的颜色 [r, g, b]。粒子角色用它自己现在的颜色；人形角色按情绪给一个颜色
  ambient: () => (orb.points.visible ? orb.ambient() : (AMBIENT_BY_MOOD[window.voice?.emotion] ?? AMBIENT_BY_MOOD.neutral)),
  knowsForm, // 这个词有没有现成的会动的形状
  addRecipe, // 登记一个模型现场拼出来的形状
  setRoam,   // 桌面角色：窗口铺满屏幕给鲲游
  // 录演示视频：recBegin() 停掉实时循环；recFrame(dt, outW, outH) 推进一帧、画出来，
  // 返回缩小到 outW×outH 的画面（BGRA，base64）。缩小时把多个像素取平均，等于超采样，边缘更细
  recBegin() { recording = true; },
  recFrame(dt, outW, outH) {
    recDt = dt; recClock += dt;
    tick();
    const gl = renderer.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    const px = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const out = new Uint8Array(outW * outH * 4), sx = W / outW, sy = H / outH;
    for (let y = 0; y < outH; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
      for (let x = 0; x < outW; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
        let r = 0, g = 0, b = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = ((H - 1 - yy) * W + xx) * 4; r += px[i]; g += px[i + 1]; b += px[i + 2]; n++; }
        const o = (y * outW + x) * 4; out[o] = b / n; out[o + 1] = g / n; out[o + 2] = r / n; out[o + 3] = 255;
      }
    }
    let s = ""; for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
    return btoa(s);
  },
  orb: () => (orb.points.visible ? { ...orb.debug(), cam: [+camera.position.x.toFixed(2), +camera.position.y.toFixed(2)] } : null),
  armPush: () => ({ ...armPush, obstacles: obstacles.length }),
  clipWeight: () => clipWeight,
  renderSize: () => { const s = renderer.getDrawingBufferSize(new THREE.Vector2()); return [s.x, s.y]; },
  get vrm() { return vrm; },
  mouth: () => ({ ...mouth }), face: () => ({ ...face }), action: () => action?.name ?? null,
};
resize();
tick();
// 桌面角色：自动保持流畅。先按两倍分辨率画（最清楚）；两秒里平均不到 52 帧就降一档，
// 一直很顺（30 秒都在 58 帧以上）再试着升回去；升上去又卡的那一档记住不再试，直到插上或拔掉电源。
// 笔记本用电池时显卡会降频，所以插电和不插电能用的档位不一样。
if (PET) {
  const STEPS = [2, 1.5, 1.25, 1];
  let level = 0, frames = 0, t0 = performance.now(), calm = 0;
  const bad = new Set();
  const setLevel = (l) => { level = l; autoScale = STEPS[l]; applyQuality(); frames = 0; t0 = performance.now(); calm = 0; };
  const watch = (t) => {
    frames++;
    if (t - t0 > 2000) {
      const fps = (frames * 1000) / (t - t0);
      frames = 0; t0 = t;
      if (document.visibilityState === "visible") {
        if (fps < 52 && level < STEPS.length - 1) { bad.add(level); setLevel(level + 1); }
        else if (fps > 58 && level > 0 && !bad.has(level - 1)) { if (++calm >= 15) setLevel(level - 1); }
        else calm = 0;
      }
    }
    requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
  navigator.getBattery?.().then((b) => b.addEventListener("chargingchange", () => { bad.clear(); setLevel(0); })).catch(() => {});
  window.addEventListener("pet-roam-end", () => { bad.clear(); setLevel(0); }); // 鲲游完：全屏那段的卡顿不算数
  window.avatar.perf = () => ({ scale: autoScale, level, bad: [...bad] });
}
// 角色信息由 app.js 从服务拿到后交过来；如果它先到了，这里补上
if (window.voice?.character) setCharacter(window.voice.character);
