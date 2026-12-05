// 延迟基线测试：不用麦克风，测出三段链路各自的耗时。
// 流程：Cartesia 合成一句"用户说的话" → 按真实语速送进 Deepgram 识别
//       → Claude 流式回答 → Cartesia 合成回答的第一句。
// 运行：npm run baseline

import Anthropic from "@anthropic-ai/sdk";
import WebSocket from "ws";

const SAMPLE_RATE = 16000;
const CARTESIA_VERSION = "2024-11-13";
const TTS_MODEL = process.env.CARTESIA_MODEL || "sonic-3";
const ASR_MODEL = process.env.DEEPGRAM_MODEL || "nova-3";
const LLM_MODEL = process.env.CLAUDE_MODEL || "claude-haiku-5-5";
const ENDPOINTING_MS = 300; // Deepgram 判定"说完了"所需的静音时长

const VOICES = {
  zh: "0f5ac064-30c7-4cf6-8748-d275f682a0d5", // Yu-Hsin
  en: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4", // Skylar
};

const CASES = [
  { name: "中文", lang: "zh", asrLang: "zh", text: "你好呀，今天天气不错，你觉得我下午去做点什么好？" },
  { name: "英文", lang: "en", asrLang: "en", text: "Hey, I just finished work. What do you think I should cook for dinner tonight?" },
  { name: "中文(识别用多语言模式)", lang: "zh", asrLang: "multi", text: "你好呀，今天天气不错，你觉得我下午去做点什么好？" },
];

const SYSTEM = `你是一个桌面上的虚拟伙伴，性格开朗、说话自然。
规则：用用户说的语言回答；每次只说一到两句短句，像聊天一样；不要用表情符号、列表或任何标记符号，因为你的话会被读出来。`;

const now = () => performance.now();
const ms = (n) => `${Math.round(n)}ms`;

/** Cartesia 流式合成。返回 PCM 数据和首包耗时。 */
async function tts(text, lang) {
  const t0 = now();
  const res = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST",
    headers: {
      "X-API-Key": process.env.CARTESIA_API_KEY,
      "Cartesia-Version": CARTESIA_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model_id: TTS_MODEL,
      transcript: text,
      voice: { mode: "id", id: VOICES[lang] },
      language: lang,
      output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: SAMPLE_RATE },
    }),
  });
  if (!res.ok) throw new Error(`Cartesia ${res.status}: ${await res.text()}`);
  let firstByte = null;
  const chunks = [];
  for await (const chunk of res.body) {
    if (firstByte === null) firstByte = now() - t0;
    chunks.push(Buffer.from(chunk));
  }
  const pcm = Buffer.concat(chunks);
  return { pcm, firstByte, total: now() - t0, audioSec: pcm.length / 2 / SAMPLE_RATE };
}

