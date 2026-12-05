// 浏览器端：采集麦克风 → 发给服务；接收合成语音 → 播放；处理暂停、打断、表情对时、角色和声音设置。
const $ = (id) => document.getElementById(id);
const OUT_RATE = 44100;

let ws = null;
let connecting = null;
let micCtx = null;
let playCtx = null;
let analyser = null;
let micOn = false;
let nextTime = 0; // 下一段音频的计划播放时刻
const sources = new Set();
let turnId = null; // 正在播放的那一轮
let audioEnded = false; // 服务端已说明这一轮音频发完
let playReported = false;
let botEl = null; // 当前这一轮角色的文字气泡
let duckedAt = null;
let character = null; // 当前角色的公开信息
let fillerNext = false; // 下一段音频是"垫一声"
let mainNext = false; // 下一段音频是正式回答的第一段

// 角色渲染（avatar.js）从这里读取当前状态和播放音量
window.voice = { state: "idle", analyser: null, emotion: "neutral", actions: [], character: null, actionsOut: [], mouthOut: null };

// ---------- 同步到手机显示页 ----------
// 把角色当前的状态、表情、口型每秒发约 30 次给服务，服务转给局域网里打开 display.html 的设备。
{
  let mirror = null, lastChar = 0;
  const open = () => {
    mirror = new WebSocket(`ws://${location.host}/mirror?role=source`);
    mirror.onclose = () => { mirror = null; setTimeout(open, 2000); };
    mirror.onerror = () => {};
    lastChar = 0;
  };
  open();
  setInterval(() => {
    const v = window.voice;
    if (!mirror || mirror.readyState !== 1) { v.actionsOut.length = 0; return; }
    const m = v.mouthOut ?? { aa: 0, ih: 0, ou: 0 };
    const r = (x) => Math.round(x * 100) / 100;
    mirror.send(JSON.stringify({ t: "s", state: v.state, emotion: v.emotion, mouth: [r(m.aa), r(m.ih), r(m.ou)], actions: v.actionsOut.splice(0), att: v.attention ? [r(v.attention.x), r(v.attention.y)] : null, wind: r(v.wind || 0), mirror: v.mirrorEmotion ?? null, weather: v.weather ?? null, hide: v.sceneHidesCharacter !== false, holo: Boolean(v.holo) }));
    if (v.character && performance.now() - lastChar > 1000) {
      lastChar = performance.now();
      mirror.send(JSON.stringify({ t: "c", character: v.character }));
    }
  }, 33);
  fetch("/api/info").then((r) => r.json()).then((d) => {
    const el = document.getElementById("lan-info");
    if (!el) return;
    el.textContent = d.lan
      ? (d.urls.length ? t("手机或平板连同一个 Wi-Fi，用浏览器打开：") + d.urls.map((u) => u + "/display.html").join(t(" 或 ")) : t("没找到局域网地址，电脑可能没连 Wi-Fi。"))
      : t("手机显示没有开启。要用手机或平板当显示屏，请用 Start (with phone display).bat 启动。");
  }).catch(() => {});
}

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

function setState(text, cls) {
  $("state").textContent = text;
  $("dot").className = cls;
  window.voice.state = cls === "listening" && !micOn ? "idle" : cls;
}
const idleState = () => setState(micOn ? t("聆听中") : t("等待输入"), "listening");

function addMsg(text, cls) {
  const el = document.createElement("div");
  el.className = "msg " + cls;
  el.textContent = text;
  $("log").appendChild(el);
  $("log").scrollTop = $("log").scrollHeight;
  return el;
}

// ---------- 表情和动作的对时 ----------
let charStart = []; // 第 n 个字开始播放的时间（秒，相对正式回答的音频开头）
let cues = []; // 等待触发的表情/动作：{ at: 第几个字, kind, name }
let audioT0 = null; // 正式回答第一段音频开始播放的时刻（播放时钟）
let calmTimer = null;
const EMOTION_NAMES = { neutral: t("平静"), happy: t("开心"), sad: t("难过"), angry: t("生气"), surprised: t("惊讶"), relaxed: t("放松"), excited: t("兴奋"), shy: t("害羞"), worried: t("担心"), smug: t("得意"), sleepy: t("困"), pout: t("赌气") };
function setEmotion(name) {
  window.voice.emotion = name;
  $("emotion").textContent = name === "neutral" ? "" : "· " + (EMOTION_NAMES[name] ?? name);
}
function resetCues() {
  charStart = [];
  cues = [];
  audioT0 = null;
  fillerNext = false;
  mainNext = false;
  clearTimeout(calmTimer);
}
function fireCues() {
  if (cues.length && audioT0 !== null && playCtx) {
    const pos = playCtx.currentTime - audioT0;
    while (cues.length) {
      const c = cues[0];
      const t = charStart[c.at];
      // 时间戳还没到就先等；这一轮音频已经全部到齐仍没有对应的字（标签在句尾），直接触发
      const due = t !== undefined ? pos >= t - 0.05 : audioEnded && pos >= (charStart.at(-1) ?? 0);
      if (!due) break;
      cues.shift();
      if (c.kind === "emotion") setEmotion(c.name);
      else if (c.name === "rps") playRps();
      else if (c.name.startsWith("form:")) morphInto(c.name.slice(5));
      else window.voice.actions.push(c.name);
    }
  }
  requestAnimationFrame(fireCues);
}
requestAnimationFrame(fireCues);

// ---------- 连接 ----------
let dryGain = null, wetGain = null, voiceFx = null;
/** 按当前角色的设置开关机械音效。 */
function applyVoiceFx() {
  if (!playCtx || !wetGain) return;
  const on = voiceFx === "synthetic" && $("voice-fx").checked;
  const t = playCtx.currentTime;
  wetGain.gain.setTargetAtTime(on ? 0.3 : 0, t, 0.05);
  dryGain.gain.setTargetAtTime(on ? 0.82 : 1, t, 0.05);
}
function ensurePlayback() {
  if (playCtx) return;
  playCtx = new AudioContext({ sampleRate: OUT_RATE });
  analyser = playCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.3;
  // 声音从 analyser 出来后分两路：原声，和一路"机械感"（很轻的环形调制 + 很短的梳状回声）。
  // 机械感那一路平时音量是 0，角色的 voice.json 里写了 "fx": "synthetic" 才打开。
  dryGain = playCtx.createGain();
  wetGain = playCtx.createGain();
  wetGain.gain.value = 0;
  analyser.connect(dryGain).connect(playCtx.destination);
  const ring = playCtx.createGain();
  ring.gain.value = 0;
  const osc = playCtx.createOscillator();
  osc.frequency.value = 52; // 环形调制的载波：低频，带出金属的嗡感
  osc.connect(ring.gain);
  osc.start();
  const comb = playCtx.createDelay(0.05);
  comb.delayTime.value = 0.0065;
  const fb = playCtx.createGain();
  fb.gain.value = 0.32;
  comb.connect(fb).connect(comb);
  const ringOut = playCtx.createGain(); ringOut.gain.value = 0.55;
  const combOut = playCtx.createGain(); combOut.gain.value = 0.6;
  analyser.connect(ring).connect(ringOut).connect(wetGain);
  analyser.connect(comb).connect(combOut).connect(wetGain);
  wetGain.connect(playCtx.destination);
  applyVoiceFx();
  applyAudioOutput(); // 按用户选的设备出声
  window.voice.analyser = analyser;
}

