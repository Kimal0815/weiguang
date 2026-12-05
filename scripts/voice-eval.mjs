// 声音客观测评：合成同一段话，测音高、语调起伏、语速、停顿，并用语音识别检验清晰度。
// 运行：node --env-file=.env scripts/voice-eval.mjs [voices|tune]
// 注意：这是测量，不是听感。最终要靠人耳确认。

const RATE = 24000;
const TEXT = "哇，你回来啦！今天过得怎么样？我刚才一直在想，周末我们要不要一起看部电影呀。不过你要是累了，就先休息一下吧。";
const H = { "X-API-Key": process.env.CARTESIA_API_KEY, "Cartesia-Version": "2024-11-13", "Content-Type": "application/json" };

const FEMALE = [
  ["Hua - Sunny Support", "7a5d4663-88ae-47b7-808e-8f9b9ee4127b"],
  ["Mei - Expressive Assistant", "a53c3509-ec3f-425c-a223-977f5f7424dd"],
  ["Jing - Clear Coordinator", "6eb8965c-e295-47bd-a9e4-3eeebb3abcff"],
  ["Yu-Hsin - Service Facilitator", "0f5ac064-30c7-4cf6-8748-d275f682a0d5"],
  ["Lan - Instructor", "bf32f849-7bc9-4b91-8c62-954588efcc30"],
  ["Shuwen - Precision Guide", "f9a4b3a6-b44b-469f-90e3-c8e19bd30e99"],
];

async function synth(voiceId, gen) {
  const r = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST", headers: H,
    body: JSON.stringify({
      model_id: "sonic-3", transcript: TEXT, language: "zh", voice: { mode: "id", id: voiceId },
      output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: RATE },
      ...(gen ? { generation_config: gen } : {}),
    }),
  });
  if (!r.ok) throw new Error(`合成失败 ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return Buffer.from(await r.arrayBuffer());
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function transcribe(pcm) {
  const r = await fetch("https://api.deepgram.com/v1/listen?model=nova-3&language=zh", {
    method: "POST", headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, "Content-Type": "audio/wav" }, body: wav(pcm),
  });
  if (!r.ok) throw new Error(`识别失败 ${r.status}`);
  return (await r.json()).results.channels[0].alternatives[0].transcript;
}

const strip = (s) => s.replace(/[^㐀-鿿A-Za-z0-9]/g, "");
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function analyze(pcm) {
  const x = new Float32Array(pcm.length / 2);
  for (let i = 0; i < x.length; i++) x[i] = pcm.readInt16LE(i * 2) / 32768;
  const N = 1024, HOP = 480; // 43ms 窗，20ms 步进
  const minLag = Math.floor(RATE / 500), maxLag = Math.floor(RATE / 90);
  const rmsAll = [];
  for (let s = 0; s + N <= x.length; s += HOP) {
    let e = 0; for (let i = 0; i < N; i++) e += x[s + i] * x[s + i];
    rmsAll.push(Math.sqrt(e / N));
  }
  const peak = [...rmsAll].sort((a, b) => a - b)[Math.floor(rmsAll.length * 0.95)];
  const gate = peak * 0.1;
  const f0 = [];
  let frame = 0, speechFrames = 0;
  for (let s = 0; s + N <= x.length; s += HOP, frame++) {
    if (rmsAll[frame] < gate) continue;
    speechFrames++;
    let e0 = 0; for (let i = 0; i < N; i++) e0 += x[s + i] * x[s + i];
    let best = 0, bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let c = 0, e1 = 0;
      for (let i = 0; i + lag < N; i++) { c += x[s + i] * x[s + i + lag]; e1 += x[s + i + lag] * x[s + i + lag]; }
      const v = c / Math.sqrt(e0 * e1 + 1e-12);
      if (v > best) { best = v; bestLag = lag; }
    }
    if (best > 0.55) f0.push(RATE / bestLag);
  }
  const sorted = [...f0].sort((a, b) => a - b);
  const q = (p) => sorted[Math.floor((sorted.length - 1) * p)];
  const med = q(0.5);
  const st = f0.map((f) => 12 * Math.log2(f / med));
  const mean = st.reduce((a, b) => a + b, 0) / st.length;
  const sd = Math.sqrt(st.reduce((a, b) => a + (b - mean) ** 2, 0) / st.length);
  const dur = x.length / RATE;
  const speechSec = (speechFrames * HOP) / RATE;
  const voicedRms = rmsAll.filter((r) => r >= gate);
  const db = voicedRms.map((r) => 20 * Math.log10(r));
  const dbMean = db.reduce((a, b) => a + b, 0) / db.length;
  const dbSd = Math.sqrt(db.reduce((a, b) => a + (b - dbMean) ** 2, 0) / db.length);
  return {
    时长秒: +dur.toFixed(1),
    音高Hz: Math.round(med),
    语调起伏半音: +sd.toFixed(2), // 越大越有抑扬顿挫
    音域半音: +(12 * Math.log2(q(0.95) / q(0.05))).toFixed(1),
    语速字每秒: +(strip(TEXT).length / speechSec).toFixed(1),
    停顿占比: +(1 - speechSec / dur).toFixed(2),
    音量起伏dB: +dbSd.toFixed(1),
  };
}

async function measure(label, voiceId, gen) {
  const pcm = await synth(voiceId, gen);
  const heard = await transcribe(pcm);
  const err = editDistance(strip(TEXT), strip(heard)) / strip(TEXT).length;
  return { 配置: label, ...analyze(pcm), 识别错误率: +(err * 100).toFixed(0) + "%" };
}

const mode = process.argv[2] ?? "voices";
const rows = [];
if (mode === "voices") {
  for (const [name, id] of FEMALE) {
    try { rows.push(await measure(name, id)); } catch (e) { console.error(name, e.message); }
  }
} else {
  const id = process.argv[3];
  const variants = [
    ["默认", null],
    ["语速0.9", { speed: 0.9 }],
    ["语速1.1", { speed: 1.1 }],
    ["情绪happy", { emotion: "happy" }],
    ["情绪excited", { emotion: "excited" }],
    ["情绪affectionate", { emotion: "affectionate" }],
    ["情绪calm", { emotion: "calm" }],
  ];
  for (const [name, gen] of variants) {
    try { rows.push(await measure(name, id, gen)); } catch (e) { console.error(name, e.message); }
  }
}
console.table(rows);
