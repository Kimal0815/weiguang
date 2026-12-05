// 长期记忆：每个角色各有一份"关于用户的事实清单"，存在本机 data/memory/<角色>.json。
import path from "node:path";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { ROOT } from "./util.mjs";
import { complete } from "./llm.mjs";
import { stripTags } from "./protocol.mjs";

const DIR = process.env.MEMORY_DIR || path.join(ROOT, "data", "memory"); // 测试时指到临时目录，不污染真实记忆
await mkdir(DIR, { recursive: true });
const cache = new Map(); // 角色 id → 事实数组
// 角色 id → 关系信息：{ last 上次聊到哪, lastAt, firstMet 第一次说话的时间, turns 一共聊了多少轮, lastSeen 上次说话的时间 }
const meta = new Map();
const busy = new Set();
const listeners = new Set(); // (角色 id, facts) => void

const PROMPT = `你负责整理一个虚拟伙伴对"对方"的长期记忆。
根据现有记忆和最近的对话，输出更新后的完整记忆清单。
规则：
- 只记对方亲口说的、以后聊天用得上的事：名字、称呼、喜好、习惯、重要的人和事、近期计划、正在烦恼的事。
- 每条一句话，用"对方"或其名字做主语，每行以"- "开头。
- 新信息与旧记忆冲突时以新的为准；重复的合并；最多 30 条，优先保留重要的。
- 不要记录密码、证件号、银行卡、住址门牌等敏感信息。
- 只记"对方是什么样的人、有什么事"，不要记"这次聊了什么"。打招呼、提问、闲聊本身都不算。
- 不要写"对方没有透露……""目前不清楚……"这类没有信息量的话。
- 对话里没有新信息时，原样输出现有记忆；现有记忆是空的、对话里也没有值得记的，就只输出一个字：无
- 用对方说话的语言来写：对方主要说英文，就用英文写（主语用 "The user" 或其名字）；说中文就用中文写。已有的记忆如果和对方现在用的语言不同，保持原意改写成现在的语言。
- 清单之后另起一行，以"上次："开头（英文用 "Last:"），用一句话写这段对话聊到了什么、停在了哪里，比如"上次：对方在赶一张海报的稿子，说明天要给客户看"。这一行是给下次见面时接话用的。对话里没有实质内容就不写这一行。
- 除了清单和"上次："这一行，不要输出任何别的东西。`;

const fileOf = (id) => path.join(DIR, id + ".json");

export async function getFacts(id) {
  if (!cache.has(id)) {
    let j = {};
    try { j = JSON.parse(await readFile(fileOf(id), "utf8")); } catch {}
    cache.set(id, j.facts ?? []);
    meta.set(id, { last: j.last ?? "", lastAt: j.lastAt ?? 0, firstMet: j.firstMet ?? 0, turns: j.turns ?? 0, lastSeen: j.lastSeen ?? 0 });
  }
  return cache.get(id);
}
async function save(id) {
  const tmp = fileOf(id) + ".tmp";
  await writeFile(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), facts: cache.get(id) ?? [], ...meta.get(id) }, null, 2), "utf8");
  await rename(tmp, fileOf(id));
}
/** 关系信息：上次聊到哪、认识多久、聊过多少轮。 */
export async function getRelation(id) {
  await getFacts(id);
  return { ...meta.get(id) };
}
/** 每完成一轮对话记一次：轮数加一，更新"上次说话的时间"。隔一会儿才写一次盘。 */
const dirty = new Set();
export async function noteTurn(id) {
  await getFacts(id);
  const m = meta.get(id), t = Date.now();
  m.firstMet ||= t; m.turns += 1; m.lastSeen = t;
  if (!dirty.has(id)) { dirty.add(id); setTimeout(() => { dirty.delete(id); save(id).catch(() => {}); }, 5000); }
}

export async function setFacts(id, facts) {
  await getFacts(id);
  cache.set(id, facts);
  if (!facts.length) { const m = meta.get(id); m.last = ""; m.lastAt = 0; } // 清空记忆时，"上次聊到哪"也一起清掉
  await save(id);
  for (const fn of listeners) fn(id, facts);
}

export const onMemoryChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

/** 根据最近的对话在后台整理记忆。失败或没有新内容时保持原样。 */
export async function updateMemory(id, history, model) {
  if (busy.has(id) || !history.length) return;
  busy.add(id);
  try {
    const facts = await getFacts(id);
    const convo = history.slice(-12).map((m) => `${m.role === "user" ? "对方" : "伙伴"}：${stripTags(m.content)}`).join("\n");
    const text = await complete({
      model,
      system: PROMPT,
      messages: [{
        role: "user",
        content: `现有记忆：\n${facts.length ? facts.map((f) => "- " + f).join("\n") : "（空）"}\n\n最近的对话：\n${convo}\n\n请输出更新后的完整记忆清单。`,
      }],
    });
    if (text === null || /^(无|none|n\/a)[。.]?$/i.test(text.trim())) return; // 被截断、被拒绝，或没有值得记的：保持原样
    const lastLine = text.split("\n").map((l) => l.match(/^\s*(?:上次|Last)\s*[:：]\s*(.+)$/i)?.[1]?.trim()).filter(Boolean).at(-1);
    if (lastLine) { const m = meta.get(id); m.last = lastLine.slice(0, 160); m.lastAt = Date.now(); await save(id); }
    const next = text.split("\n").map((l) => l.match(/^\s*[-•]\s*(.+)$/)?.[1]?.trim()).filter(Boolean).slice(0, 30);
    if (!next.length) return; // 没解析出内容时不清空
    if (JSON.stringify(next) !== JSON.stringify(facts)) await setFacts(id, next);
  } catch (e) {
    console.error("整理记忆出错:", e?.message ?? e);
  } finally {
    busy.delete(id);
  }
}