/** 英文界面下，角色有英文名和英文简介就用英文的。 */
function localize(m) {
  if (UI_LANG !== "en") return m;
  const one = (c) => (c && typeof c === "object" ? { ...c, name: c.nameEn || c.name, description: c.descriptionEn || c.description } : c);
  if (m.character) m.character = one(m.character);
  if (m.current) m.current = one(m.current);
  if (Array.isArray(m.characters)) m.characters = m.characters.map(one);
  return m;
}
function connect() {
  if (ws) return Promise.resolve();
  connecting ??= new Promise((resolve, reject) => {
    const sock = new WebSocket(`ws://${location.host}/ws`);
    sock.binaryType = "arraybuffer";
    sock.onopen = () => { ws = sock; connecting = null; resolve(); };
    sock.onerror = () => { connecting = null; reject(new Error(t("连不上服务"))); };
    sock.onclose = () => { if (ws === sock) { ws = null; setState(t("连接已断开，操作时会自动重连"), "listening"); } };
    sock.onmessage = (e) => (typeof e.data === "string" ? onControl(localize(JSON.parse(e.data))) : playChunk(e.data));
  });
  return connecting;
}
const sendJson = (obj) => { if (ws?.readyState === 1) ws.send(JSON.stringify(obj)); };

/** 用户有了操作之后才能出声：确保连接和播放器都就绪。 */
async function ensureReady() {
  ensurePlayback();
  if (playCtx.state === "suspended" && duckedAt === null) await playCtx.resume();
  const fresh = !ws;
  await connect();
  if (fresh) sendJson(fullConfig()); // 重连后把页面上的设置再告诉服务一次
}

function fullConfig() {
  return {
    type: "config", asrLang: $("lang").value, filler: $("filler").checked, agent: $("agent-on").checked, duckMusic: $("duck-music").checked, screen: $("screen-on").checked, screenRegion: $("screen-region").value.split(",").map(Number),
    ...(character ? { character: character.id } : {}),
    ...($("model").value ? { model: $("model").value } : {}),
    ...voiceConfig(),
  };
}

// ---------- 系统自带的语音（没有密钥时的备选） ----------
// 朗读：服务发来的是无声的音频（只为占时间），真正出声靠这里用 speechSynthesis 一句句念。
// 识别：用浏览器自带的 SpeechRecognition，识别出一句就当成打字发过去。
let voiceMode = { asr: "deepgram", tts: "cartesia" };
const sysVoice = {
  buf: "", timer: null,
  feed(text) {
    if (voiceMode.tts !== "browser" || !("speechSynthesis" in window)) return;
    this.buf += text;
    let cut = -1;
    for (let i = 0; i < this.buf.length; i++) if (/[。！？!?\n]/.test(this.buf[i]) || (this.buf[i] === "." && /\s/.test(this.buf[i + 1] ?? " "))) cut = i;
    if (cut >= 0) { this.say(this.buf.slice(0, cut + 1)); this.buf = this.buf.slice(cut + 1); }
  },
  flush() { if (this.buf.trim()) this.say(this.buf); this.buf = ""; },
  say(text) {
    const u = new SpeechSynthesisUtterance(text.trim());
    u.lang = /[一-鿿]/.test(text) ? "zh-CN" : "en-US";
    u.rate = Number($("speed").value) || 1;
    const v = speechSynthesis.getVoices().find((x) => x.lang.replace("_", "-").startsWith(u.lang.slice(0, 2)));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
    // 没有真实的音频可以量音量，嘴和粒子的起伏用一条假的包络线
    if (!this.timer) this.timer = setInterval(() => {
      if (speechSynthesis.speaking) { const t = performance.now() / 1000; const a = Math.abs(Math.sin(t * 9)) * (0.5 + 0.5 * Math.abs(Math.sin(t * 2.3))); window.voice.mouthRemote = { aa: 0.15 + 0.5 * a, ih: 0.1 * a, ou: 0.12 * a }; }
      else { window.voice.mouthRemote = null; clearInterval(this.timer); this.timer = null; }
    }, 50);
  },
  stop() { this.buf = ""; if ("speechSynthesis" in window) speechSynthesis.cancel(); },
};
let recognizer = null;
function startBrowserAsr() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) throw new Error(t("这个浏览器没有自带的语音识别。请填 Deepgram 密钥，或改用 Chrome、Edge。"));
  recognizer = new SR();
  recognizer.lang = $("lang").value === "en" ? "en-US" : "zh-CN";
  recognizer.continuous = true;
  recognizer.interimResults = true;
  recognizer.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (!r.isFinal) { $("partial").textContent = r[0].transcript; continue; }
      $("partial").textContent = "";
      const text = r[0].transcript.trim();
      if (text) ensureReady().then(() => sendJson({ type: "text", text }));
    }
  };
  // 他说话时你开口：停下来听你说
  recognizer.onspeechstart = () => { if (window.voice.state === "speaking") { sysVoice.stop(); sendJson({ type: "stop" }); } };
  recognizer.onend = () => { if (micOn && recognizer) { try { recognizer.start(); } catch {} } }; // 浏览器会自己停，停了就再开
  recognizer.onerror = (e) => { if (e.error === "not-allowed") addMsg(t("无法打开麦克风：") + e.error, "err"); };
  recognizer.start();
}

// ---------- 麦克风 ----------
async function startMic() {
  await ensureReady();
  if (voiceMode.asr === "browser") { startBrowserAsr(); micOn = true; $("start").textContent = t("停止收听"); return; }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  micStream = stream;
  micCtx = new AudioContext({ sampleRate: 16000 });
  await micCtx.audioWorklet.addModule("mic-worklet.js");
  const src = micCtx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(micCtx, "mic-capture");
  node.port.onmessage = (e) => {
    if (ws?.readyState === 1) ws.send(e.data.pcm);
    window.voice.micLevel = e.data.rms; // 粒子角色聆听时会随这个音量颤动
    localVad(e.data.rms);
  };
  const mute = micCtx.createGain();
  mute.gain.value = 0; // 只为让采集节点持续运行，不把麦克风放出来
  src.connect(node).connect(mute).connect(micCtx.destination);
  micOn = true;
  listAudioOutputs(); // 有了麦克风权限，设备的名字现在显示得出来了
  $("start").textContent = t("停止收听");
  $("start").disabled = false;
  idleState();
}
/** 真正关掉麦克风：停掉采集、关掉浏览器自带的识别，正在说的话也停下。之后不会再听到任何声音。 */
let micStream = null;
function stopMic() {
  micOn = false;
  for (const tr of micStream?.getTracks() ?? []) tr.stop();
  micStream = null;
  micCtx?.close().catch(() => {});
  micCtx = null;
  if (recognizer) { const r = recognizer; recognizer = null; try { r.stop(); } catch {} }
  window.voice.micLevel = 0;
  sendJson({ type: "stop" });
  $("start").textContent = t("开始对话");
  $("start").disabled = false;
  setState(t("已停止收听"), "listening");
}
window.stopMic = stopMic;
window.micIsOn = () => micOn;

// ---------- 本地人声检测：角色说话时一听到人声就先暂停，不等识别服务 ----------
let noiseFloor = 0.004; // 底噪音量：最近 3 秒里较安静的时刻
const rmsHist = [];
let loudFrames = 0;
let localDuckAt = null; // 本地触发暂停的时刻，用来统计
let speechOnsetAt = null; // 这次人声最早超过阈值的时刻
function localVad(rms) {
  const speaking = turnId !== null && sources.size > 0 && playCtx?.state === "running";
  // 底噪取最近 6 秒的第 5 百分位，不依赖"当前是否安静"的判定（否则噪音一大就再也更新不了）
  rmsHist.push(rms);
  if (rmsHist.length > 300) rmsHist.shift();
  if (rmsHist.length >= 25 && rmsHist.length % 5 === 0) {
    const sorted = [...rmsHist].sort((a, b) => a - b);
    noiseFloor = Math.min(sorted[Math.floor(sorted.length * 0.05)], noiseFloor * 1.1 + 0.0005); // 上升要慢
  }
  // 角色出声时阈值更高，减少外放回声造成的误触发
  const threshold = Math.max(speaking ? 0.03 : 0.015, noiseFloor * (speaking ? 4 : 3));
  if (rms > threshold) {
    if (loudFrames === 0) speechOnsetAt = performance.now();
    loudFrames++;
  } else {
    loudFrames = 0;
  }
  // 连续 3 帧（60ms）超过阈值才算人声，避免一下键盘声就打断
  if (speaking && duckedAt === null && loudFrames >= 3 && $("fastcut").checked) {
    duckedAt = performance.now();
    localDuckAt = duckedAt;
    playCtx.suspend();
    sendJson({ type: "local_speech" });
  }
}

