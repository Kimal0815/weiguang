// "说什么变什么"：把一个词交给模型，让它用几个简单零件（椭球、方块、圆柱、圆锥、圆环）拼出这个东西的立体样子，
// 页面再把粒子铺到这些零件的表面上。拼不出来的词退回到一个表情符号（粒子聚成它的轮廓）。
// 结果存在本机 data/shapes.json，同一个词第二次不用再问模型。
import path from "node:path";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { ROOT } from "./util.mjs";
import { complete, DEFAULT_MODEL } from "./llm.mjs";

const FILE = path.join(process.env.KEYS_DIR || path.join(ROOT, "data"), "shapes-v2.json");
const KINDS = new Set(["sphere", "box", "cyl", "cone", "torus"]);
let cache = null; // 词 → { parts } 或 { emoji }
const pending = new Map(); // 同一个词同时来几次：只问一次

const SYSTEM = `你把一个词变成由简单零件拼成的立体模型，给发光的粒子显示用。只输出 JSON，不要解释，不要代码块。
格式：{"parts":[{"t":"sphere","p":[x,y,z],"s":[a,b,c],"r":[rx,ry,rz],"c":"#rrggbb"}]}
- 坐标：x 向右，y 向上，z 朝向观众。整个模型放在 -1 到 1 的范围里，尽量撑满，重心在原点附近，正面或最有辨识度的一面朝向观众或朝右。
- t 是零件种类：sphere 椭球（s 是三个方向的半径）；box 方块（s 是三个方向的半长）；cyl 圆柱（轴是竖直的，s 是 [半径, 半高, 半径]）；cone 圆锥（尖朝上，s 同圆柱）；torus 圆环（平躺着，s 是 [环的半径, 管的半径, 0]）。
- r 是依次绕 x、y、z 轴转的角度（度）。不转就写 [0,0,0]。要横着的圆柱就绕 z 转 90。
- c 是这个零件的颜色。用鲜明、偏亮的颜色：它们在黑底上发光显示，暗色会看不见。
- 用 12 到 30 个零件。先在心里想清楚这个东西真实的样子和比例，再拼：先抓大轮廓（身体、主体），再加最有辨识度的特征（猫：尖耳朵、长尾巴、四条腿；龙：长而弯的身体分四五段、头、角、一对大翅膀、爪子、尾巴；汽车：车身、车顶、四个轮子；吉他：琴身、琴颈、琴头）。
- 零件之间要接上、略微重叠，不要散开悬空。弯的东西（尾巴、脖子、蛇身）用几段首尾相接、逐段转角度的椭球或圆柱。
- 动物摆成侧身或四分之三侧身的姿势，头朝右；物品摆出最容易认出来的角度。
- 同一个东西用两三种相近的颜色区分部位（比如身体、肚子、翅膀），眼睛用一两个小而亮的球。
- 这个词如果不是一个能画出来的东西（一句话、一个抽象概念），输出 {"parts":[]}。`;

async function load() {
  if (cache) return cache;
  try { cache = JSON.parse(await readFile(FILE, "utf8")); } catch { cache = {}; }
  if (!cache || typeof cache !== "object" || Array.isArray(cache)) cache = {};
  return cache;
}
async function save() {
  const keys = Object.keys(cache);
  for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete cache[k]; // 最多留四百个，旧的先丢
  await mkdir(path.dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify(cache), "utf8");
}

const num = (v, lo, hi, d = 0) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
const vec = (a, lo, hi, d) => [0, 1, 2].map((i) => num(Array.isArray(a) ? a[i] : undefined, lo, hi, d));
/** 模型的输出不可信：只留认识的零件，数值夹在合理范围里。 */
export function cleanParts(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((p) => p && KINDS.has(p.t)).slice(0, 32).map((p) => ({
    t: p.t, p: vec(p.p, -1.5, 1.5, 0), s: vec(p.s, 0.01, 1.5, 0.1), r: vec(p.r, -360, 360, 0),
    c: /^#[0-9a-f]{6}$/i.test(p.c) ? p.c.toLowerCase() : "#8fd0ff",
  }));
}

const EMOJI = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*/u;
/** 给一个词挑一个最贴切的表情符号；没有合适的返回空。 */
export async function pickEmoji(word) {
  const out = await complete({
    model: DEFAULT_MODEL, maxTokens: 20,
    system: "用户给你一个词。只回复一个最能代表它的 emoji 表情符号，不要任何别的字。实在没有合适的就回复：无",
    messages: [{ role: "user", content: word }],
  });
  return String(out ?? "").match(EMOJI)?.[0] ?? "";
}

/** 词 → { parts: [...] }（立体形状）或 { emoji }（退路）或 {}（都没有）。 */
export async function getShape(word) {
  const key = [...String(word).trim().toLowerCase()].slice(0, 12).join("");
  if (!key) return {};
  await load();
  if (cache[key]) return cache[key];
  if (pending.has(key)) return pending.get(key);
  const job = (async () => {
    let result = {};
    try {
      const out = await complete({ model: process.env.SHAPE_MODEL || DEFAULT_MODEL, maxTokens: 3500, system: SYSTEM, messages: [{ role: "user", content: key }] });
      const text = String(out ?? ""), a = text.indexOf("{"), b = text.lastIndexOf("}");
      const parts = cleanParts(a >= 0 && b > a ? JSON.parse(text.slice(a, b + 1)).parts : []);
      if (parts.length >= 2) result = { parts };
    } catch {}
    if (!result.parts) { try { const emoji = await pickEmoji(key); if (emoji) result = { emoji }; } catch {} }
    if (result.parts || result.emoji) { cache[key] = result; await save().catch(() => {}); }
    return result;
  })();
  pending.set(key, job);
  try { return await job; } finally { pending.delete(key); }
}
