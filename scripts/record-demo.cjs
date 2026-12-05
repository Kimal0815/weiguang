// 录演示视频的画面：用 Electron 打开桌面角色页面，一帧一帧地推进并取出画面，存成 PNG。
// 背景和字幕之后再合成（scripts/compose-demo.py）。需要先开着服务（npm start）。
// 运行：node_modules/electron/dist/electron.exe scripts/record-demo.cjs <输出文件夹>
const { app, BrowserWindow, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

app.commandLine.appendSwitch("force-device-scale-factor", "1"); // 按像素算，不受系统缩放影响
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.setPath("userData", path.join(__dirname, "..", "data", "electron-rec"));

const OUT = process.argv.at(-1);
const W = 1280, H = 720;          // 页面大小（相当于一块 1280×720 的"桌面"）
const OW = 1280, OH = 720;        // 输出画面：渲染是 2 倍（2560×1440），缩到这里等于 4 倍超采样
const FPS = 25, DT = 1 / FPS;
// 微光待在桌面右侧的这一块里；变成鲲时游满整个画面
const PET = { x: 830, y: 140, w: 400, h: 480 };

// 分镜：在第几秒做什么
const SCRIPT = [
  { at: 0.0, js: "window.voice.state='idle'" },
  { at: 3.4, js: "window.voice.state='listening'", listen: [3.4, 5.4] },
  { at: 5.6, js: "window.voice.state='idle'; window.voice.actions.push('form:物:龙')" },
  { at: 10.8, js: "window.voice.state='listening'", listen: [10.8, 12.2] },
  { at: 12.4, js: "window.voice.state='idle'; window.voice.actions.push('form:物:吉他')" },
  { at: 17.0, js: "window.voice.state='listening'", listen: [17.0, 18.4] },
  { at: 18.6, js: "window.voice.state='idle'; window.voice.actions.push('form:鲲')" },
];
let END = Number(process.env.REC_END) || 37.0;
let WORDS = ["龙", "吉他"];
// 调试和换分镜用：REC_SCRIPT 指向一个 JSON 文件，可以覆盖 SCRIPT、END、PET、WORDS、roamScale
let ROAM_SCALE = null;
if (process.env.REC_SCRIPT) {
  const o = JSON.parse(fs.readFileSync(process.env.REC_SCRIPT, "utf8"));
  if (o.SCRIPT) SCRIPT.splice(0, SCRIPT.length, ...o.SCRIPT);
  if (o.END) END = o.END;
  if (o.PET) Object.assign(PET, o.PET);
  if (o.WORDS) WORDS = o.WORDS;
  if (o.roamScale) ROAM_SCALE = o.roamScale;
}

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({ width: W, height: H, show: false, frame: false, useContentSize: true, paintWhenInitiallyHidden: true, webPreferences: { backgroundThrottling: false } });
  await win.loadURL("http://localhost:3210/?pet=1&n=100000&q=ultra");
  const js = (code) => win.webContents.executeJavaScript(code);
  // 等页面和角色加载好；把要用的形状先要好（第一次生成要几秒）
  for (let i = 0; i < 60 && !(await js("!!(window.avatar && window.avatar.orb && window.avatar.orb())")); i++) await new Promise((r) => setTimeout(r, 250));
  for (const w of WORDS) {
    const n = await js(`fetch('/api/shape?word=${encodeURIComponent(w)}').then(r=>r.json()).then(d=>{ if(d.parts) window.avatar.addRecipe(${JSON.stringify(w)}, d.parts); return d.parts ? d.parts.length : 0; })`);
    console.log(`形状 ${w}: ${n} 个零件`);
  }
  await js(`window.avatar.setRoam(${JSON.stringify({ ...PET, fullW: W, fullH: H, scale: ROAM_SCALE })}); window.avatar.recBegin(); window.voice.micLevel = 0; true`);
  const frames = Math.round(END * FPS);
  let next = 0;
  const t0 = Date.now();
  for (let f = 0; f < frames; f++) {
    const t = f * DT;
    while (next < SCRIPT.length && SCRIPT[next].at <= t + 1e-6) { await js(SCRIPT[next].js); next++; }
    // 听的时候粒子随"说话声"颤动：用一条起伏的曲线模拟
    const L = SCRIPT.find((s) => s.listen && t >= s.listen[0] && t <= s.listen[1]);
    const mic = L ? Math.max(0, 0.03 + 0.035 * Math.sin(t * 17) * Math.sin(t * 5.3) + 0.02 * Math.sin(t * 31)) : 0;
    const b64 = await js(`window.voice.micLevel = ${mic}; window.avatar.recFrame(${DT}, ${OW}, ${OH})`);
    const img = nativeImage.createFromBitmap(Buffer.from(b64, "base64"), { width: OW, height: OH });
    fs.writeFileSync(path.join(OUT, `f${String(f).padStart(4, "0")}.png`), img.toPNG());
    if (f % 100 === 0) console.log(`第 ${f}/${frames} 帧，${Math.round((Date.now() - t0) / 1000)} 秒`);
  }
  console.log(`完成：${frames} 帧，用时 ${Math.round((Date.now() - t0) / 1000)} 秒`);
  app.quit();
});