// ---------- 播放 ----------
function playChunk(buf) {
  if (turnId === null) return; // 已被打断，丢弃迟到的数据
  const isFiller = fillerNext;
  fillerNext = false;
  const pcm = new Int16Array(buf);
  const ab = playCtx.createBuffer(1, pcm.length, OUT_RATE);
  const ch = ab.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
  const src = playCtx.createBufferSource();
  src.buffer = ab;
  src.connect(analyser);
  const at = Math.max(playCtx.currentTime + 0.03, nextTime);
  if (mainNext && !isFiller) { // 表情对时从正式回答算起，不含垫话
    audioT0 = at;
    mainNext = false;
    const id = turnId;
    setTimeout(() => { if (turnId === id) sendJson({ type: "speech_start", id }); }, (at - playCtx.currentTime) * 1000);
  }
  src.start(at);
  nextTime = at + ab.duration;
  sources.add(src);
  src.onended = () => { sources.delete(src); maybeFinish(); };
  if (!playReported) {
    playReported = true;
    const id = turnId;
    setTimeout(() => {
      if (turnId !== id) return;
      sendJson({ type: "playback_start", id });
      setState(t("说话中"), "speaking");
    }, (at - playCtx.currentTime) * 1000);
  }
}

function maybeFinish() {
  if (turnId === null || !audioEnded || sources.size) return;
  sendJson({ type: "playback_end", id: turnId });
  turnId = null;
  cues = [];
  calmTimer = setTimeout(() => setEmotion("neutral"), 2500); // 说完后表情保持一会儿再恢复
  idleState();
}

function stopPlayback() {
  for (const s of sources) { s.onended = null; try { s.stop(); } catch {} }
  sources.clear();
  nextTime = 0;
  turnId = null;
  duckedAt = null;
  sysVoice.stop();
  resetCues();
  setEmotion("neutral");
  if (playCtx?.state === "suspended") playCtx.resume();
}

function beginTurn(id) {
  turnId = id;
  audioEnded = false;
  playReported = false;
  nextTime = 0;
  resetCues();
}

// ---------- 服务发来的消息 ----------
function onControl(m) {
  switch (m.type) {
    case "hello":
      voiceMode = { asr: m.asr ?? "deepgram", tts: m.ttsProvider ?? "cartesia" };
      $("meta").textContent = t("识别 {0} · 合成 {1}", m.asrModel, m.ttsModel);
      fillSelect($("model"), m.models.map((x) => ({ value: x.id, label: t(x.label) + (x.available ? "" : t("（未配置）")), disabled: !x.available })), m.model);
      fillSelect($("character"), m.characters.map((c) => ({ value: c.id, label: c.name })), m.character.id);
      {
        const wanted = store.get("character");
        if (wanted && wanted !== m.character.id && m.characters.some((c) => c.id === wanted)) sendJson({ type: "config", character: wanted });
        else applyCharacter(m.character, m.voice, m.speed, m.facts);
        sendJson({ type: "config", agent: $("agent-on").checked, duckMusic: $("duck-music").checked, screen: $("screen-on").checked, screenRegion: $("screen-region").value.split(",").map(Number) });
        const model = store.get("model");
        if (model && model !== m.model && m.models.some((x) => x.id === model && x.available)) sendJson({ type: "config", model });
      }
      break;
    case "character":
      applyCharacter(m.character, m.voice, m.speed, m.facts);
      addMsg(t("已切换到角色：{0}", m.character.name), "sys");
      break;
    case "model":
      $("model").value = m.model;
      break;
    case "characters": // 角色被新建、修改或移除
      fillSelect($("character"), m.characters.map((c) => ({ value: c.id, label: c.name })), m.current.id);
      if (character && m.current.id === character.id) {
        character = m.current;
        window.voice.character = m.current;
        showCharacterMeta();
      }
      break;
    case "user_partial":
      $("partial").textContent = m.text;
      break;
    case "focus": // 专注模式开始或结束
      window.setFocusState?.(m.until ?? 0);
      break;
    case "nowplaying": // 电脑上正在放什么
      $("now-playing").textContent = m.text ? "♪ " + m.text : "";
      break;
    case "agent": // 电脑助手做了（或没做）什么
      addMsg((m.ok ? "✓ " : "✗ ") + tMsg(m.text), m.ok ? "sys" : "err");
      window.refreshReminders?.();
      break;
    case "puppet": // 别的程序通过本机接口让角色变化
      if (m.emotion) { setEmotion(m.emotion); clearTimeout(calmTimer); calmTimer = setTimeout(() => setEmotion("neutral"), 5000); }
      if (m.action) window.voice.actions.push(m.action);
      if (m.form) morphInto(m.form);
      if (m.weather) { window.voice.weather = m.weather === "clear" ? null : m.weather; window.dispatchEvent(new Event("weather-changed")); }
      break;
    case "turn_start":
      window.markActive?.();
      $("partial").textContent = "";
      if (!m.external) addMsg(m.user, "user"); // 外部指令让他说话时，没有"用户说的话"
      botEl = addMsg("", "bot");
      beginTurn(m.id);
      setState(t("思考中"), "thinking");
      break;
    case "say_start": // 试听：没有文字气泡，只播放
      botEl = null;
      beginTurn(m.id);
      break;
    case "assistant_done": // 文字出完了：系统朗读把剩下的半句念掉
      sysVoice.flush();
      break;
    case "assistant_delta":
      if (botEl && m.id === turnId) { botEl.textContent += m.text; $("log").scrollTop = $("log").scrollHeight; sysVoice.feed(m.text); }
      break;
    case "filler": // 模型慢的时候先应一声；下一段音频就是它
      if (m.id === turnId) fillerNext = true;
      break;
    case "audio_start":
      if (m.id === turnId) mainNext = true;
      break;
    case "audio_end":
      if (m.id === turnId) { audioEnded = true; maybeFinish(); }
      break;
    case "marks":
      if (m.id === turnId) charStart.push(...m.start);
      break;
    case "emotion":
    case "action":
      if (m.id === turnId) {
        cues.push({ at: m.at, kind: m.type, name: m.name });
        if (String(m.name).startsWith("form:")) fetchShape(m.name.slice(5));
      }
      break;
    case "duck": // 听到人声，先暂停，等确认是不是真的在说话
      if (playCtx?.state === "running") { duckedAt = performance.now(); playCtx.suspend(); }
      break;
    case "unduck":
      if (duckedAt !== null) { duckedAt = null; localDuckAt = null; playCtx.resume(); }
      break;
    case "interrupt": {
      const wasDucked = duckedAt !== null;
      if (botEl && botEl.textContent) botEl.classList.add("cut"); else botEl?.remove();
      botEl = null;
      stopPlayback();
      idleState();
      const ms = m.sinceSpeechMs === null ? t("未知") : Math.round(m.sinceSpeechMs) + t(" 毫秒");
      const local = localDuckAt !== null && speechOnsetAt !== null ? t("开口后 {0} 毫秒本地暂停；", Math.round(localDuckAt - speechOnsetAt)) : "";
      localDuckAt = null;
      const line = document.createElement("div");
      line.textContent = t("第 {0} 轮：{1}，{2}识别服务检测到人声后 {3} 完全停止{4}", m.id, t(m.reason), local, ms, wasDucked && !local ? t("（此前已先暂停）") : "");
      if ($("cuts").dataset.used !== "1") { $("cuts").textContent = ""; $("cuts").dataset.used = "1"; }
      $("cuts").prepend(line);
      break;
    }
    case "latency": {
      const tr = document.createElement("tr");
      const cells = [m.id, m.asr, m.llmFirst, m.ttsFirst - m.ttsSent, m.filler ? `${m.total} / ${m.speech}` : m.total];
      cells.forEach((v, i) => {
        const td = document.createElement("td");
        td.textContent = v;
        if (i === 4) td.className = m.total <= 1000 ? "ok" : "slow";
        tr.appendChild(td);
      });
      $("lat").prepend(tr);
      break;
    }
    case "memory":
      renderMemory(m.facts);
      break;
    case "error":
      addMsg(t("{0}出错：{1}", t(m.where), tMsg(m.message)), "err");
      if (m.where === "模型") { stopPlayback(); idleState(); }
      break;
  }
}

