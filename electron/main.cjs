// 桌面角色：一个透明、没有边框、总在最前面的小窗口，里面只有角色。
// 角色可以拖着走；鼠标不在角色身上时点击会穿过去，不挡桌面上的操作。
// 对话、渲染都还是原来那套网页（http://localhost:3210/?pet=1），这里只负责窗口。
const { app, BrowserWindow, ipcMain, Menu, Tray, screen, session, nativeImage } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const { spawn } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const PORT = Number(process.env.PORT || 3210);
const ORIGIN = `http://localhost:${PORT}`;
const STATE = path.join(ROOT, "data", "pet-window.json");
const SIZES = { small: [260, 320], medium: [360, 440], large: [520, 620] };
const ZH = () => app.getLocale().toLowerCase().startsWith("zh");
const L = (zh, en) => (ZH() ? zh : en);

// 浏览器的数据（记住的设置等）放在项目的 data 目录里，和密钥、记忆在一起，不进版本库
app.setPath("userData", path.join(ROOT, "data", "electron"));
// 他开口说话不需要先点一下页面
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

let win = null, settings = null, tray = null, server = null, dragTimer = null, quitting = false;
let roamBack = null; // 遨游时记下小窗口原来的位置，游完回到这里
let state = { size: "medium" };
try { state = { ...state, ...JSON.parse(fs.readFileSync(STATE, "utf8")) }; } catch {}
if (!SIZES[state.size]) state.size = "medium";
const saveState = () => { try { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(state)); } catch {} };

