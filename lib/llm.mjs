// 模型适配层：对上层只暴露两个函数，底下可以换不同的服务商。
//   streamChat()  边生成边回调，用于对话
//   complete()    一次性返回，用于后台任务（整理记忆等）
import Anthropic from "@anthropic-ai/sdk";

// 每个模型的调用参数不同，集中写在这里。
// 语音对话要求首字快，所以都尽量关掉或压低思考。
const MODELS = [
  {
    id: "claude-haiku-5-5", provider: "anthropic", label: "Claude Haiku 5.5（快、便宜，默认）",
    params: { thinking: { type: "disabled" }, output_config: { effort: "low" } },
  },
  {
    id: "claude-sonnet-5-5", provider: "anthropic", label: "Claude Sonnet 5.5（更聪明，贵 20 倍）",
    // Sonnet 5.5 不接受关闭思考，用"只在工具调用之间思考"代替（我们不用工具，等于不思考）
    params: { thinking: { type: "between_tools" }, output_config: { effort: "low" } },
  },
  { id: "deepseek-chat", provider: "deepseek", label: "DeepSeek（需要填 DEEPSEEK_API_KEY）", params: {} },
  // 任何 OpenAI 兼容的接口：本机的 Ollama、LM Studio，或别的服务商。地址和模型名在"服务和密钥"里填
  { id: "custom", provider: "custom", label: "本地或自定义模型", params: {} },
];

const KEY_ENV = { anthropic: "ANTHROPIC_API_KEY", deepseek: "DEEPSEEK_API_KEY", custom: "CUSTOM_LLM_URL" };
export const hasProvider = (p) => Boolean(process.env[KEY_ENV[p]]);
export const DEFAULT_MODEL = process.env.LLM_MODEL || process.env.CLAUDE_MODEL || "claude-haiku-5-5";

export function listModels() {
  return MODELS.map((m) => ({ id: m.id, label: m.label, provider: m.provider, available: hasProvider(m.provider) }));
}
function getModel(id) {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`不认识的模型：${id}`);
  if (!hasProvider(m.provider)) throw new Error(`没有填 ${KEY_ENV[m.provider]}，不能用 ${id}`);
  return m;
}
export const isUsableModel = (id) => MODELS.some((m) => m.id === id && hasProvider(m.provider));
/** 想用的模型能用就用它，不能用就换成第一个能用的（整理记忆、拼形状这些后台任务用） */
export const pickModel = (want) => (isUsableModel(want) ? want : MODELS.find((m) => hasProvider(m.provider))?.id ?? want);

let anthropic = null;
const claude = () => (anthropic ??= new Anthropic());
/** 密钥换了之后调用：下次请求用新密钥重新建客户端。 */
export const resetClients = () => { anthropic = null; };

/** 启动时先建立好到服务商的连接，避免第一轮对话多花握手时间。 */
export async function warmUp() {
  if (!hasProvider("anthropic")) return;
  try { for await (const _ of claude().models.list({ limit: 1 })) break; } catch (e) { console.error("预热 Claude 连接失败:", e?.message ?? e); }
}

/**
 * 流式对话。
 * @param {{model:string, system:string, messages:Array<{role:string,content:string}>, maxTokens?:number, onText:(delta:string)=>void}} opts
 * @returns {{abort:()=>void, done:Promise<{stopReason:string, usage?:object}>}}
 */
export function streamChat({ model, system, messages, maxTokens = 300, onText }) {
  const m = getModel(pickModel(model));
  return m.provider === "anthropic" ? anthropicStream(m, system, messages, maxTokens, onText) : openAiStream(m, system, messages, maxTokens, onText);
}

/** 一次性返回全文。被截断或被拒绝时返回 null，调用方不应把它当成有效结果。 */
export async function complete({ model, system, messages, maxTokens = 1500 }) {
  const m = getModel(pickModel(model));
  if (m.provider === "anthropic") {
    const res = await claude().messages.create({ model: m.id, max_tokens: maxTokens, system, messages, ...m.params });
    if (res.stop_reason !== "end_turn") return null;
    return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  }
  let text = "";
  const { done } = openAiStream(m, system, messages, maxTokens, (d) => { text += d; });
  const { stopReason } = await done;
  return stopReason === "stop" || stopReason === "end_turn" ? text : null;
}

function anthropicStream(m, system, messages, maxTokens, onText) {
  const stream = claude().messages.stream({ model: m.id, max_tokens: maxTokens, system, messages, ...m.params });
  stream.on("text", onText);
  const done = stream.finalMessage().then((final) => ({ stopReason: final.stop_reason, usage: final.usage }));
  return { abort: () => { try { stream.abort(); } catch {} }, done };
}

// DeepSeek 用的是 OpenAI 兼容的接口，直接用 fetch 读流式响应。
// 注意：写这段时没有 DeepSeek 密钥，这条路径没有实际跑通过。
const OPENAI_BASE = { deepseek: "https://api.deepseek.com" };
function openAiStream(m, system, messages, maxTokens, onText) {
  const ctrl = new AbortController();
  const done = (async () => {
    const custom = m.provider === "custom";
    const base = custom ? String(process.env.CUSTOM_LLM_URL).replace(/\/+$/, "") : OPENAI_BASE[m.provider];
    const key = custom ? process.env.CUSTOM_LLM_KEY : process.env[KEY_ENV[m.provider]];
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: custom ? (process.env.CUSTOM_LLM_MODEL || "default") : m.id, stream: true, max_tokens: maxTokens, messages: [{ role: "system", content: system }, ...messages] }),
    });
    if (!res.ok) throw new Error(`${m.provider} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    let buf = "";
    let stopReason = "stop";
    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let json;
        try { json = JSON.parse(data); } catch { continue; }
        const choice = json.choices?.[0];
        if (choice?.delta?.content) onText(choice.delta.content);
        if (choice?.finish_reason) stopReason = choice.finish_reason;
      }
    }
    return { stopReason, usage: undefined };
  })();
  return { abort: () => ctrl.abort(), done };
}
