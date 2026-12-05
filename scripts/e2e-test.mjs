// 端到端测试：不用麦克风，假装成浏览器连上服务，
// 用合成语音模拟"用户说话"，检查正常对话和插话打断。
// 运行：npm run e2e

import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import WebSocket from "ws";

const ROOT = path.join(import.meta.dirname, "..");
const PORT = 3299;
const RATE = 16000;
const FRAME = (RATE * 2 * 20) / 1000;
const VOICES = { zh: "0f5ac064-30c7-4cf6-8748-d275f682a0d5", en: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4" };
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 测试用的"用户说话"音频缓存在磁盘上，重复跑测试不再消耗合成额度
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const CACHE = path.join(ROOT, ".cache", "test-audio");
async function synth(text, lang) {
  const file = path.join(CACHE, createHash("sha1").update(lang + "|" + text).digest("hex").slice(0, 16) + ".pcm");
  try { return await readFile(file); } catch {}
  const pcm = await synthFresh(text, lang);
  await mkdir(CACHE, { recursive: true });
  await writeFile(file, pcm);
  return pcm;
}
async function synthFresh(text, lang) {
  const res = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST",
    headers: { "X-API-Key": process.env.CARTESIA_API_KEY, "Cartesia-Version": "2024-11-13", "Content-Type": "application/json" },
    body: JSON.stringify({
      model_id: process.env.CARTESIA_MODEL || "sonic-3", transcript: text, language: lang,
      voice: { mode: "id", id: VOICES[lang] },
      output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: RATE },
    }),
  });
  if (!res.ok) throw new Error(`合成测试语音失败 ${res.status}: ${await res.text()}`);
  return Buffer.from(await res.arrayBuffer());
}

