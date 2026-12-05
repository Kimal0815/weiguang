// Cartesia 语音合成：流式 WebSocket，支持逐段换情绪、返回逐字时间戳。
import WebSocket from "ws";
import { countChars } from "../util.mjs";

const VERSION = "2024-11-13";
const MODEL = process.env.CARTESIA_MODEL || "sonic-3";
// 我们的情绪名 → Cartesia 的情绪名
const EMOTION = { happy: "happy", sad: "sad", angry: "angry", surprised: "surprised", relaxed: "calm", excited: "happy", shy: "calm", worried: "sad", smug: "happy", sleepy: "calm", pout: "sad" };
const headers = () => ({ "X-API-Key": process.env.CARTESIA_API_KEY, "Cartesia-Version": VERSION });

export const name = "cartesia";
// 让声音真的笑一声：Cartesia 的 sonic-3 认这个写法（见它的文档）。别的合成服务没有这个导出，就不出笑声
export const laughToken = " [laughter] ";
export const label = `Cartesia ${MODEL}`;
export const available = () => Boolean(process.env.CARTESIA_API_KEY);
// 默认声音：Hua（活泼的年轻女声）。英文留空表示和中文用同一个声音
export const defaultVoice = {
  zh: process.env.CARTESIA_VOICE_ZH || "7a5d4663-88ae-47b7-808e-8f9b9ee4127b",
  en: process.env.CARTESIA_VOICE_EN || "",
};

function body({ text, lang, voice, speed, emotion, sampleRate }) {
  const g = {};
  if (speed && speed !== 1) g.speed = speed;
  if (EMOTION[emotion]) g.emotion = EMOTION[emotion];
  return {
    model_id: MODEL,
    transcript: text,
    voice: { mode: "id", id: voice },
    language: lang,
    ...(Object.keys(g).length ? { generation_config: g } : {}),
    output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: sampleRate },
  };
}

/** 一次性合成一小段（用于"垫一声"的短音频、测试脚本），返回 PCM。 */
export async function synthClip(opts) {
  const r = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify(body(opts)),
  });
  if (!r.ok) throw new Error(`Cartesia ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return Buffer.from(await r.arrayBuffer());
}

let voiceCache = null;
export async function listVoices() {
  if (voiceCache) return voiceCache;
  const out = { zh: [], en: [] };
  let after = null;
  for (let page = 0; page < 30; page++) {
    const u = new URL("https://api.cartesia.ai/voices");
    u.searchParams.set("limit", "100");
    if (after) u.searchParams.set("starting_after", after);
    const r = await fetch(u, { headers: headers() });
    if (!r.ok) throw new Error(`Cartesia ${r.status}`);
    const j = await r.json();
    for (const v of j.data ?? []) {
      if (out[v.language]) out[v.language].push({ id: v.id, name: v.name, gender: v.gender ?? "", description: v.description ?? "" });
    }
    if (!j.has_more || !j.data?.length) break;
    after = j.data.at(-1).id;
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.name.localeCompare(b.name));
  return (voiceCache = out);
}

/** 一个会话用一条长连接。handlers: onChunk(ctx, buf) onMarks(ctx, starts) onDone(ctx) onError(ctx, message) */
export function create(handlers, sampleRate) {
  let ws = null;
  const queue = [];
  const carry = new Map(); // 每段语音可能在字节边界处被切开，留一个字节到下一块
  let closed = false;

  function open() {
    const sock = new WebSocket(`wss://api.cartesia.ai/tts/websocket?cartesia_version=${VERSION}`, { headers: { "X-API-Key": process.env.CARTESIA_API_KEY } });
    ws = sock;
    sock.on("open", () => { for (const m of queue.splice(0)) sock.send(m); });
    sock.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const ctx = msg.context_id;
      if (msg.type === "chunk" && msg.data) {
        let buf = Buffer.from(msg.data, "base64");
        const c = carry.get(ctx);
        if (c) { buf = Buffer.concat([c, buf]); carry.delete(ctx); }
        if (buf.length % 2) { carry.set(ctx, buf.subarray(buf.length - 1)); buf = buf.subarray(0, buf.length - 1); }
        if (buf.length) handlers.onChunk(ctx, buf);
      } else if (msg.type === "timestamps") {
        const w = msg.word_timestamps;
        const starts = [];
        for (let i = 0; i < (w?.words?.length ?? 0); i++) {
          for (let k = 0; k < countChars(w.words[i]); k++) starts.push(+w.start[i].toFixed(3));
        }
        if (starts.length) handlers.onMarks(ctx, starts);
      } else if (msg.type === "done") {
        carry.delete(ctx);
        handlers.onDone(ctx);
      } else if (msg.type === "error") {
        carry.delete(ctx);
        handlers.onError(ctx, msg.error ?? JSON.stringify(msg));
      }
    });
    sock.on("unexpected-response", (_q, res) => handlers.onError(null, `Cartesia HTTP ${res.statusCode}`));
    sock.on("error", (e) => console.error("合成连接错误:", e.message));
    sock.on("close", () => { if (ws === sock) ws = null; });
  }

  function send(obj) {
    if (closed) return;
    const m = JSON.stringify(obj);
    if (!ws || ws.readyState > WebSocket.OPEN) open(); // 空闲被断开后重连
    if (ws.readyState === WebSocket.OPEN) ws.send(m);
    else queue.push(m);
  }

  open();
  return {
    /** last 为真表示这一轮的最后一段。同一个 ctx 的多段会被连贯地读出来。 */
    speak({ ctx, text, lang, voice, speed, emotion, last }) {
      send({ ...body({ text, lang, voice, speed, emotion, sampleRate }), add_timestamps: true, context_id: ctx, continue: !last });
    },
    cancel(ctx) { carry.delete(ctx); send({ context_id: ctx, cancel: true }); },
    close() { closed = true; try { ws?.close(); } catch {} },
  };
}
