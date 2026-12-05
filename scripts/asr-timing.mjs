// 测量识别服务在"用户说完"之后，各条消息分别在什么时候到达。
// 运行：node --env-file=.env scripts/asr-timing.mjs
import WebSocket from "ws";

const RATE = 16000, FRAME = 640;
const CASES = [
  ["zh", "7a5d4663-88ae-47b7-808e-8f9b9ee4127b", "你好呀，今天天气不错，你觉得我下午去做点什么好？"],
  ["zh", "7a5d4663-88ae-47b7-808e-8f9b9ee4127b", "我想问一下，周末有什么好看的电影吗？"],
  ["en", "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4", "Hey, I just finished work. What do you think I should cook for dinner tonight?"],
];

async function synth(text, lang, voice) {
  const r = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST",
    headers: { "X-API-Key": process.env.CARTESIA_API_KEY, "Cartesia-Version": "2024-11-13", "Content-Type": "application/json" },
    body: JSON.stringify({ model_id: "sonic-3", transcript: text, language: lang, voice: { mode: "id", id: voice }, output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: RATE } }),
  });
  if (!r.ok) throw new Error("合成失败 " + r.status);
  return Buffer.from(await r.arrayBuffer());
}

/** 合成语音末尾可能带静音，找出真正有声音的最后位置（毫秒）。 */
function voicedEndMs(pcm) {
  let last = 0;
  for (let i = 0; i + FRAME <= pcm.length; i += FRAME) {
    let sq = 0;
    for (let k = 0; k < FRAME; k += 2) { const v = pcm.readInt16LE(i + k) / 32768; sq += v * v; }
    if (Math.sqrt(sq / (FRAME / 2)) > 0.01) last = i + FRAME;
  }
  return (last / 2 / RATE) * 1000;
}

function run(pcm, lang, endpointing) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `wss://api.deepgram.com/v1/listen?model=nova-3&language=${lang}&encoding=linear16&sample_rate=${RATE}&channels=1&interim_results=true&endpointing=${endpointing}&vad_events=true&punctuate=true`,
      { headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}` } });
    const endMs = voicedEndMs(pcm);
    const silence = Buffer.alloc(FRAME);
    let off = 0, t0 = null, timer = null;
    const events = [];
    ws.on("open", () => {
      t0 = performance.now();
      // 按真实时钟补帧：定时器不准时一次多送几帧，保证送出的音频时长等于流逝的时间
      timer = setInterval(() => {
        const due = Math.floor((performance.now() - t0) / 20) * FRAME;
        while (off < due) {
          ws.send(off < pcm.length ? pcm.subarray(off, off + FRAME) : silence);
          off += FRAME;
        }
        if (performance.now() - t0 > endMs + 2500) { clearInterval(timer); ws.close(); resolve(events); }
      }, 10);
    });
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type !== "Results") return;
      const text = m.channel?.alternatives?.[0]?.transcript ?? "";
      if (!text && !m.speech_final) return;
      events.push({ 说完后毫秒: Math.round(performance.now() - t0 - endMs), 类型: m.speech_final ? "说完判定" : m.is_final ? "片段确定" : "临时", 文字: text.slice(-22) });
    });
    ws.on("error", reject);
  });
}

for (const [lang, voice, text] of CASES) {
  const pcm = await synth(text, lang, voice);
  for (const ep of [300, 150]) {
    console.log(`\n【${lang}】"${text}"  静音判定 ${ep}ms`);
    const ev = await run(pcm, lang, ep);
    console.table(ev.filter((e) => e.说完后毫秒 > -900));
  }
}
