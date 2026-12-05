// 各家服务的密钥：用户可以在页面上填，保存在本机的 data/keys.json。
// 规则：密钥只写不读——任何接口都不会把密钥内容发回页面，日志里也不打印。
// 读取顺序：data/keys.json 里填过的优先，其次是 .env。
import path from "node:path";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { ROOT } from "./util.mjs";

const FILE = path.join(process.env.KEYS_DIR || path.join(ROOT, "data"), "keys.json");

// role：llm 至少要有一个；asr、tts 必填
export const KEY_DEFS = [
  { id: "ANTHROPIC_API_KEY", role: "llm", label: "Claude（对话模型）", url: "https://console.anthropic.com/settings/keys", note: "推荐。Claude 订阅（Pro、Max）的登录不能用在这里，要用控制台里创建的密钥。" },
  { id: "DEEPSEEK_API_KEY", role: "llm", label: "DeepSeek（对话模型，可选）", url: "https://platform.deepseek.com/api_keys", note: "便宜的备选。和 Claude 至少填一个。" },
  // 下面三项不是密钥而是设置（plain），页面上会显示当前的值
  { id: "CUSTOM_LLM_URL", role: "llm", plain: true, label: "本地或自定义模型的地址", url: "https://ollama.com/", note: "任何 OpenAI 兼容的接口。本机的 Ollama 填 http://localhost:11434/v1，LM Studio 填 http://localhost:1234/v1。不花钱、不联网，但回答的质量和速度看你的电脑。" },
  { id: "CUSTOM_LLM_MODEL", role: "opt", plain: true, label: "自定义模型的名字", url: "https://ollama.com/library", note: "比如 qwen2.5:7b、llama3.1。要和你在本地装的模型名一致。" },
  { id: "CUSTOM_LLM_KEY", role: "opt", label: "自定义模型的密钥（多数本地模型不需要）", url: "https://ollama.com/", note: "接的是需要密钥的服务商时才填。" },
  { id: "WLED_URL", role: "opt", plain: true, label: "氛围灯的地址（可选）", url: "https://kno.wled.ge/", note: "有一条刷了 WLED 固件的灯带时，填它在局域网里的地址，比如 http://192.168.1.50。灯的颜色会跟着他的情绪、天气和音乐变。" },
  { id: "DEEPGRAM_API_KEY", role: "asr", label: "Deepgram（语音识别）", url: "https://console.deepgram.com/", note: "把你说的话转成文字。注册有免费额度。不填就用浏览器自带的识别：只有 Chrome 和 Edge 支持，反应慢一些，声音会发给浏览器厂商。" },
  { id: "CARTESIA_API_KEY", role: "tts", label: "Cartesia（语音合成）", url: "https://play.cartesia.ai/keys", note: "角色的声音。注册有免费额度。不填就用电脑自带的朗读声音：比较机械，没有语气。" },
];
const DEF = Object.fromEntries(KEY_DEFS.map((d) => [d.id, d]));
let saved = {};
const listeners = new Set();
export const onKeysChange = (fn) => listeners.add(fn);

/** 启动时调用一次：把页面上填过的密钥放进环境变量。 */
export async function loadSavedKeys() {
  try { saved = JSON.parse(await readFile(FILE, "utf8")); } catch { saved = {}; }
  for (const d of KEY_DEFS) if (typeof saved[d.id] === "string" && saved[d.id]) process.env[d.id] = saved[d.id];
}

const has = (id) => Boolean(process.env[id]);
/** 对话需要的服务是否都齐了。 */
export function keysReady() {
  // 只要有一个能对话的模型就够了。语音识别和语音合成没有密钥时，退到浏览器和系统自带的（音质差一档）
  return KEY_DEFS.some((d) => d.role === "llm" && has(d.id));
}
/** 给页面看的状态：只有"填没填"，没有密钥内容。 */
export function keyStatus() {
  return {
    ready: keysReady(),
    keys: KEY_DEFS.map((d) => ({ id: d.id, role: d.role, label: d.label, url: d.url, note: d.note, set: has(d.id), source: saved[d.id] ? "page" : has(d.id) ? "env" : null, plain: Boolean(d.plain), value: d.plain ? (process.env[d.id] ?? "") : undefined })),
  };
}

/** 用一个不花钱的请求确认密钥能用。返回 null 表示没问题，否则返回给用户看的原因。 */
async function verify(id, value) {
  const get = async (url, headers) => {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    if (res.status === 401 || res.status === 403) return "这个密钥无效，服务拒绝了它";
    if (!res.ok) return `服务返回了错误（${res.status}），稍后再试`;
    return null;
  };
  try {
    if (id === "ANTHROPIC_API_KEY") {
      try {
        for await (const _ of new Anthropic({ apiKey: value, maxRetries: 0, timeout: 10000 }).models.list({ limit: 1 })) break;
        return null;
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return "这个密钥无效，服务拒绝了它";
        if (e instanceof Anthropic.APIConnectionError) return "连不上 Claude 的服务，检查一下网络";
        return `服务返回了错误（${e?.status ?? "未知"}），稍后再试`;
      }
    }
    if (id === "DEEPGRAM_API_KEY") return await get("https://api.deepgram.com/v1/projects", { Authorization: `Token ${value}` });
    if (id === "CARTESIA_API_KEY") return await get("https://api.cartesia.ai/voices?limit=1", { "X-API-Key": value, "Cartesia-Version": "2024-11-13" });
    if (id === "DEEPSEEK_API_KEY") return await get("https://api.deepseek.com/models", { Authorization: `Bearer ${value}` });
    if (id === "CUSTOM_LLM_URL") {
      if (!/^https?:\/\//i.test(value)) return "地址要以 http:// 或 https:// 开头";
      try {
        const res = await fetch(value.replace(/\/+$/, "") + "/models", { signal: AbortSignal.timeout(5000), headers: process.env.CUSTOM_LLM_KEY ? { Authorization: `Bearer ${process.env.CUSTOM_LLM_KEY}` } : {} });
        return res.ok || res.status === 401 ? null : `这个地址有回应但不像模型接口（${res.status}）`;
      } catch { return "连不上这个地址。本地模型的程序开着吗？"; }
    }
    if (id === "CUSTOM_LLM_MODEL" || id === "CUSTOM_LLM_KEY") return null;
    if (id === "WLED_URL") {
      if (!/^https?:\/\//i.test(value)) return "地址要以 http:// 或 https:// 开头";
      try { const res = await fetch(value.replace(/\/+$/, "") + "/json/info", { signal: AbortSignal.timeout(4000) }); return res.ok ? null : `这个地址有回应但不像 WLED（${res.status}）`; }
      catch { return "连不上这个地址。灯带开着、和电脑在同一个网络里吗？"; }
    }
    return "不认识的密钥名";
  } catch {
    return "连不上这家服务，检查一下网络";
  }
}

/** 保存一个密钥（先验证）。value 为空表示清除页面上填的那个。 */
export async function saveKey(id, value) {
  if (!DEF[id]) throw new Error("不认识的密钥名");
  value = String(value ?? "").trim();
  if (value) {
    if (value.length > 400 || /\s/.test(value)) throw new Error("密钥格式不对，里面不应该有空格或换行");
    const problem = await verify(id, value);
    if (problem) throw new Error(problem);
    saved[id] = value;
    process.env[id] = value;
  } else {
    delete saved[id];
    delete process.env[id]; // .env 里如果还有同名的，重启后会重新生效
  }
  await mkdir(path.dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify(saved, null, 2), "utf8");
  for (const fn of listeners) fn(id);
  return keyStatus();
}