function fillSelect(sel, items, value) {
  sel.textContent = "";
  for (const it of items) {
    const o = new Option(it.label, it.value);
    o.disabled = Boolean(it.disabled);
    if (it.desc) o.dataset.desc = it.desc;
    sel.add(o);
  }
  if (value !== undefined && [...sel.options].some((o) => o.value === value)) sel.value = value;
}

// ---------- 角色 ----------
function applyCharacter(info, voice, speed, facts) {
  character = info;
  window.voice.character = info;
  window.avatar?.setCharacter?.(info); // 脚本加载完之前 window.avatar 是页面上同名的元素，没有这个方法
  voiceFx = info.voiceFx ?? null;
  $("voice-fx-row").hidden = !voiceFx;
  $("voice-fx").checked = true;
  applyVoiceFx();
  $("form-row").hidden = info.kind !== "particles";
  $("character").value = info.id;
  $("char-editor").hidden = true;
  showCharacterMeta();
  renderMemory(facts);
  applyVoice(voice, speed);
}
function showCharacterMeta() {
  $("character-desc").textContent = [character.description, character.author && t("作者：{0}", character.author)].filter(Boolean).join(" · ");
  $("char-remove").hidden = !character.userCreated; // 自带的角色不能移除
  $("char-export").href = `/api/characters/${character.id}/export`;
}

// 导入别人分享的角色包（.holochar）
window.addEventListener("character-pack", async (e) => {
  const status = $("char-pack-status");
  status.textContent = t("正在导入角色包…");
  try {
    const r = await fetch("/api/characters/import", { method: "POST", body: e.detail });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    store.set("character", d.character.id);
    await connect();
    sendJson({ type: "config", character: d.character.id });
    status.textContent = t("已导入「{0}」。记忆不随角色包分享，它会重新认识你。", d.character.name);
  } catch (err) {
    status.textContent = t("导入失败：") + tMsg(err.message);
  }
});

// 把拖进来的模型存成一个角色
let customFile = null;
window.addEventListener("avatar-custom", (e) => {
  customFile = e.detail;
  $("char-new").hidden = !customFile;
  $("char-new-status").textContent = "";
  if (customFile) $("new-char-name").value = customFile.name.replace(/\.vrm$/i, "").slice(0, 30);
});
$("char-save-new").addEventListener("click", async () => {
  if (!customFile) return;
  $("char-save-new").disabled = true;
  $("char-new-status").textContent = t("正在保存…");
  try {
    const r = await fetch(`/api/characters?lang=${UI_LANG}&name=${encodeURIComponent($("new-char-name").value.trim())}`, { method: "POST", body: customFile });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    store.set("character", d.character.id);
    await connect();
    sendJson({ type: "config", character: d.character.id });
    $("char-new").hidden = true;
    customFile = null;
    setTimeout(openEditor, 600); // 等切换完成后打开人设编辑
  } catch (err) {
    $("char-new-status").textContent = t("保存失败：") + tMsg(err.message);
  } finally {
    $("char-save-new").disabled = false;
  }
});

// 人设编辑
async function openEditor() {
  if (!character) return;
  $("ce-status").textContent = "";
  try {
    const d = await (await fetch(`/api/characters/${character.id}`)).json();
    if (d.error) throw new Error(d.error);
    $("ce-name").value = d.character.name;
    $("ce-desc").value = d.character.description;
    $("ce-persona").value = d.persona;
    $("char-editor").hidden = false;
  } catch (err) {
    addMsg(t("打不开人设：") + tMsg(err.message), "err");
  }
}
$("char-edit").addEventListener("click", () => ($("char-editor").hidden ? openEditor() : ($("char-editor").hidden = true)));
$("ce-cancel").addEventListener("click", () => ($("char-editor").hidden = true));
$("ce-save").addEventListener("click", async () => {
  $("ce-status").textContent = t("正在保存…");
  try {
    const r = await fetch(`/api/characters/${character.id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: $("ce-name").value, description: $("ce-desc").value, persona: $("ce-persona").value }),
    });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    $("ce-status").textContent = t("已保存，下一句话起生效");
  } catch (err) {
    $("ce-status").textContent = t("保存失败：") + tMsg(err.message);
  }
});
$("char-remove").addEventListener("click", async () => {
  if (!character?.userCreated || !confirm(t("移除角色「{0}」？文件会挪到 backup 文件夹，不会直接删除。", character.name))) return;
  const d = await (await fetch(`/api/characters/${character.id}`, { method: "DELETE" })).json();
  if (d.error) addMsg(t("移除失败：") + tMsg(d.error), "err");
  else store.del("character");
});

$("character").addEventListener("change", () => {
  store.set("character", $("character").value);
  sendJson({ type: "config", character: $("character").value });
});
$("model").addEventListener("change", () => {
  store.set("model", $("model").value);
  sendJson({ type: "config", model: $("model").value });
});
$("filler").addEventListener("change", () => {
  store.set("filler", $("filler").checked ? "1" : "0");
  sendJson({ type: "config", filler: $("filler").checked });
});
if (store.get("filler") === "0") $("filler").checked = false;

// ---------- 记忆面板 ----------
function renderMemory(facts) {
  const box = $("memory");
  box.textContent = "";
  if (!facts?.length) { box.textContent = t("还没有记住什么。聊几轮之后会自动整理。"); return; }
  const ul = document.createElement("ul");
  for (const f of facts) { const li = document.createElement("li"); li.textContent = f; ul.appendChild(li); }
  box.appendChild(ul);
}
$("memory-clear").addEventListener("click", async () => {
  if (!character || !confirm(t("清空「{0}」对你的全部记忆？这不能撤销。", character.name))) return;
  const d = await (await fetch(`/api/memory?character=${encodeURIComponent(character.id)}`, { method: "DELETE" })).json();
  renderMemory(d.facts);
});

// ---------- 声音选择 ----------
// 声音是角色的一部分：在这里改了会写回角色包的 voice.json。
const SAMPLE = { zh: "你好呀，我是你的桌面伙伴，今天想聊点什么？", en: "Hi there, I'm your desk companion. What's on your mind today?" };
let voicesLoaded = false;
let pendingVoice = null; // 声音列表还没加载完时，先记下要选中的值
function voiceConfig() {
  if (!voicesLoaded || !$("voice-zh").value) return {};
  return { voiceZh: $("voice-zh").value, voiceEn: $("voice-en").value, speed: Number($("speed").value) };
}
function showVoiceDesc() {
  $("speed-val").textContent = Number($("speed").value).toFixed(2);
  $("voice-zh-desc").textContent = $("voice-zh").selectedOptions[0]?.dataset.desc ?? "";
}
function applyVoice(voice, speed) {
  if (!voicesLoaded) { pendingVoice = { voice, speed }; return; }
  const has = (sel, id) => [...sel.options].some((o) => o.value === id);
  if (has($("voice-zh"), voice.zh)) $("voice-zh").value = voice.zh;
  $("voice-en").value = has($("voice-en"), voice.en) ? voice.en : "";
  $("speed").value = speed;
  $("voice-status").textContent = "";
  showVoiceDesc();
}
async function onVoiceChange() {
  showVoiceDesc();
  sendJson({ type: "config", ...voiceConfig() });
  if (!character) return;
  try {
    const r = await fetch(`/api/characters/${character.id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice: { zh: $("voice-zh").value, en: $("voice-en").value, speed: Number($("speed").value) } }),
    });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    $("voice-status").textContent = t("已存为「{0}」的声音", character.name);
  } catch (e) {
    $("voice-status").textContent = t("声音没存上：") + tMsg(e.message);
  }
}
async function loadVoices() {
  try {
    const data = await (await fetch("/api/voices")).json();
    if (data.error) throw new Error(data.error);
    const label = (v) => v.name + (v.gender === "feminine" ? t("（女）") : v.gender === "masculine" ? t("（男）") : "");
    fillSelect($("voice-zh"), data.zh.map((v) => ({ value: v.id, label: label(v), desc: v.description })));
    fillSelect($("voice-en"), [{ value: "", label: t("与中文相同（推荐）") }, ...data.en.map((v) => ({ value: v.id, label: label(v), desc: v.description }))]);
    voicesLoaded = true;
    if (pendingVoice) { applyVoice(pendingVoice.voice, pendingVoice.speed); pendingVoice = null; }
  } catch (e) {
    $("voice-zh-desc").textContent = t("声音列表加载失败：") + tMsg(e.message);
  }
}
async function tryVoice(lang) {
  try {
    await ensureReady();
    sendJson({ type: "config", ...voiceConfig() });
    sendJson({ type: "say", text: SAMPLE[lang] });
  } catch (e) {
    addMsg(t("试听失败：") + tMsg(e.message), "err");
  }
}
for (const id of ["voice-zh", "voice-en", "speed"]) $(id).addEventListener("change", onVoiceChange);
$("speed").addEventListener("input", showVoiceDesc);
$("try-zh").addEventListener("click", () => tryVoice("zh"));
$("try-en").addEventListener("click", () => tryVoice("en"));

