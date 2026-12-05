// 测模型"首字时间"的分布：同一个问题连问多次，看第一个字多久出来。
// 运行：node --env-file=.env scripts/llm-ttft.mjs [次数]
import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import path from "node:path";

const N = Number(process.argv[2] ?? 10);
const client = new Anthropic({ maxRetries: 0 }); // 不自动重试，这样能看到真实的失败和慢请求
const persona = await readFile(path.join(import.meta.dirname, "..", "characters", "cheng", "persona.md"), "utf8");
const QUESTIONS = ["你好呀，今天过得怎么样？", "我有点累，不想上班。", "周末有什么好玩的推荐吗？", "What should I have for lunch?", "给我讲个冷笑话吧。"];

const CONFIGS = [
  { name: "Haiku 5.5（关思考，低强度）", params: { model: "claude-haiku-5-5", thinking: { type: "disabled" }, output_config: { effort: "low" } } },
  { name: "Sonnet 5.5（工具间思考，低强度）", params: { model: "claude-sonnet-5-5", thinking: { type: "between_tools" }, output_config: { effort: "low" } } },
];

const pct = (arr, p) => [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))];
const rows = [];
for (const cfg of CONFIGS) {
  const ttft = [];
  let errors = 0;
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    try {
      const stream = client.messages.stream({ ...cfg.params, max_tokens: 300, system: persona, messages: [{ role: "user", content: QUESTIONS[i % QUESTIONS.length] }] });
      let first = null;
      stream.on("text", () => { first ??= performance.now() - t0; });
      await stream.finalMessage();
      if (first !== null) ttft.push(first);
    } catch (e) {
      errors++;
      console.error(`${cfg.name} 第 ${i + 1} 次失败:`, e?.status ?? "", String(e?.message ?? e).slice(0, 120));
    }
  }
  if (ttft.length) {
    rows.push({ 配置: cfg.name, 次数: ttft.length, 失败: errors, 最快: Math.round(Math.min(...ttft)), 中位数: Math.round(pct(ttft, 0.5)), 较慢的九成线: Math.round(pct(ttft, 0.9)), 最慢: Math.round(Math.max(...ttft)) });
  } else rows.push({ 配置: cfg.name, 次数: 0, 失败: errors });
}
console.table(rows);
