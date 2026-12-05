// 把合成好的帧（scripts/compose-demo.py 的 frames/）编成标准 MP4（H.264），不需要另装 ffmpeg。
// 做法：在一个看不见的窗口里用浏览器自带的视频编码器（WebCodecs）逐帧编码，每帧的时间是精确的 1/25 秒，
// 不受电脑快慢影响；编好的数据在这里封装成普通的 MP4（索引放在文件开头，所有播放器和视频网站都认）。
// 需要先开着服务（npm start）：编码器只在 http://localhost 这样的页面里可用。
// 运行：node_modules/electron/dist/electron.exe scripts/encode-video.cjs <frames 文件夹> <输出.mp4>
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const [DIR, OUT] = process.argv.slice(-2);
const FPS = 25, BITRATE = 8_000_000, GOP = 50; // 每 2 秒一个关键帧，方便拖进度条

const PAGE_JS = `
window.enc = null; window.out = []; window.desc = null; window.err = null;
window.setup = (w, h) => {
  enc = new VideoEncoder({
    output: (chunk, meta) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); out.push([chunk.type === "key", b]); if (meta && meta.decoderConfig && meta.decoderConfig.description && !desc) desc = new Uint8Array(meta.decoderConfig.description); },
    error: (e) => { err = String(e); },
  });
  enc.configure({ codec: "avc1.640028", width: w, height: h, bitrate: ${BITRATE}, framerate: ${FPS}, latencyMode: "quality", avc: { format: "avc" } });
  return true;
};
window.frame = async (b64, i) => {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
  const f = new VideoFrame(bmp, { timestamp: Math.round(i * 1e6 / ${FPS}), duration: Math.round(1e6 / ${FPS}) });
  enc.encode(f, { keyFrame: i % ${GOP} === 0 });
  f.close(); bmp.close();
  if (enc.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 5));
  return err;
};
window.take = () => { const b = out.splice(0); return b.map(([k, d]) => { let s = ""; for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000)); return [k, btoa(s)]; }); };
window.flush = async () => { await enc.flush(); return err; };
window.getDesc = () => { let s = ""; for (const x of desc) s += String.fromCharCode(x); return btoa(s); };
true;`;

// ---------- MP4 封装 ----------
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (type, ...parts) => { const body = Buffer.concat(parts.flat()); return Buffer.concat([u32(body.length + 8), Buffer.from(type, "latin1"), body]); };
const full = (type, version, flags, ...parts) => box(type, Buffer.from([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts);
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32);

function mp4(samples, avcC, w, h) {
  const n = samples.length, TS = FPS * 1000, durMs = Math.round((n / FPS) * 1000);
  const ftyp = box("ftyp", Buffer.from("isom", "latin1"), u32(512), Buffer.from("isomiso2avc1mp41", "latin1"));
  const build = (dataStart) => {
    const stsd = full("stsd", 0, 0, u32(1), box("avc1",
      Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(w), u16(h), u32(0x480000), u32(0x480000), u32(0), u16(1), Buffer.alloc(32), u16(0x18), u16(0xffff),
      box("avcC", avcC)));
    const stts = full("stts", 0, 0, u32(1), u32(n), u32(TS / FPS));
    const keys = samples.map((s, i) => (s.key ? i + 1 : 0)).filter(Boolean);
    const stss = full("stss", 0, 0, u32(keys.length), keys.map(u32));
    const stsc = full("stsc", 0, 0, u32(1), u32(1), u32(n), u32(1));
    const stsz = full("stsz", 0, 0, u32(0), u32(n), samples.map((s) => u32(s.data.length)));
    const stco = full("stco", 0, 0, u32(1), u32(dataStart));
    const stbl = box("stbl", stsd, stts, stss, stsc, stsz, stco);
    const minf = box("minf", full("vmhd", 0, 1, Buffer.alloc(8)), box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))), stbl);
    const mdia = box("mdia",
      full("mdhd", 0, 0, u32(0), u32(0), u32(TS), u32(n * (TS / FPS)), u16(0x55c4), u16(0)),
      full("hdlr", 0, 0, u32(0), Buffer.from("vide", "latin1"), Buffer.alloc(12), Buffer.from("VideoHandler\0", "latin1")),
      minf);
    const tkhd = full("tkhd", 0, 3, u32(0), u32(0), u32(1), u32(0), u32(durMs), Buffer.alloc(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(w << 16), u32(h << 16));
    const mvhd = full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(durMs), u32(0x10000), u16(0x100), Buffer.alloc(10), MATRIX, Buffer.alloc(24), u32(2));
    return box("moov", mvhd, box("trak", tkhd, mdia));
  };
  // 索引放在前面：先算出索引有多长，才知道数据从哪里开始
  const moovLen = build(0).length;
  const moov = build(ftyp.length + moovLen + 8);
  const mdatBody = Buffer.concat(samples.map((s) => s.data));
  return Buffer.concat([ftyp, moov, u32(mdatBody.length + 8), Buffer.from("mdat", "latin1"), mdatBody]);
}

app.whenReady().then(async () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".png")).sort();
  const first = fs.readFileSync(path.join(DIR, files[0]));
  const W = first.readUInt32BE(16), H = first.readUInt32BE(20);
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadURL("http://localhost:3210/_blank-for-encoder"); // 任意本机页面都行（404 也可以），只要是安全来源
  const js = (code) => win.webContents.executeJavaScript(code);
  await js(PAGE_JS);
  await js(`setup(${W}, ${H})`);
  const samples = [];
  const collect = async () => { for (const [key, b64] of await js("take()")) samples.push({ key, data: Buffer.from(b64, "base64") }); };
  const t0 = Date.now();
  for (let i = 0; i < files.length; i++) {
    const err = await js(`frame("${fs.readFileSync(path.join(DIR, files[i])).toString("base64")}", ${i})`);
    if (err) throw new Error(err);
    if (i % 25 === 0) await collect();
  }
  const err = await js("flush()");
  if (err) throw new Error(err);
  await collect();
  const avcC = Buffer.from(await js("getDesc()"), "base64");
  fs.writeFileSync(OUT, mp4(samples, avcC, W, H));
  console.log(`完成：${samples.length} 帧（${(samples.length / FPS).toFixed(2)} 秒），${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB，用时 ${Math.round((Date.now() - t0) / 1000)} 秒`);
  app.quit();
});
