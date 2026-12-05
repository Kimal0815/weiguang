// 语音合成适配层。新增一家服务时，照着 cartesia.mjs 的导出再写一个文件，在这里登记即可。
// 每个服务文件要导出：name, label, available(), defaultVoice, listVoices(), synthClip(opts), create(handlers, sampleRate)
import path from "node:path";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import * as cartesia from "./cartesia.mjs";
import * as mock from "./mock.mjs";
import * as browser from "./browser.mjs";
import { ROOT } from "../util.mjs";

export const OUT_RATE = 44100; // 送回浏览器的采样率（24000 会切掉 12kHz 以上的高频，声音发闷）
const PROVIDERS = { cartesia, mock, browser };
// 用哪家：环境变量指定的优先；否则有 Cartesia 密钥就用它，没有就退到系统自带的朗读声音。
// 每次用到时现查，所以用户在页面上填了密钥之后，重新打开页面就会换过去，不用重启。
if (process.env.TTS_PROVIDER && !PROVIDERS[process.env.TTS_PROVIDER]) throw new Error(`不认识的语音合成服务：${process.env.TTS_PROVIDER}`);
const current = () => PROVIDERS[process.env.TTS_PROVIDER] ?? (cartesia.available() ? cartesia : browser);
export const tts = new Proxy({}, { get: (_, key) => current()[key] });

export const createTts = (handlers) => tts.create(handlers, OUT_RATE);

// 短音频缓存在磁盘上：同一句话、同一个声音只合成一次，不重复消耗额度
const CACHE_DIR = path.join(ROOT, ".cache", "clips");
export async function cachedClip({ text, lang, voice, speed = 1, emotion = null }) {
  const key = createHash("sha1").update(JSON.stringify([tts.name, OUT_RATE, text, lang, voice, speed, emotion])).digest("hex").slice(0, 20);
  const file = path.join(CACHE_DIR, key + ".pcm");
  try { return await readFile(file); } catch {}
  const pcm = await tts.synthClip({ text, lang, voice, speed, emotion, sampleRate: OUT_RATE });
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(file, pcm);
  return pcm;
}
