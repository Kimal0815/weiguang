// 手机显示页：不对话、不出声，只把主页面传来的角色状态画出来。
// avatar.js 和主页面用的是同一份，它从 window.voice 读状态。
window.voice = { state: "idle", emotion: "neutral", actions: [], character: null, mouthRemote: { aa: 0, ih: 0, ou: 0 } };

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem("display." + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("display." + k, v); } catch {} },
};

// ---- 接收状态 ----
let characterId = null;
let lastMsg = 0;
function connect() {
  const ws = new WebSocket(`ws://${location.host}/mirror?role=view`);
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    lastMsg = performance.now();
    if (m.t === "s") {
      window.voice.state = m.state;
      window.voice.emotion = m.emotion;
      window.voice.mouthRemote = { aa: m.mouth[0], ih: m.mouth[1], ou: m.mouth[2] };
      for (const a of m.actions ?? []) window.voice.actions.push(a);
      window.voice.attention = m.att ? { x: m.att[0], y: m.att[1] } : null;
      window.voice.wind = m.wind || 0;
      window.voice.weather = m.weather ?? null;
      window.voice.sceneHidesCharacter = m.hide !== false;
      window.voice.holo = Boolean(m.holo);
      window.voice.mirrorEmotion = m.mirror ?? null;
    } else if (m.t === "c" && m.character && m.character.id + m.character.modelUrl !== characterId) {
      characterId = m.character.id + m.character.modelUrl;
      window.voice.character = m.character;
      window.avatar?.setCharacter?.(m.character); // avatar.js 还没加载完时，它启动后会自己读 window.voice.character
    }
  };
  ws.onclose = () => setTimeout(connect, 1500);
  ws.onerror = () => {};
}
connect();
// 主页面没开或断了：闭上嘴，提示一下
setInterval(() => {
  const stale = performance.now() - lastMsg > 2000;
  if (stale) { window.voice.mouthRemote = { aa: 0, ih: 0, ou: 0 }; window.voice.state = "idle"; }
  $("status").textContent = stale ? t("没收到电脑的信号。请在电脑上打开对话页面。") : t("已连接。点一下屏幕显示或隐藏这排按钮");
}, 1000);

// ---- 画面翻转：玻璃反射出来的画面是镜像的，按手机摆放的方向选一种 ----
const flip = { x: store.get("flipX") === "1", y: store.get("flipY") === "1" };
function applyFlip() {
  $("avatar").style.transform = `scale(${flip.x ? -1 : 1}, ${flip.y ? -1 : 1})`;
  $("flip-x").classList.toggle("on", flip.x);
  $("flip-y").classList.toggle("on", flip.y);
}
$("flip-x").onclick = () => { flip.x = !flip.x; store.set("flipX", flip.x ? "1" : "0"); applyFlip(); };
$("flip-y").onclick = () => { flip.y = !flip.y; store.set("flipY", flip.y ? "1" : "0"); applyFlip(); };
applyFlip();

// ---- 半身 / 全身（avatar.js 自己给 #framing 绑了切换，这里只负责记住选择） ----
let full = store.get("full") === "1";
$("framing").addEventListener("click", () => { full = !full; store.set("full", full ? "1" : "0"); });
window.addEventListener("load", () => {
  const wait = setInterval(() => {
    if (!window.avatar?.setFraming) return;
    clearInterval(wait);
    if (full) { window.avatar.setFraming("full"); $("framing").textContent = t("切换到半身"); }
  }, 200);
});

// ---- 全屏、按钮栏的显示隐藏、尽量不让屏幕熄灭 ----
$("fs").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => {}));
let hideTimer = setTimeout(() => $("bar").classList.add("hide"), 6000);
$("avatar").addEventListener("click", () => {
  clearTimeout(hideTimer);
  const hidden = $("bar").classList.toggle("hide");
  if (!hidden) hideTimer = setTimeout(() => $("bar").classList.add("hide"), 6000);
});
$("bar").addEventListener("click", () => { clearTimeout(hideTimer); hideTimer = setTimeout(() => $("bar").classList.add("hide"), 6000); });
// 屏幕常亮接口只在 https 或本机地址下可用；局域网地址用不了，要在手机系统设置里把自动锁屏关掉
async function keepAwake() { try { await navigator.wakeLock?.request("screen"); } catch {} }
keepAwake();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(); });
