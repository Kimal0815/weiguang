// 模拟语音合成：不联网、不花钱，用来跑自动化测试。
// 每个字发一小段"嗡"声（标点是停顿），并给出逐字时间戳，所以口型和表情对时也能测。
import { countChars } from "../util.mjs";

export const name = "mock";
export const label = "模拟合成（测试用，没有真实人声）";
export const available = () => true;
export const defaultVoice = { zh: "mock-voice", en: "" };
export async function listVoices() {
  return { zh: [{ id: "mock-voice", name: "模拟声音", gender: "", description: "测试用的嗡嗡声，不是人声" }], en: [] };
}

const CHAR_SEC = 0.15;
const PAUSE_SEC = 0.2;
const PUNCT = /[，。！？；、,.!?;:：…—\-]/;

function render(text, sampleRate, opts = {}) {
  const charSec = opts.charSec ?? CHAR_SEC, pauseSec = opts.pauseSec ?? PAUSE_SEC;
  const parts = [];
  const starts = [];
  let t = 0;
  let seed = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    starts.push(+t.toFixed(3));
    const dur = PUNCT.test(ch) ? pauseSec : /[\x00-\x7f]/.test(ch) ? charSec * 0.32 : charSec; // 英文字母比汉字短得多
    const n = Math.round(dur * sampleRate);
    const buf = Buffer.alloc(n * 2);
    if (!PUNCT.test(ch) && !opts.silent) {
      const freq = 170 + ((ch.codePointAt(0) + seed++) % 9) * 14;
      for (let i = 0; i < n; i++) {
        const env = Math.sin((Math.PI * i) / n); // 每个字一个起伏，口型才会开合
        const v = Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.35 + Math.sin((2 * Math.PI * freq * 5 * i) / sampleRate) * 0.12;
        buf.writeInt16LE(Math.round(v * env * 20000), i * 2);
      }
    }
    parts.push(buf);
    t += dur;
  }
  return { pcm: Buffer.concat(parts), starts, duration: t };
}

export async function synthClip({ text, sampleRate }) {
  return render(text, sampleRate).pcm;
}

export function create(handlers, sampleRate, opts = {}) {
  const ctxs = new Map(); // ctx → { offset 秒, chain Promise, cancelled }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let closed = false;
  return {
    speak({ ctx, text, last }) {
      let st = ctxs.get(ctx);
      if (!st) { st = { offset: 0, chain: sleep(80), cancelled: false }; ctxs.set(ctx, st); } // 首包延迟模拟 80ms
      st.chain = st.chain.then(async () => {
        if (st.cancelled || closed) return;
        if (countChars(text)) {
          const { pcm, starts, duration } = render(text, sampleRate, opts);
          handlers.onMarks(ctx, starts.map((s) => +(s + st.offset).toFixed(3)));
          st.offset += duration;
          const step = Math.round(sampleRate * 0.1) * 2; // 每块 100ms
          for (let i = 0; i < pcm.length && !st.cancelled && !closed; i += step) {
            handlers.onChunk(ctx, pcm.subarray(i, i + step));
            await sleep(15); // 比实时快得多，和真实服务一样
          }
        }
        if (last && !st.cancelled && !closed) { ctxs.delete(ctx); handlers.onDone(ctx); }
      });
    },
    cancel(ctx) { const st = ctxs.get(ctx); if (st) { st.cancelled = true; ctxs.delete(ctx); } },
    close() { closed = true; },
  };
}