// ---------- 其他操作 ----------
$("start").addEventListener("click", async () => {
  if (micOn) { stopMic(); return; } // 已经在听：这个按钮就是"停止收听"
  if (!keysWereReady) {
    // 没有能对话的模型时，说清楚差什么、去哪填，而不是报"连不上"
    addMsg(t("还没有可以对话的模型。在「服务和密钥」里填一个密钥，或者接上本地模型，就能开始。"), "sys");
    $("keys-body").hidden = false;
    $("keys-body").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  $("start").disabled = true;
  try {
    await startMic();
  } catch (e) {
    $("start").disabled = false;
    addMsg(t("无法打开麦克风：") + tMsg(e.message), "err");
  }
});

$("textform").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  $("text").value = "";
  try {
    await ensureReady();
    sendJson({ type: "text", text });
  } catch (err) {
    addMsg(t("发送失败：") + tMsg(err.message), "err");
  }
});

$("lang").addEventListener("change", () => { store.set("asrLang", $("lang").value); sendJson({ type: "config", asrLang: $("lang").value }); });
// 界面语言切换；识别语言没选过时跟着界面语言走
$("lang").value = store.get("asrLang") ?? (UI_LANG === "en" ? "en" : "zh");
$("ui-lang").value = UI_LANG;
// 换界面语言时，"我说的语言"也跟着换（选了中英混说的除外），不然说英文会被当成中文来识别
$("ui-lang").addEventListener("change", () => {
  const l = $("ui-lang").value;
  if (store.get("asrLang") !== "multi") store.set("asrLang", l);
  setUiLang(l);
});
// 开发者选项：显示耗时、模型选择、打断记录这些调试用的东西
$("dev-mode").checked = document.documentElement.classList.contains("dev-mode");
$("dev-mode").addEventListener("change", () => {
  store.set("devMode", $("dev-mode").checked ? "1" : "0");
  document.documentElement.classList.toggle("dev-mode", $("dev-mode").checked);
});

// 打开页面就连上服务，拿到角色、模型列表（出声要等用户第一次操作）
loadVoices();
// ---------- 变形（粒子角色） ----------
/**
 * 让粒子变成某个东西。mode："字" 把这几个字拼出来；"物" 要一个会动的物品；不写就自己判断。
 * 有现成形状的直接用；表情符号拿它的轮廓；数字和时间拼成字；别的词请模型现场拼一个立体形状
 * （要等两三秒，同一个词第二次不用等）。拼不出来就退回文字，这时返回 false。
 */
const shapeJobs = new Map(); // 词 → 正在要（或已经要到）的形状，同一个词只要一次
function fetchShape(word) {
  const w = String(word ?? "").trim();
  if (!w || window.avatar?.knowsForm?.(w)) return null;
  if (!shapeJobs.has(w)) {
    shapeJobs.set(w, fetch("/api/shape?word=" + encodeURIComponent(w)).then((r) => r.json()).catch(() => ({})));
    setTimeout(() => shapeJobs.delete(w), 10 * 60000); // 服务那边有缓存，这里只是避免同一句话里重复请求
  }
  return shapeJobs.get(w);
}
async function morphInto(word, mode = "") {
  const w = String(word ?? "").trim();
  const push = (x, m = mode) => window.voice.actions.push("form:" + (m ? m + ":" : "") + x);
  if (!w) return true;
  if (mode === "字" || window.avatar?.knowsForm?.(w) || ["orb", "球", "原形"].includes(w.toLowerCase())) { push(w); return true; }
  // 第一次拼一个新东西要几秒：这几秒里粒子先打着转"想"，不然看起来像卡住了
  const job = fetchShape(w);
  let waiting = true;
  setTimeout(() => { if (waiting) window.voice.actions.push("think"); }, 250);
  const d = (await job) ?? {};
  waiting = false;
  if (d.parts?.length) { window.avatar.addRecipe(w, d.parts); push(w, "物"); return true; }
  const emoji = d.emoji || (/\p{Extended_Pictographic}/u.test(w) ? w : "");
  if (emoji) { push(emoji, "物"); return true; }
  return false; // 拼不出来：保持原样，不拼字
}
// 手动让粒子变成某个形状，用来试效果；对话里由模型自己写 [form:XXX] 标签
// 打字让他变形。两种：文字（把这几个字拼出来）、动态物品（会动的形状）。
// 动态物品：有现成形状的直接用；本身是表情符号的拿它的轮廓；都不是就请模型挑一个最贴切的表情符号。
$("form-mode").value = store.get("formMode") === "字" ? "字" : "物";
$("form-mode").addEventListener("change", () => store.set("formMode", $("form-mode").value));
$("form-go").addEventListener("click", async () => {
  const v = [...$("form-text").value.trim()].slice(0, 8).join("");
  if (!v) return;
  if (!(await morphInto(v, $("form-mode").value))) addMsg(t("没能拼出这个东西，换个说法试试"), "sys");
});
$("form-text").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("form-go").click(); } });
$("voice-fx").addEventListener("change", applyVoiceFx);