// ---------- 服务：已经开着就用现成的，没开就自己启动一个 ----------
const serverUp = () => new Promise((resolve) => {
  const req = http.get(`${ORIGIN}/api/info`, { timeout: 1500 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  req.on("error", () => resolve(false));
  req.on("timeout", () => { req.destroy(); resolve(false); });
});
// 服务的输出追加到 logs/server.log，出问题时能查
function startServer() {
  fs.mkdirSync(path.join(ROOT, "logs"), { recursive: true });
  const out = fs.openSync(path.join(ROOT, "logs", "server.log"), "a");
  // 用桌面程序自己带的 Node 来跑服务，所以别人的电脑上不用另外装 Node
  server = spawn(process.execPath, ["--env-file-if-exists=.env", "server.mjs"], { cwd: ROOT, stdio: ["ignore", out, out], windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  server.on("exit", (code) => {
    server = null;
    try { fs.closeSync(out); } catch {}
    if (quitting) return;
    // 意外退出：两秒后重启，起来以后重新加载角色（不然窗口是空的，看起来像消失了）
    fs.appendFileSync(path.join(ROOT, "logs", "server.log"), `\n[${new Date().toISOString()}] 服务退出（代码 ${code}），正在重启\n`);
    setTimeout(async () => { if (!quitting && (await ensureServer())) { win?.webContents.reload(); settings?.webContents.reload(); } }, 2000);
  });
}
async function ensureServer() {
  if (await serverUp()) return true;
  startServer();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await serverUp()) return true;
    if (!server) return false;
  }
  return false;
}

// ---------- 窗口的位置 ----------
function placeFor([w, h]) {
  const area = screen.getPrimaryDisplay().workArea;
  let x = state.x, y = state.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) { x = area.x + area.width - w - 24; y = area.y + area.height - h - 24; }
  // 存下来的位置如果已经不在任何一块屏幕里（换了显示器），拉回到最近的那块屏幕上
  const a = screen.getDisplayMatching({ x, y, width: w, height: h }).workArea;
  x = Math.min(Math.max(x, a.x - w / 2), a.x + a.width - w / 2);
  y = Math.min(Math.max(y, a.y), a.y + a.height - h / 2);
  return { x: Math.round(x), y: Math.round(y), width: w, height: h };
}

function createPet() {
  win = new BrowserWindow({
    ...placeFor(SIZES[state.size]),
    transparent: !process.env.HOLO_PET_OPAQUE, frame: false, resizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, backgroundColor: "#00000000", title: "Weiguang",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, "screen-saver"); // 这一层能盖在"无边框全屏"的游戏上；独占全屏盖不了
  win.setIgnoreMouseEvents(true, { forward: true }); // 默认让点击穿过去；鼠标移到角色身上时页面会通知改回来
  win.webContents.on("did-fail-load", (_e, code) => { if (code !== -3) setTimeout(async () => { if (await ensureServer()) win?.webContents.reload(); }, 2500); });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(ORIGIN + "/")) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.once("ready-to-show", () => win.showInactive());
  // 每次页面加载完，把"电脑助手"的开关告诉页面（以桌面程序这边记的为准）
  win.webContents.on("did-finish-load", () => setTimeout(() => win?.webContents.send("pet:cmd", state.agent ? "agent:1" : "agent:0"), 800));
  win.on("closed", () => { win = null; if (!quitting) app.quit(); });
  win.loadURL(`${ORIGIN}/?pet=1${process.env.HOLO_PET_QUERY || ""}`); // 调试时可以在后面加参数，比如 &n=20000

  // 调试用：设了 HOLO_PET_SHOT 就在几秒后把窗口里的画面存成图片（只截这个窗口自己，不截屏幕）
  if (process.env.HOLO_PET_CMD) setTimeout(() => win?.webContents.send("pet:cmd", process.env.HOLO_PET_CMD), 3500); // 调试用：启动后自动发一个菜单指令
  // 调试用：HOLO_PET_EVAL 指向一个脚本文件，几秒后在页面里运行它，把结果写到 HOLO_PET_EVAL_OUT
  if (process.env.HOLO_PET_EVAL) {
    setTimeout(async () => {
      let out;
      try { out = await win.webContents.executeJavaScript(fs.readFileSync(process.env.HOLO_PET_EVAL, "utf8")); } catch (e) { out = "ERR " + e.message; }
      fs.writeFileSync(process.env.HOLO_PET_EVAL_OUT, typeof out === "string" ? out : JSON.stringify(out));
      quitting = true; app.quit();
    }, Number(process.env.HOLO_PET_EVAL_DELAY || 5000));
  }
  if (process.env.HOLO_PET_SHOT) {
    setTimeout(async () => {
      try { fs.writeFileSync(process.env.HOLO_PET_SHOT, (await win.webContents.capturePage()).toPNG()); } catch {}
      if (process.env.HOLO_PET_SHOT_QUIT) { quitting = true; app.quit(); }
    }, Number(process.env.HOLO_PET_SHOT_DELAY || 7000));
  }
}

function openSettings() {
  if (settings) return settings.focus();
  settings = new BrowserWindow({ width: 1120, height: 860, autoHideMenuBar: true, title: L("微光 · 设置", "Weiguang · Settings") });
  settings.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  settings.loadURL(`${ORIGIN}/`);
  // 设置页关掉后让桌面上的角色重新读一遍设置（换了角色、音色等）
  settings.on("closed", () => { settings = null; win?.webContents.reload(); });
}

function setSize(name) {
  if (!SIZES[name] || !win) return;
  const [w, h] = SIZES[name], b = win.getBounds();
  // 以脚下的中点为准放大缩小，角色不会"跳"到别处
  state = { ...state, size: name, x: Math.round(b.x + b.width / 2 - w / 2), y: b.y + b.height - h };
  win.setBounds(placeFor([w, h]));
  saveState();
}

function menuTemplate() {
  return [
    listening
      ? { label: L("停止收听（关掉麦克风）", "Stop listening (mic off)"), click: stopListening }
      : { label: L("开始对话", "Start talking"), click: () => win?.webContents.send("pet:cmd", "start") },
    { label: L("变成鲲，在桌面上游一圈", "Become the Kun and roam the desktop"), click: () => win?.webContents.send("pet:cmd", "kun") },
    { type: "separator" },
    { label: L("电脑助手（允许他开网页、开程序、调音量）", "Computer assistant (let it open sites, apps, adjust volume)"), type: "checkbox", checked: !!state.agent,
      click: (item) => { state.agent = item.checked; saveState(); win?.webContents.send("pet:cmd", state.agent ? "agent:1" : "agent:0"); } },
    { type: "separator" },
    { label: L("大小", "Size"), submenu: [["small", L("小", "Small")], ["medium", L("中", "Medium")], ["large", L("大", "Large")]].map(([k, label]) => ({ label, type: "radio", checked: state.size === k, click: () => setSize(k) })) },
    { label: win?.isVisible() ? L("隐藏", "Hide") : L("显示", "Show"), click: () => (win?.isVisible() ? win.hide() : win?.showInactive()) },
    { label: L("设置…", "Settings…"), click: openSettings },
    { type: "separator" },
    { label: L("退出", "Quit"), click: () => { quitting = true; app.quit(); } },
  ];
}

// 托盘图标：一个蓝色的小圆点（直接画出来，不带图片文件）
function trayIcon() {
  const S = 32, buf = Buffer.alloc(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const d = Math.hypot(x - 15.5, y - 15.5), a = Math.max(0, Math.min(1, 13 - d)), i = (y * S + x) * 4;
    buf[i] = 255 * a; buf[i + 1] = 200 * a; buf[i + 2] = 108 * a; buf[i + 3] = 255 * a; // BGRA，已经乘过透明度
  }
  return nativeImage.createFromBitmap(buf, { width: S, height: S, scaleFactor: 2 });
}

// 停止收听：桌面角色和设置窗口里的麦克风都关掉（两个窗口都可能在听）
let listening = false;
function stopListening() {
  win?.webContents.send("pet:cmd", "stop");
  settings?.webContents.executeJavaScript("window.stopMic && window.micIsOn && window.micIsOn() && window.stopMic()").catch(() => {});
  listening = false;
  tray?.setToolTip(L("微光", "Weiguang"));
}

// ---------- 页面发来的消息（只认桌面角色那个窗口发的） ----------
ipcMain.on("pet:listening", (e, on) => { if (!fromPet(e)) return; listening = !!on; tray?.setToolTip(on ? L("微光 · 正在听", "Weiguang · listening") : L("微光", "Weiguang")); });
const fromPet = (e) => win && e.sender === win.webContents;
ipcMain.on("pet:ignore", (e, v) => { if (fromPet(e)) win.setIgnoreMouseEvents(!!v, { forward: true }); });
ipcMain.on("pet:menu", (e) => { if (fromPet(e)) Menu.buildFromTemplate(menuTemplate()).popup({ window: win }); });
// 遨游：窗口铺满它所在的那块屏幕（仍然透明、点击全部穿透），游完缩回原处
ipcMain.on("pet:roam", (e, on) => {
  if (!fromPet(e)) return;
  if (on && !roamBack) {
    clearInterval(dragTimer); dragTimer = null;
    roamBack = win.getBounds();
    const full = screen.getDisplayMatching(roamBack).bounds;
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setResizable(true);
    win.setBounds(full);
    win.setResizable(false);
    win.webContents.send("pet:roam-geom", { x: roamBack.x - full.x, y: roamBack.y - full.y, w: roamBack.width, h: roamBack.height, fullW: full.width, fullH: full.height });
  } else if (!on && roamBack) {
    win.setResizable(true);
    win.setBounds(roamBack);
    win.setResizable(false);
    roamBack = null;
    win.webContents.send("pet:roam-geom", null);
  }
});
ipcMain.on("pet:drag", (e, on) => {
  if (!fromPet(e) || roamBack) return;
  clearInterval(dragTimer); dragTimer = null;
  const [w, h] = SIZES[state.size];
  if (on) {
    const c = screen.getCursorScreenPoint(), b = win.getBounds(), off = { x: c.x - b.x, y: c.y - b.y };
    dragTimer = setInterval(() => {
      if (!win) return clearInterval(dragTimer);
      const p = screen.getCursorScreenPoint();
      win.setBounds({ x: p.x - off.x, y: p.y - off.y, width: w, height: h }); // 每次都带上大小：有的缩放比例下只改位置会让窗口慢慢变大
    }, 16);
  } else {
    const b = win.getBounds();
    state = { ...state, x: b.x, y: b.y };
    saveState();
  }
});

// ---------- 启动 ----------
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => win?.showInactive());
  app.whenReady().then(async () => {
    // 麦克风、摄像头：只给我们自己的页面，别的一律不给
    const ours = (url) => { try { return new URL(url).origin === ORIGIN; } catch { return false; } };
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => cb(permission === "media" && ours(details.requestingUrl || wc.getURL())));
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => permission === "media" && ours(origin));
    if (!(await ensureServer())) { console.error("服务没有启动成功 / the local server did not start"); quitting = true; return app.quit(); }
    createPet();
    // 还没有任何能对话的模型（没填密钥、也没开 Ollama）：直接打开设置页，告诉用户下一步
    http.get(`${ORIGIN}/api/keys`, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { try { if (!JSON.parse(b).ready) openSettings(); } catch {} }); }).on("error", () => {});
    tray = new Tray(trayIcon());
    tray.setToolTip(L("微光", "Weiguang"));
    tray.on("click", () => (win?.isVisible() ? win.hide() : win?.showInactive()));
    tray.on("right-click", () => tray.popUpContextMenu(Menu.buildFromTemplate(menuTemplate())));
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => { quitting = true; clearInterval(dragTimer); if (server) { try { server.kill(); } catch {} } });
}