// ---- 启动服务 ----
const child = spawn(process.execPath, [path.join(ROOT, "server.mjs")], { env: { ...process.env, PORT: String(PORT), MEMORY_DIR: path.join(os.tmpdir(), `holo-e2e-memory-${Date.now()}`), LOG_FILE: path.join(ROOT, "logs", "e2e.jsonl"), ...(process.argv.includes("--mock") ? { TTS_PROVIDER: "mock" } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
child.stderr.on("data", (d) => process.stderr.write("[服务] " + d));
await new Promise((resolve, reject) => {
  child.stdout.on("data", (d) => { if (String(d).includes("listening")) resolve(); });
  child.on("exit", (c) => reject(new Error("服务启动失败，退出码 " + c)));
  setTimeout(() => reject(new Error("服务启动超时")), 15000);
});

// ---- 假浏览器 ----
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
const events = []; // {t, type, ...}
const waiters = [];
let audioBytes = 0;
ws.on("message", (data, isBinary) => {
  const ev = isBinary ? { type: "audio", bytes: data.length } : JSON.parse(data.toString());
  ev.t = now();
  if (isBinary) audioBytes += data.length;
  events.push(ev);
  for (const w of [...waiters]) if (w.test(ev)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(ev); }
});
// after：也接受这个时刻之后已经收到的事件（回答可能和"开始一轮"在同一批里到达）
function waitFor(test, label, timeout = 20000, after = null) {
  if (after !== null) {
    const past = events.find((e) => e.t >= after && test(e));
    if (past) return Promise.resolve(past);
  }
  return new Promise((resolve, reject) => {
    const w = { test, resolve };
    waiters.push(w);
    setTimeout(() => { if (waiters.includes(w)) { waiters.splice(waiters.indexOf(w), 1); reject(new Error("等待超时：" + label)); } }, timeout);
  });
}
const send = (o) => ws.send(JSON.stringify(o));

// 像真麦克风一样不停地送帧：有语音送语音，没有就送静音
let queue = Buffer.alloc(0);
let onDrained = null;
let onFirstFrame = null;
const silence = Buffer.alloc(FRAME);
// Windows 的 20ms 定时器实际约 31ms 才触发一次，所以按真实时钟补帧，保证送出的音频和真人语速一致
// --noise=0.02 给所有送出的音频（包括"安静"的部分）混入背景噪音，模拟嘈杂环境。数值是噪音的音量（满幅为 1）
const NOISE = Number((process.argv.find((a) => a.startsWith("--noise=")) ?? "").split("=")[1] ?? 0) || 0;
function withNoise(frame) {
  if (!NOISE) return frame;
  const out = Buffer.from(frame);
  const amp = NOISE * Math.sqrt(3) * 32768;
  for (let i = 0; i + 1 < out.length; i += 2) {
    const v = out.readInt16LE(i) + (Math.random() * 2 - 1) * amp;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), i);
  }
  return out;
}
const pumpT0 = now();
let framesSent = 0;
const pump = setInterval(() => {
  const due = Math.floor((now() - pumpT0) / 20);
  while (framesSent < due) {
    framesSent++;
    if (queue.length) {
      if (onFirstFrame) { onFirstFrame(now()); onFirstFrame = null; }
      ws.send(withNoise(queue.subarray(0, FRAME)));
      queue = queue.subarray(FRAME);
      if (!queue.length && onDrained) { onDrained(now()); onDrained = null; }
    } else ws.send(withNoise(silence));
  }
}, 5);
function say(pcm) {
  return new Promise((resolve) => {
    let startAt = null;
    onFirstFrame = (t) => (startAt = t);
    onDrained = (t) => resolve({ startAt, endAt: t });
    queue = Buffer.from(pcm);
  });
}

const results = [];
let failed = false;
const check = (ok, msg) => { console.log(`  ${ok ? "通过" : "失败"}  ${msg}`); if (!ok) failed = true; };

async function normalTurn(name, lang, text) {
  console.log(`\n【${name}】用户说："${text}"`);
  send({ type: "config", asrLang: lang });
  await waitFor((e) => e.type === "status" && e.asrLang === lang, "识别就绪");
  const pcm = await synth(text, lang);
  const pStart = waitFor((e) => e.type === "turn_start", "开始一轮");
  const pAudio = waitFor((e) => e.type === "audio", "收到语音");
  const { endAt } = await say(pcm);
  const ts = await pStart;
  const first = await pAudio;
  send({ type: "playback_start", id: ts.id });
  // 正式回答的第一段语音（垫话之后）到了，就告诉服务"正式开口了"
  const startMsg = await waitFor((e) => e.type === "audio_start" && e.id === ts.id, "正式回答开始", 20000, ts.t);
  const mainAudio = await waitFor((e) => e.type === "audio", "正式回答的语音", 20000, startMsg.t);
  send({ type: "speech_start", id: ts.id });
  const speechMeasured = mainAudio.t - endAt;
  const lat = await waitFor((e) => e.type === "latency" && e.id === ts.id, "耗时数据", 20000, ts.t);
  const done = await waitFor((e) => e.type === "assistant_done" && e.id === ts.id, "模型说完", 20000, ts.t);
  await waitFor((e) => e.type === "audio_end" && e.id === ts.id, "语音发完", 20000, ts.t);
  send({ type: "playback_end", id: ts.id });
  const measured = first.t - endAt;
  console.log(`  识别成："${ts.user}"`);
  console.log(`  角色答："${done.text}"`);
  console.log(`  提前启动：${lat.early ? "是" : "否"}；第一声是垫话：${lat.filler ? "是" : "否"}`);
  console.log(`  服务端计时：识别 ${lat.asr} | 模型首字 ${lat.llmFirst} | 送去合成 ${lat.ttsSent} | 合成首包 ${lat.ttsFirst - lat.ttsSent} | 说完→开口 ${lat.total}`);
  console.log(`  测试端计时：说完→第一声 ${Math.round(measured)}ms，说完→正式开口 ${Math.round(speechMeasured)}ms`);
  check(ts.user.length > 0, "识别出了文字");
  check(done.text.length > 0, "模型有回答");
  check(/[㐀-鿿]/.test(done.text) === (lang === "zh"), "回答语言与用户一致");
  results.push({ 场景: name, 提前启动: lat.early ? "是" : "否", 垫话: lat.filler ? "是" : "否", 识别: lat.asr, 模型首字: lat.llmFirst, 合成首包: lat.ttsFirst - lat.ttsSent, "说完→开口(服务端)": lat.total, "说完→第一声": Math.round(measured), "说完→正式开口": Math.round(speechMeasured) });
}

async function bargeIn() {
  console.log(`\n【插话打断】`);
  send({ type: "config", asrLang: "zh" });
  await waitFor((e) => e.type === "status" && e.asrLang === "zh", "识别就绪");
  const q = await synth("给我讲一个关于小猫的小故事吧。", "zh");
  const cut = await synth("等一下，我想先问你今天星期几。", "zh");
  const pStart = waitFor((e) => e.type === "turn_start", "开始一轮");
  const pAudio = waitFor((e) => e.type === "audio", "收到语音");
  await say(q);
  const ts = await pStart;
  await pAudio;
  send({ type: "playback_start", id: ts.id }); // 假装开始播放，且一直没播完
  // 等角色正式开口（不是垫话）之后再插话，这样才有声音可打断
  const started = await waitFor((e) => e.type === "audio_start" && e.id === ts.id, "正式回答开始", 20000, ts.t);
  await waitFor((e) => e.type === "audio", "正式回答的语音", 20000, started.t);
  await sleep(400);
  const before = audioBytes;
  const pDuck = waitFor((e) => e.type === "duck", "暂停信号", 8000).catch(() => null);
  const pInt = waitFor((e) => e.type === "interrupt" && e.id === ts.id, "打断信号", 10000);
  const pNext = waitFor((e) => e.type === "turn_start" && e.id !== ts.id, "打断后的新一轮", 20000);
  const { startAt } = await say(cut);
  const duck = await pDuck;
  const int = await pInt;
  const tInt = int.t;
  const next = await pNext;
  // 打断之后、新一轮开始之前，不应该再收到任何语音（那只能是被打断那一轮的旧语音）
  const afterInt = events.filter((e) => e.type === "audio" && e.t > tInt + 50 && e.t < next.t).length;
  const nextAudio = await waitFor((e) => e.type === "audio", "新一轮的语音", 20000, next.t);
  const nextDone = await waitFor((e) => e.type === "assistant_done" && e.id === next.id, "新一轮说完", 20000, next.t);
  send({ type: "playback_start", id: next.id });
  await waitFor((e) => e.type === "audio_end" && e.id === next.id, "新一轮语音发完", 20000, next.t);
  send({ type: "playback_end", id: next.id });
  const duckMs = duck ? Math.round(duck.t - startAt) : null;
  const intMs = Math.round(tInt - startAt);
  console.log(`  开口后 ${duckMs === null ? "未收到" : duckMs + "ms"} 收到"暂停播放"，${intMs}ms 收到"完全打断"`);
  console.log(`  打断后识别成："${next.user}"`);
  console.log(`  角色答："${nextDone.text}"`);
  check(duck !== null, "插话时先收到暂停信号");
  check(afterInt === 0, `打断后不再收到旧语音（打断后收到 ${afterInt} 段）`);
  check(next.user.includes("星期") || next.user.length > 3, "打断后的话被正确接上");
  check(nextAudio !== null, "打断后角色重新开口");
  results.push({ 场景: "插话打断", "开口→暂停": duckMs, "开口→完全打断": intMs });
  void before;
}

try {
  const hello = await waitFor((e) => e.type === "hello", "服务问候").catch(() => events.find((e) => e.type === "hello"));
  console.log(`服务已连接。模型 ${hello?.model}`);
  await normalTurn("中文对话", "zh", "你好呀，你叫什么名字？");
  await normalTurn("英文对话", "en", "Hi there! What should I have for lunch today?");
  await bargeIn();
  console.log("\n===== 汇总 =====");
  console.table(results);
} catch (e) {
  failed = true;
  console.error("\n测试中断：", e.message);
  console.error("最近的事件：", events.slice(-8).map((e) => e.type + (e.message ? ":" + e.message : "")).join(" → "));
} finally {
  clearInterval(pump);
  ws.close();
  child.kill();
  console.log(failed ? "\n结果：有失败项" : "\n结果：全部通过");
  process.exit(failed ? 1 : 0);
}