// ---------- 出声设备 ----------
// 他的声音可以指定从某一个设备出（比如桌面上的音响），和电脑上游戏、音乐用的默认设备分开。
// 浏览器要先拿到过麦克风权限才肯给出设备的名字；系统自带的朗读声音不受这个选择控制。
async function listAudioOutputs() {
  const sel = $("audio-out");
  if (!navigator.mediaDevices?.enumerateDevices) { sel.disabled = true; return; }
  const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audiooutput" && d.deviceId !== "default" && d.deviceId !== "communications");
  const want = store.get("audioOut") ?? "";
  fillSelect(sel, [{ value: "", label: t("电脑的默认设备") }, ...outs.map((d, i) => ({ value: d.deviceId, label: d.label || t("设备 {0}（允许麦克风后显示名字）", i + 1) }))], want);
}
async function applyAudioOutput() {
  const id = $("audio-out").value;
  if (!playCtx || typeof playCtx.setSinkId !== "function") return; // 浏览器不支持时保持默认设备
  try { await playCtx.setSinkId(id || ""); }
  catch (e) { addMsg(t("换不到这个出声设备：") + tMsg(e.message), "err"); }
}
$("audio-out").addEventListener("change", () => { store.set("audioOut", $("audio-out").value); ensurePlayback(); applyAudioOutput(); });
navigator.mediaDevices?.addEventListener?.("devicechange", listAudioOutputs); // 插上或拔掉音响时刷新列表
listAudioOutputs();

// ---------- 石头剪刀布 ----------
// 他说到"布"的那一刻（[rps] 标签）调用。他出什么在这里随机定，和看到用户的手无关；
// 同时开始看摄像头里用户的手型，取这一秒里出现最多的那个。然后把双方出的告诉服务，由他来反应。
const RPS = { rock: { emoji: "✊", hand: "Closed_Fist" }, paper: { emoji: "✋", hand: "Open_Palm" }, scissors: { emoji: "✌️", hand: "Victory" } };
let rpsBusy = false;
async function playRps() {
  if (rpsBusy) return;
  rpsBusy = true;
  try {
    const me = Object.keys(RPS)[Math.floor(Math.random() * 3)];
    window.voice.actions.push("form:" + RPS[me].emoji); // 粒子变成他出的手势
    if (!window.vision?.running) { sendJson({ type: "game", game: "rps", me, you: "nocam" }); return; }
    window.voice.gameOn = true;
    const seen = {};
    for (let i = 0; i < 12; i++) { // 约 1.2 秒，每 100 毫秒看一次
      await new Promise((r) => setTimeout(r, 100));
      const key = Object.keys(RPS).find((k) => RPS[k].hand === window.vision.state.hand);
      if (key) seen[key] = (seen[key] ?? 0) + 1;
    }
    const you = Object.keys(seen).sort((a, b) => seen[b] - seen[a])[0] ?? "none";
    sendJson({ type: "game", game: "rps", me, you });
    window.lastRps = { me, you, seen }; // 给测试看
  } finally {
    window.voice.gameOn = false;
    rpsBusy = false;
  }
}

// ---------- 他自己的生活：昼夜、没人理时自己玩、专注、跟着音乐、氛围灯 ----------
{
  // 深夜（23 点到 6 点）暗一些、慢一些
  const setNight = () => { const h = new Date().getHours(); window.voice.night = h >= 23 || h < 6; };
  setNight(); setInterval(setNight, 60000);

  // 没人理他时自己玩：两分半没有任何互动之后，每隔一会儿自己变个形状、做个小动作，或者把现在的时间变出来
  let lastActive = performance.now(), nextIdle = 0;
  const touch = () => { lastActive = performance.now(); };
  for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, touch, { passive: true });
  window.markActive = touch; // 对话、摄像头看到人这些地方也会调用
  $("idle-play").checked = store.get("idlePlay") !== "0";
  $("idle-play").addEventListener("change", () => store.set("idlePlay", $("idle-play").checked ? "1" : "0"));
  const IDLE_FORMS = ["心", "星系", "行星", "螺旋", "花", "树", "星", "月"];
  setInterval(() => {
    const now = performance.now();
    const quiet = now - lastActive > 150000 && ["idle", "listening"].includes(window.voice.state) && !window.voice.focus && !window.voice.weather && !window.voice.music;
    if (!quiet || !$("idle-play").checked || now < nextIdle) return;
    nextIdle = now + 45000 + Math.random() * 60000;
    const r = Math.random();
    if (r < 0.75) window.voice.actions.push("form:" + IDLE_FORMS[Math.floor(Math.random() * IDLE_FORMS.length)]);
    else window.voice.actions.push(["tilt", "think", "nod"][Math.floor(Math.random() * 3)]);
    window.lastIdleAct = now; // 给测试看
  }, 5000);

  // 专注剩余时间的显示
  let focusUntil = 0;
  window.setFocusState = (until) => { focusUntil = until; window.voice.focus = until > Date.now(); };
  setInterval(() => {
    const left = focusUntil - Date.now();
    if (left <= 0) { if (window.voice.focus) window.voice.focus = false; $("focus-left").textContent = ""; return; }
    $("focus-left").textContent = t("专注中，还剩 {0} 分钟", Math.ceil(left / 60000));
  }, 1000);

  // 跟着电脑的声音动：浏览器会弹出"共享屏幕"的窗口，要选"整个屏幕"并勾上"同时共享系统音频"。
  // 只用里面的声音来量音量和低音，画面不看、不保存、不发出去。
  let musicStream = null, musicCtx = null, musicRaf = 0;
  const stopMusic = () => {
    cancelAnimationFrame(musicRaf);
    for (const tr of musicStream?.getTracks() ?? []) tr.stop();
    musicStream = null; musicCtx?.close(); musicCtx = null;
    window.voice.music = null;
    $("music-follow").textContent = t("跟着电脑的声音动");
  };
  $("music-follow").addEventListener("click", async () => {
    if (musicStream) { stopMusic(); return; }
    try {
      musicStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (!musicStream.getAudioTracks().length) { stopMusic(); addMsg(t("没有拿到声音。共享时要选「整个屏幕」，并勾上「同时共享系统音频」。"), "err"); return; }
      for (const tr of musicStream.getVideoTracks()) tr.enabled = false; // 画面不用
      musicStream.getAudioTracks()[0].addEventListener("ended", stopMusic);
      musicCtx = new AudioContext();
      const an = musicCtx.createAnalyser(); an.fftSize = 1024; an.smoothingTimeConstant = 0.5;
      musicCtx.createMediaStreamSource(new MediaStream(musicStream.getAudioTracks())).connect(an);
      const freq = new Uint8Array(an.frequencyBinCount), wave = new Uint8Array(an.fftSize);
      const hz = musicCtx.sampleRate / 2 / freq.length;
      const loop = () => {
        an.getByteTimeDomainData(wave); an.getByteFrequencyData(freq);
        let sq = 0; for (const v of wave) sq += (v - 128) * (v - 128);
        let bass = 0, n = 0; for (let i = 0; i * hz < 160; i++) { bass += freq[i]; n++; }
        window.voice.music = { level: Math.min(1, Math.sqrt(sq / wave.length) / 128 * 3), bass: Math.min(1, (bass / Math.max(1, n)) / 255 * 1.3) };
        musicRaf = requestAnimationFrame(loop);
      };
      loop();
      $("music-follow").textContent = t("停止跟着声音动");
    } catch (e) { stopMusic(); if (e.name !== "NotAllowedError") addMsg(t("没法取到电脑的声音：") + tMsg(e.message), "err"); }
  });

  // 氛围灯：把他现在的颜色画成舞台边上的一圈光（没有灯带时也能看到效果），并报给服务去驱动真的灯带
  let lastSent = "";
  setInterval(() => {
    const rgb = window.avatar?.ambient?.();
    if (!rgb) return;
    $("stage").style.boxShadow = `0 0 46px 2px rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.38)`;
    const key = rgb.map((v) => v >> 3).join(","); // 变化很小就不重发
    if (key !== lastSent) { lastSent = key; sendJson({ type: "ambient", rgb }); }
  }, 150);
}

