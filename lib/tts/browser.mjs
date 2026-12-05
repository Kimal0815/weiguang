// 系统自带的朗读声音：没有语音合成密钥时的备选，不花钱。
// 真正出声的是浏览器（public/app.js 里用 speechSynthesis 念文字），这里只负责"占时间"：
// 按估计的语速送出等长的无声音频和逐字时间，这样对话的节奏、表情和动作的对时、打断这些逻辑都照常运转。
// 缺点：声音是系统的，比较机械，没有情绪；实际语速和估计的会有出入，所以表情动作的对时只是大概。
import * as mock from "./mock.mjs";

export const name = "browser";
export const label = "系统自带的朗读声音";
export const available = () => true;
export const defaultVoice = { zh: "system", en: "" };
export async function listVoices() {
  return { zh: [{ id: "system", name: "系统声音", gender: "", description: "电脑自带的朗读声音，不需要密钥" }], en: [] };
}
const OPTS = { silent: true, charSec: 0.21, pauseSec: 0.28 };
export async function synthClip({ sampleRate }) { return Buffer.alloc(Math.round(sampleRate * 0.05) * 2); } // 垫话：系统声音下不垫，给一小段静音
export const create = (handlers, sampleRate) => mock.create(handlers, sampleRate, OPTS);
