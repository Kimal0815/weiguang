// 不填密钥也能对话：如果这台电脑上开着 Ollama（免费的本地模型），而用户没有填任何对话模型，就自动接上它。
// 用户自己在"服务和密钥"里填了别的模型，以用户填的为准。
const OLLAMA = "http://127.0.0.1:11434";
// 挑模型：优先中英文都好的，其次常见的通用模型；跳过只做向量的模型
const PREFER = [/^qwen3/i, /^qwen2\.5/i, /^qwen/i, /^gemma3/i, /^llama3/i, /^deepseek/i, /^mistral/i, /^phi/i];
let auto = null; // { model } 已经自动接上时

const hasLlmKey = () => ["ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY"].some((k) => process.env[k]) || (process.env.CUSTOM_LLM_URL && !auto);

/** 检查一次。接上了返回模型名，没有返回 null。不会覆盖用户自己填的设置。 */
export async function detectLocalModel() {
  if (hasLlmKey()) { if (auto) { auto = null; } return null; }
  try {
    const r = await fetch(OLLAMA + "/api/tags", { signal: AbortSignal.timeout(800) });
    if (!r.ok) throw new Error(String(r.status));
    const names = ((await r.json()).models ?? []).map((m) => m.name).filter((n) => n && !/embed|bge|nomic|minilm/i.test(n));
    const model = PREFER.map((re) => names.find((n) => re.test(n))).find(Boolean) ?? names[0];
    if (!model) throw new Error("no model");
    process.env.CUSTOM_LLM_URL = OLLAMA + "/v1";
    process.env.CUSTOM_LLM_MODEL = model;
    if (!auto || auto.model !== model) console.log(`已自动连上本机的 Ollama，模型 ${model}`);
    auto = { model };
    return model;
  } catch {
    if (auto) { delete process.env.CUSTOM_LLM_URL; delete process.env.CUSTOM_LLM_MODEL; auto = null; } // Ollama 关掉了
    return null;
  }
}
export const localModelInfo = () => auto;