// ---------- 主动开口、提醒 ----------
{
  $("proactive").checked = store.get("proactive") !== "0";
  $("proactive").addEventListener("change", () => { store.set("proactive", $("proactive").checked ? "1" : "0"); sendJson({ type: "config", proactive: $("proactive").checked }); });
  // 第一次点了页面或按了键之后（浏览器这时才允许出声），告诉服务"人来了"，由他决定要不要打招呼
  let greeted = false;
  const hello = async () => {
    if (greeted) return;
    greeted = true;
    try { await ensureReady(); sendJson({ type: "config", proactive: $("proactive").checked }); sendJson({ type: "event", name: "hello" }); } catch { greeted = false; }
  };
  for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, hello, { passive: true });
  // 摄像头：离开后回来、连续坐了一个半小时
  let sitSince = 0;
  const wire = () => window.vision.onChange((s, event) => {
    if (s.present) { window.markActive?.(); sitSince ||= Date.now(); } else if (event === "absent") sitSince = 0;
    if (event === "returned") sendJson({ type: "event", name: "returned" });
    if (sitSince && Date.now() - sitSince > 90 * 60000) { sitSince = Date.now(); sendJson({ type: "event", name: "long_sit" }); }
  });
  if (window.vision) wire(); else window.addEventListener("vision-ready", wire, { once: true });

  // 还没到点的提醒
  window.refreshReminders = async () => {
    try {
      const d = await (await fetch("/api/reminders")).json();
      const box = $("reminders");
      box.textContent = "";
      for (const r of d.reminders) {
        const t0 = new Date(r.at), line = document.createElement("div");
        line.textContent = `⏰ ${t0.getMonth() + 1}/${t0.getDate()} ${String(t0.getHours()).padStart(2, "0")}:${String(t0.getMinutes()).padStart(2, "0")}  ${r.text}  `;
        const x = document.createElement("a");
        x.href = "#"; x.textContent = t("取消");
        x.onclick = async (e) => { e.preventDefault(); await fetch("/api/reminders?id=" + encodeURIComponent(r.id), { method: "DELETE" }); window.refreshReminders(); };
        line.append(x);
        box.append(line);
      }
    } catch {}
  };
  window.refreshReminders();
}

// ---------- 电脑助手 ----------
// 两个开关都默认关，记在这台浏览器里。真正执行操作的是本机的服务（lib/agent.mjs），页面只负责开关和显示结果
$("agent-on").checked = store.get("agent") === "1";
$("duck-music").checked = store.get("duckMusic") === "1";
$("agent-on").addEventListener("change", () => { store.set("agent", $("agent-on").checked ? "1" : "0"); sendJson({ type: "config", agent: $("agent-on").checked }); });
// 看屏幕：单独的开关，默认关；看哪一块也记在浏览器里
$("screen-on").checked = store.get("screen") === "1";
if (store.get("screenRegion")) $("screen-region").value = store.get("screenRegion");
const sendScreen = () => sendJson({ type: "config", screen: $("screen-on").checked, screenRegion: $("screen-region").value.split(",").map(Number) });
$("screen-on").addEventListener("change", () => { store.set("screen", $("screen-on").checked ? "1" : "0"); sendScreen(); });
$("screen-region").addEventListener("change", () => { store.set("screenRegion", $("screen-region").value); sendScreen(); });
$("duck-music").addEventListener("change", () => { store.set("duckMusic", $("duck-music").checked ? "1" : "0"); sendJson({ type: "config", duckMusic: $("duck-music").checked }); });

// ---------- 环境声 ----------
// 雨声、风声、雷声都是程序合成的（一段白噪声经过不同的滤波），不用音频文件。
// 这些声音不经过 analyser，所以不会带动口型和粒子。
// 注意：外放时环境声会被麦克风收到。浏览器的回声消除会消掉大部分，本地人声检测的门槛也会跟着底噪升高，
// 但如果发现下雨时角色说话老被打断，就把"环境声"关掉或戴耳机。
const ambience = { bus: null, rain: null, wind: null, windFilter: null, noise: null, meter: null };
function ensureAmbience() {
  if (ambience.bus || !playCtx) return Boolean(ambience.bus);
  const ctx = playCtx;
  const noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  ambience.noise = noise;
  const source = () => { const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true; s.start(0, Math.random() * 2); return s; };
  const filter = (type, freq, q) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; if (q) f.Q.value = q; return f; };
  const gain = (v) => { const g = ctx.createGain(); g.gain.value = v; return g; };
  ambience.bus = gain(0.9);
  ambience.meter = ctx.createAnalyser();
  ambience.bus.connect(ambience.meter);
  ambience.bus.connect(ctx.destination);
  // 雨：高频的"沙沙"（雨打在硬面上）+ 中低频的一层（雨幕本身的厚度）
  ambience.rain = gain(0);
  source().connect(filter("highpass", 1700)).connect(filter("lowpass", 8500)).connect(gain(0.2)).connect(ambience.rain);
  source().connect(filter("bandpass", 480, 0.6)).connect(gain(0.15)).connect(ambience.rain);
  ambience.rain.connect(ambience.bus);
  // 风：一段窄的低频噪声，风越大越响、音调越高
  ambience.wind = gain(0);
  ambience.windFilter = filter("bandpass", 260, 1.3);
  source().connect(ambience.windFilter).connect(ambience.wind).connect(ambience.bus);
  return true;
}
/** 打雷：先是一声脆响，然后是几秒钟慢慢滚远的低频轰鸣。 */
function thunder(power) {
  if (!$("ambience").checked || !ensureAmbience()) return;
  const ctx = playCtx, t = ctx.currentTime;
  const mk = (type, freq, peak, attack, decay) => {
    const s = ctx.createBufferSource(); s.buffer = ambience.noise; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    s.connect(f).connect(g).connect(ambience.bus);
    s.start(t, Math.random() * 2); s.stop(t + attack + decay + 0.1);
  };
  mk("bandpass", 900, 0.35 * power, 0.01, 0.35);            // 脆响
  mk("lowpass", 170, 1.1 * power, 0.06, 2.6 + Math.random() * 1.8);   // 轰鸣
  mk("lowpass", 90, 0.9 * power, 0.5, 3.5 + Math.random() * 1.5);     // 滚远的余音
}
window.addEventListener("weather-thunder", (e) => setTimeout(() => thunder(e.detail.power), e.detail.delay * 1000));
setInterval(() => {
  const w = window.voice.weather, wind = Math.abs(Number(window.voice.wind) || 0);
  if (!ambience.bus && !(w || wind > 0.1)) return;
  if (!ensureAmbience()) return; // 用户还没和页面互动过，浏览器不让出声
  const on = $("ambience").checked, t = playCtx.currentTime;
  ambience.rain.gain.setTargetAtTime(on && w === "rain" ? 1 : 0, t, 0.9);
  ambience.wind.gain.setTargetAtTime(on ? Math.min(0.55, wind * 0.5 + (w === "rain" ? 0.06 : w === "snow" ? 0.09 : 0)) : 0, t, 0.6);
  ambience.windFilter.frequency.setTargetAtTime(220 + wind * 520, t, 0.8);
}, 200);
window.ambienceLevel = () => { // 给测试用：环境声这一路现在有多响
  if (!ambience.meter) return 0;
  const b = new Uint8Array(ambience.meter.fftSize); ambience.meter.getByteTimeDomainData(b);
  let sq = 0; for (const v of b) sq += (v - 128) * (v - 128);
  return +(Math.sqrt(sq / b.length) / 128).toFixed(4);
};
window.voice.sceneHidesCharacter = true;
$("scene-hide").checked = true; $("ambience").checked = true;
$("scene-hide").addEventListener("change", () => { window.voice.sceneHidesCharacter = $("scene-hide").checked; });
// 人形角色的粒子形态：记在这台浏览器里
$("holo").checked = store.get("holo") === "1";
window.voice.holo = $("holo").checked;
$("holo").addEventListener("change", () => { window.voice.holo = $("holo").checked; store.set("holo", $("holo").checked ? "1" : "0"); });