/** 把 PCM 按真实语速送进 Deepgram，量"说完 → 拿到最终文字"的时间。 */
function asr(pcm, asrLang) {
  return new Promise((resolve, reject) => {
    const url =
      `wss://api.deepgram.com/v1/listen?model=${ASR_MODEL}&language=${asrLang}` +
      `&encoding=linear16&sample_rate=${SAMPLE_RATE}&channels=1` +
      `&interim_results=true&endpointing=${ENDPOINTING_MS}&punctuate=true`;
    const ws = new WebSocket(url, { headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}` } });
    const FRAME = (SAMPLE_RATE * 2 * 20) / 1000; // 20ms 一帧
    const silence = Buffer.alloc(FRAME);
    let offset = 0;
    let speechEnd = null; // 语音送完的时刻
    let lastInterimAt = null; // 最后一次文字更新的时刻
    let finalText = "";
    let latestText = "";
    let timer = null;
    const tConnect = now();
    let connectMs = null;

    const finish = (reason) => {
      clearInterval(timer);
      try { ws.send(JSON.stringify({ type: "CloseStream" })); ws.close(); } catch {}
      resolve({
        text: finalText || latestText,
        connectMs,
        // 说完到最终结果（含 Deepgram 等待静音的时间）
        finalizeMs: now() - speechEnd,
        // 说完到文字不再变化（如果自己做断句，可以逼近这个数）
        lastTextMs: lastInterimAt !== null ? lastInterimAt - speechEnd : null,
        reason,
      });
    };

    ws.on("open", () => {
      connectMs = now() - tConnect;
      // 按真实时钟补帧：Windows 的 20ms 定时器实际约 31ms 触发一次，逐次送一帧会比真人语速慢
      const t0 = now();
      let frames = 0;
      timer = setInterval(() => {
        const due = Math.floor((now() - t0) / 20);
        while (frames < due) {
          frames++;
          if (offset < pcm.length) {
            ws.send(pcm.subarray(offset, offset + FRAME));
            offset += FRAME;
            if (offset >= pcm.length) speechEnd = now();
          } else {
            ws.send(silence); // 真实麦克风在人停下后仍在送静音
            if (now() - speechEnd > 4000) { finish("超时"); return; }
          }
        }
      }, 5);
    });
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type !== "Results") return;
      const t = msg.channel?.alternatives?.[0]?.transcript ?? "";
      if (t) {
        if (msg.is_final) finalText += t;
        latestText = finalText + (msg.is_final ? "" : t);
        if (speechEnd !== null) lastInterimAt = now();
      }
      if (msg.speech_final && speechEnd !== null && finalText) finish("speech_final");
    });
    ws.on("error", reject);
    ws.on("unexpected-response", (_req, res) => reject(new Error(`Deepgram HTTP ${res.statusCode}`)));
  });
}

/** Claude 流式回答，量首字和首句时间。 */
async function llm(client, userText) {
  const t0 = now();
  let firstToken = null;
  let firstSentenceAt = null;
  let firstSentence = "";
  let full = "";
  const stream = client.messages.stream({
    model: LLM_MODEL,
    max_tokens: 300, // 语音回答只要一两句
    thinking: { type: "disabled" },
    output_config: { effort: "low" },
    system: SYSTEM,
    messages: [{ role: "user", content: userText }],
  });
  stream.on("text", (delta) => {
    if (firstToken === null) firstToken = now() - t0;
    full += delta;
    if (firstSentenceAt === null) {
      const m = full.match(/^[\s\S]*?[。！？!?]|^[\s\S]*?\.(?=\s|$)/);
      if (m && m[0].trim().length >= 2) {
        firstSentenceAt = now() - t0;
        firstSentence = m[0].trim();
      }
    }
  });
  const final = await stream.finalMessage();
  if (firstSentenceAt === null) { firstSentenceAt = now() - t0; firstSentence = full.trim(); }
  return { full: full.trim(), firstSentence, firstToken, firstSentenceAt, total: now() - t0, usage: final.usage, stop: final.stop_reason };
}

async function runCase(client, c) {
  console.log(`\n===== ${c.name} =====`);
  const q = await tts(c.text, c.lang);
  console.log(`[准备] 合成测试语音 ${q.audioSec.toFixed(1)} 秒`);

  const a = await asr(q.pcm, c.asrLang);
  console.log(`[识别] "${a.text}"  (${a.reason})`);
  console.log(`       连接 ${ms(a.connectMs)} | 说完→文字稳定 ${a.lastTextMs === null ? "无" : ms(a.lastTextMs)} | 说完→最终结果 ${ms(a.finalizeMs)}`);

  const l = await llm(client, a.text || c.text);
  console.log(`[模型] "${l.full}"`);
  console.log(`       首字 ${ms(l.firstToken)} | 首句 ${ms(l.firstSentenceAt)} | 全部 ${ms(l.total)} | 输入 ${l.usage.input_tokens} 输出 ${l.usage.output_tokens} token`);

  const s = await tts(l.firstSentence, c.lang);
  console.log(`[合成] 首句 "${l.firstSentence}"`);
  console.log(`       首包 ${ms(s.firstByte)} | 全部 ${ms(s.total)} | 音频 ${s.audioSec.toFixed(1)} 秒`);

  const total = a.finalizeMs + l.firstSentenceAt + s.firstByte;
  console.log(`[合计] 说完→开口 ≈ ${ms(total)}  (识别 ${ms(a.finalizeMs)} + 模型首句 ${ms(l.firstSentenceAt)} + 合成首包 ${ms(s.firstByte)})`);
  return { name: c.name, asr: a.finalizeMs, asrText: a.lastTextMs, llmFirst: l.firstToken, llmSentence: l.firstSentenceAt, tts: s.firstByte, total };
}

const client = new Anthropic();
console.log(`模型: ${LLM_MODEL} | 识别: Deepgram ${ASR_MODEL} | 合成: Cartesia ${TTS_MODEL}`);

// 预热：第一次请求包含建立连接的时间，不计入结果
await tts("预热", "zh").catch((e) => { console.error("合成预热失败:", e.message); process.exit(1); });

const rows = [];
for (const c of CASES) {
  try { rows.push(await runCase(client, c)); }
  catch (e) { console.error(`[失败] ${c.name}: ${e.message}`); }
}

console.log("\n===== 汇总（毫秒）=====");
console.table(rows.map((r) => ({
  场景: r.name,
  识别: Math.round(r.asr),
  模型首字: Math.round(r.llmFirst),
  模型首句: Math.round(r.llmSentence),
  合成首包: Math.round(r.tts),
  "说完→开口": Math.round(r.total),
})));