// ---------- 天气 ----------
// 只是画面效果。也可以由模型在对话里用 [rain] [snow] [clear] 标签切换
$("weather").value = "";
$("weather").addEventListener("change", () => {
  window.voice.weather = $("weather").value || null;
  ensurePlayback(); // 用户点了选单，可以出声了
  if (playCtx.state === "suspended" && duckedAt === null) playCtx.resume();
});
window.addEventListener("weather-changed", () => { $("weather").value = window.voice.weather ?? ""; });

// ---------- 风 ----------
// 滑块在中间是没风，往左拖风往左吹，往右拖风往右吹。只是画面效果，不影响对话。
window.voice.wind = 0;
$("wind").value = 0;
$("wind").addEventListener("input", () => { const v = Number($("wind").value); window.voice.wind = Math.abs(v) < 0.08 ? 0 : v; });

// ---------- 摄像头 ----------
// 识别在 vision.js 里（本机运行）。这里只管开关，以及在用户同意时把"看到了什么"的标签发给服务。
{
  const camOn = $("cam-on"), camTell = $("cam-tell"), camStatus = $("cam-status");
  camOn.checked = false; camTell.checked = false; // 浏览器刷新时可能记住勾选状态；摄像头绝不自动打开
  const LABEL = { present: t("看到你了"), absent: t("没看到人"), smiling: t("你在笑"), wave: t("你挥手了"), thumbs_up: t("你比了大拇指"), victory: t("你比了剪刀手"), heart: t("你比了喜欢的手势"), returned: t("你回来了") };
  const sendScene = (s, event) => {
    if (!camTell.checked) return;
    const steady = [s.present ? "present" : "absent", ...(s.smiling ? ["smiling"] : [])];
    const moments = ["wave", "thumbs_up", "victory", "heart", "returned"].includes(event) ? [event] : [];
    sendJson({ type: "observe", steady, moments });
  };
  const wire = () => window.vision.onChange((s, event) => {
    if (event === "stopped") { camStatus.textContent = t("已关闭。"); return; }
    camStatus.textContent = t("摄像头开着，画面只在本机识别。") + " " + [s.present ? LABEL.present : LABEL.absent, s.smiling ? LABEL.smiling : "", LABEL[event] && !["present", "absent", "smiling"].includes(event) ? LABEL[event] : ""].filter(Boolean).join(t("、"));
    sendScene(s, event);
  });
  if (window.vision) wire(); else window.addEventListener("vision-ready", wire, { once: true });
  camOn.addEventListener("change", async () => {
    if (!camOn.checked) { window.vision?.stop(); camTell.checked = false; camTell.disabled = true; sendJson({ type: "observe", steady: [], moments: [] }); return; }
    camStatus.textContent = t("正在打开摄像头…");
    try {
      await window.vision.start();
      camTell.disabled = false;
    } catch (e) {
      camOn.checked = false;
      camStatus.textContent = t("打不开摄像头：") + tMsg(e.message);
    }
  });
  camTell.addEventListener("change", () => {
    if (camTell.checked) sendScene(window.vision.state, null);
    else sendJson({ type: "observe", steady: [], moments: [] });
  });
}

// ---------- 服务和密钥 ----------
// 页面只知道每个密钥"填没填"，拿不到内容。密钥没填齐时不连接对话服务，先引导用户填。
let keysWereReady = false;
function renderKeys(status) {
  const missing = [];
  if (!status.keys.some((k) => k.role === "llm" && k.set)) missing.unshift("对话模型（Claude 或 DeepSeek）");
  $("keys-summary").textContent = status.ready ? t("密钥已填齐，可以对话。") : t("还不能对话，缺少：") + missing.join(t("、"));
  if (!status.ready) $("keys-body").hidden = false;
  const list = $("keys-list");
  list.textContent = "";
  for (const k of status.keys) {
    const row = document.createElement("div");
    row.style.margin = "0 0 12px";
    const head = document.createElement("div");
    head.textContent = t("{0}：{1}", t(k.label), k.set ? (k.source === "page" ? t("已填") : t("已在 .env 文件里")) : t("未填"));
    const note = document.createElement("p");
    note.className = "note";
    note.style.margin = "2px 0 4px";
    note.append(t(k.note) + " ");
    const a = document.createElement("a");
    a.href = k.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = t("去拿密钥");
    note.append(a);
    const line = document.createElement("div");
    line.className = "row";
    const input = document.createElement("input");
    input.type = k.plain ? "text" : "password"; input.autocomplete = "off"; input.spellcheck = false;
    input.placeholder = k.plain ? (k.value || t("留空表示不用")) : k.set ? t("粘贴新密钥可更换") : t("把密钥粘贴到这里");
    if (k.plain && k.value) input.value = k.value;
    input.style.cssText = "flex:1;min-width:0";
    const btn = document.createElement("button");
    btn.type = "button"; btn.textContent = t("保存");
    const msg = document.createElement("p");
    msg.className = "note";
    msg.style.margin = "4px 0 0";
    btn.onclick = async () => {
      if (!input.value.trim() && !k.plain) { msg.textContent = t("先把密钥粘贴进来"); return; }
      btn.disabled = true;
      msg.textContent = t("正在向这家服务确认密钥能不能用…");
      try {
        const r = await fetch("/api/keys", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: k.id, value: input.value }) });
        const d = await r.json();
        if (d.error) throw new Error(d.error);
        input.value = "";
        // 模型列表和连接都是页面打开时定下的，密钥有变化就重新加载页面
        if (d.ready) { msg.textContent = t("已保存，正在重新加载…"); setTimeout(() => location.reload(), 800); }
        else { renderKeys(d); }
      } catch (err) {
        msg.textContent = t("没有保存：") + tMsg(err.message);
      } finally {
        btn.disabled = false;
      }
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") btn.click(); });
    line.append(input, btn);
    row.append(head, note, line, msg);
    list.append(row);
  }
}
$("keys-toggle").addEventListener("click", () => ($("keys-body").hidden = !$("keys-body").hidden));

fetch("/api/keys").then((r) => r.json()).then((status) => {
  keysWereReady = status.ready;
  renderKeys(status);
  if (status.local) $("keys-summary").textContent = t("正在用本机的 Ollama（{0}），不需要密钥。想要更好的效果可以再填一个密钥。", status.local.model);
  if (!status.ready) $("keys-body").hidden = false;
  if (!status.ready) {
    setState(t("先在右边的“服务和密钥”里填好密钥"), "listening");
    // 还不能对话，但先让角色出来：第一次打开的人看到的不该是一块黑屏。粒子角色还可以先打字让它变形玩
    fetch("/api/characters").then((r) => r.json()).then((d) => {
      if (!d.default || character) return;
      character = d.default;
      window.voice.character = d.default;
      window.avatar?.setCharacter?.(d.default);
      $("form-row").hidden = d.default.kind !== "particles";
    }).catch(() => {});
    return;
  }
  return connect();
}).catch(() => setState(t("连不上服务，请确认已运行 npm start"), "listening"));
