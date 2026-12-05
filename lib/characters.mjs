// 角色包：一个文件夹就是一个角色。
//   characters/<id>/
//     manifest.json     名称、作者、版本、授权、模型文件
//     persona.md        性格、说话风格、禁忌
//     voice.json        声音配置（按合成服务分开写）
//     expressions.json  各种情绪的表情强度（可选）
//     model.vrm         3D 模型（也可以在 manifest 里用 "model" 指向别处）
import path from "node:path";
import { readFile, readdir, writeFile, mkdir, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { ROOT } from "./util.mjs";
import { zipFiles, unzipFiles, PACK_EXT, PACK_FORMAT, PACK_VERSION } from "./pack.mjs";

export const CHAR_DIR = path.join(ROOT, "characters");
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const characters = new Map();

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}

/** motions/ 文件夹里的 .vrma 文件：{ 动作名: 网址 }。文件名只能是小写字母、数字、- 和 _。 */
async function listMotions(id, dir) {
  const out = {};
  try {
    for (const f of await readdir(path.join(dir, "motions"))) {
      const m = f.match(/^([a-z0-9_-]{1,30})\.vrma$/);
      if (m) out[m[1]] = `/characters/${id}/motions/${f}`;
    }
  } catch {}
  return out;
}

/** 配色只接受固定的几个部位和 #rrggbb 颜色，其他内容一律丢掉。 */
const LOOK_PARTS = ["hair", "eyes", "tops", "bottoms", "shoes", "brows"];
const isHex = (v) => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);
export function cleanLook(look) {
  const parts = {};
  for (const k of LOOK_PARTS) {
    const p = look?.parts?.[k];
    if (p && isHex(p.color)) parts[k] = { color: p.color, ...(isHex(p.tip) ? { tip: p.tip } : {}) };
  }
  return Object.keys(parts).length ? { parts } : null;
}

export async function loadCharacters() {
  const seen = new Set();
  let dirs = [];
  try { dirs = (await readdir(CHAR_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  for (const id of dirs) {
    if (!ID_RE.test(id)) { console.error(`跳过角色文件夹 ${id}：名字只能用小写字母、数字、- 和 _`); continue; }
    const dir = path.join(CHAR_DIR, id);
    const manifest = await readJson(path.join(dir, "manifest.json"), null);
    let persona = null;
    try { persona = await readFile(path.join(dir, "persona.md"), "utf8"); } catch {}
    if (!manifest || !persona) { console.error(`跳过角色 ${id}：缺少 manifest.json 或 persona.md`); continue; }
    const model = manifest.model ?? "model.vrm";
    const particles = model === "particles"; // 粒子角色：没有模型文件
    const prev = characters.get(id);
    const next = {
      id,
      userCreated: Boolean(manifest.userCreated),
      name: manifest.name ?? id,
      author: manifest.author ?? "",
      version: manifest.version ?? "",
      license: manifest.license ?? "",
      description: manifest.description ?? "",
      // 可选：英文界面下显示的名字和简介
      nameEn: typeof manifest.nameEn === "string" ? manifest.nameEn : "",
      descriptionEn: typeof manifest.descriptionEn === "string" ? manifest.descriptionEn : "",
      // 以 / 开头表示站内已有的文件，否则是角色文件夹里的文件
      kind: particles ? "particles" : "vrm",
      isDefault: Boolean(manifest.default),
      modelUrl: particles ? "particles" : model.startsWith("/") ? model : `/characters/${id}/${model}`,
      persona,
      voice: await readJson(path.join(dir, "voice.json"), {}),
      expressions: await readJson(path.join(dir, "expressions.json"), {}),
      look: cleanLook(await readJson(path.join(dir, "look.json"), null)), // 可选：各部位的配色
      motions: await listMotions(id, dir), // 可选：motions/ 里的动作文件
    };
    // 已有的对象原地更新：正在使用这个角色的会话拿着的是同一个对象，改完立刻生效
    if (prev) Object.assign(prev, next); else characters.set(id, next);
    seen.add(id);
  }
  for (const id of [...characters.keys()]) if (!seen.has(id)) characters.delete(id);
  if (!characters.size) throw new Error(`characters 文件夹里没有可用的角色`);
  return characters;
}

export const getCharacter = (id) => characters.get(id) ?? null;
// 默认角色：环境变量指定的 > manifest 里写了 "default": true 的 > 第一个
export const defaultCharacterId = () => (characters.has(process.env.CHARACTER) ? process.env.CHARACTER : ([...characters.values()].find((c) => c.isDefault)?.id ?? [...characters.keys()][0]));

/** 发给浏览器的信息（不含人设全文）。 */
export function publicInfo(c) {
  return { id: c.id, kind: c.kind, voiceFx: c.voice?.fx === "synthetic" ? "synthetic" : null, userCreated: c.userCreated, name: c.name, nameEn: c.nameEn, descriptionEn: c.descriptionEn, author: c.author, version: c.version, license: c.license, description: c.description, modelUrl: c.modelUrl, expressions: c.expressions, look: c.look, motions: c.motions };
}
export const listCharacters = () => [...characters.values()].map(publicInfo);

// ---------- 用户自己导入的角色 ----------
const PERSONA_TEMPLATE = (name) => `你是一个住在桌面上的虚拟伙伴，名字叫${name}。

性格：（在这里写这个角色的性格，比如：温柔、慢热、爱吐槽、好奇心强……）

说话方式：
- 每次只说一到两句短句，像面对面聊天。
- 你的话会被直接读出来，所以不要用表情符号、列表、括号注释或任何标记符号。
- （在这里写口头禅、语气、称呼对方的方式……）

背景：（可选：这个角色的来历、喜欢和讨厌的东西……）

禁忌：不假装是真人；不知道的事直接说不知道。
`;

const PERSONA_TEMPLATE_EN = (name) => `You are a virtual companion who lives on the user's desk. Your name is ${name}.

Personality: (describe this character here, e.g. gentle, slow to warm up, teasing, curious...)

How you speak:
- One or two short sentences at a time, like chatting face to face.
- Your words are read aloud, so never use emoji, lists, bracketed asides or any markup.
- (catchphrases, tone, what you call the user...)

Background: (optional: where this character comes from, likes and dislikes...)

Never: pretend to be a real human; if you don't know something, say so.
`;

/** 用一个 VRM 文件新建角色包，返回新角色。lang 决定人设模板用哪种语言。 */
export async function createCharacter(name, vrmBytes, lang = "zh") {
  if (vrmBytes.length < 12 || vrmBytes.subarray(0, 4).toString("latin1") !== "glTF") throw new Error("这不是有效的 VRM 文件");
  const cleanName = String(name || "").trim().slice(0, 30) || (lang === "en" ? "New character" : "新角色");
  const id = "u-" + randomBytes(4).toString("hex");
  const dir = path.join(CHAR_DIR, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "model.vrm"), vrmBytes);
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({
    name: cleanName, description: "", author: "", version: "0.1.0", userCreated: true, model: "model.vrm",
    license: lang === "en" ? "Make sure you have the right to use this model and character." : "请确认你有权使用这个模型和角色形象。",
  }, null, 2), "utf8");
  await writeFile(path.join(dir, "persona.md"), (lang === "en" ? PERSONA_TEMPLATE_EN : PERSONA_TEMPLATE)(cleanName), "utf8");
  await writeFile(path.join(dir, "voice.json"), JSON.stringify({}), "utf8"); // 空表示用合成服务的默认声音，可在页面上改
  await writeFile(path.join(dir, "expressions.json"), JSON.stringify({ strength: {}, idleSmile: 0.12 }, null, 2), "utf8");
  await loadCharacters();
  return characters.get(id);
}

// ---------- 单文件角色包（.holochar）----------
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isVrm = (b) => b && b.length >= 12 && b.subarray(0, 4).toString("latin1") === "glTF";

/** 把一个角色打包成单个文件。不含记忆。 */
export async function exportCharacter(id) {
  const c = characters.get(id);
  if (!c) throw new Error("没有这个角色");
  const dir = path.join(CHAR_DIR, id);
  const manifest = await readJson(path.join(dir, "manifest.json"), {});
  const model = manifest.model ?? "model.vrm";
  if (model === "particles") return exportParticles(c);
  // 自带角色的模型放在 public 里，打包时一起带上
  const base = model.startsWith("/") ? path.join(ROOT, "public") : dir;
  const modelFile = path.normalize(path.join(base, model));
  if (!modelFile.startsWith(base + path.sep)) throw new Error("模型路径不合法");
  const packManifest = {
    format: PACK_FORMAT, formatVersion: PACK_VERSION,
    name: c.name, description: c.description, author: c.author, version: c.version, license: c.license,
    ...(c.nameEn ? { nameEn: c.nameEn } : {}), ...(c.descriptionEn ? { descriptionEn: c.descriptionEn } : {}),
    model: "model.vrm",
  };
  const j = (o) => Buffer.from(JSON.stringify(o, null, 2), "utf8");
  return {
    filename: (c.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_") || id) + PACK_EXT,
    data: zipFiles([
      { name: "manifest.json", data: j(packManifest) },
      { name: "persona.md", data: Buffer.from(c.persona, "utf8") },
      { name: "voice.json", data: j(c.voice) },
      { name: "expressions.json", data: j(c.expressions) },
      ...(c.look ? [{ name: "look.json", data: j(c.look) }] : []),
      { name: "model.vrm", data: await readFile(modelFile) },
    ]),
  };
}

function exportParticles(c) {
  const j = (o) => Buffer.from(JSON.stringify(o, null, 2), "utf8");
  return {
    filename: (c.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_") || c.id) + PACK_EXT,
    data: zipFiles([
      { name: "manifest.json", data: j({ format: PACK_FORMAT, formatVersion: PACK_VERSION, name: c.name, description: c.description, author: c.author, version: c.version, license: c.license, ...(c.nameEn ? { nameEn: c.nameEn } : {}), ...(c.descriptionEn ? { descriptionEn: c.descriptionEn } : {}), model: "particles" }) },
      { name: "persona.md", data: Buffer.from(c.persona, "utf8") },
      { name: "voice.json", data: j(c.voice) },
      { name: "expressions.json", data: j(c.expressions) },
    ]),
  };
}

/** 从单文件角色包新建角色。包里的内容都当作不可信数据，逐项检查后重新写出。 */
export async function importCharacter(packBytes) {
  const files = unzipFiles(packBytes);
  const parse = (name) => { try { return JSON.parse(files.get(name).toString("utf8")); } catch { return null; } };
  const m = parse("manifest.json");
  if (!m || m.format !== PACK_FORMAT) throw new Error("这不是角色包文件");
  if (!(m.formatVersion <= PACK_VERSION)) throw new Error("这个角色包是用更新的版本做的，请先升级程序");
  const persona = files.get("persona.md")?.toString("utf8") ?? "";
  if (!persona.trim()) throw new Error("角色包里没有人设");
  if (persona.length > 8000) throw new Error("人设太长（最多 8000 字）");
  const vrm = files.get("model.vrm");
  const particles = m.model === "particles";
  if (!particles && !isVrm(vrm)) throw new Error("角色包里没有有效的模型文件");

  // 声音：{ 合成服务: { zh, en, speed } }，只留格式正确的
  const voice = {};
  const okId = (v) => typeof v === "string" && v.length <= 80 && /^[\w-]*$/.test(v);
  for (const [prov, v] of Object.entries(parse("voice.json") ?? {})) {
    if (!/^[a-z0-9_-]{1,20}$/.test(prov) || !v || typeof v !== "object" || !okId(v.zh) || !v.zh || !okId(v.en ?? "")) continue;
    const speed = Number(v.speed);
    voice[prov] = { zh: v.zh, en: v.en ?? "", speed: speed >= 0.6 && speed <= 1.5 ? speed : 1 };
  }
  // 表情强度：0–1 的数字
  const ex = parse("expressions.json") ?? {};
  const strength = {};
  for (const [k, v] of Object.entries(ex.strength ?? {})) {
    if (/^[a-z]{1,20}$/.test(k) && typeof v === "number" && v >= 0 && v <= 1) strength[k] = v;
  }
  const idleSmile = typeof ex.idleSmile === "number" && ex.idleSmile >= 0 && ex.idleSmile <= 1 ? ex.idleSmile : 0.12;

  const id = "u-" + randomBytes(4).toString("hex");
  const dir = path.join(CHAR_DIR, id);
  await mkdir(dir, { recursive: true });
  if (!particles) await writeFile(path.join(dir, "model.vrm"), vrm);
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({
    name: str(m.name, 30) || "新角色", description: str(m.description, 200), author: str(m.author, 60),
    version: str(m.version, 20), license: str(m.license, 200), userCreated: true, model: particles ? "particles" : "model.vrm",
    ...(str(m.nameEn, 30) ? { nameEn: str(m.nameEn, 30) } : {}), ...(str(m.descriptionEn, 200) ? { descriptionEn: str(m.descriptionEn, 200) } : {}),
  }, null, 2), "utf8");
  await writeFile(path.join(dir, "persona.md"), persona, "utf8");
  await writeFile(path.join(dir, "voice.json"), JSON.stringify(voice, null, 2), "utf8");
  await writeFile(path.join(dir, "expressions.json"), JSON.stringify({ strength, idleSmile }, null, 2), "utf8");
  const look = cleanLook(parse("look.json"));
  if (look) await writeFile(path.join(dir, "look.json"), JSON.stringify(look, null, 2), "utf8");
  await loadCharacters();
  return characters.get(id);
}

/** 修改角色的名字、简介、人设。 */
export async function updateCharacter(id, { name, description, persona, voice, ttsProvider }) {
  const c = characters.get(id);
  if (!c) throw new Error("没有这个角色");
  const dir = path.join(CHAR_DIR, id);
  if (typeof persona === "string") {
    if (!persona.trim()) throw new Error("人设不能为空");
    if (persona.length > 8000) throw new Error("人设太长（最多 8000 字）");
    await writeFile(path.join(dir, "persona.md"), persona, "utf8");
  }
  // 声音按合成服务分开存：{ "cartesia": { zh, en, speed } }
  if (voice && typeof voice === "object" && typeof ttsProvider === "string" && /^[a-z0-9_-]{1,20}$/.test(ttsProvider)) {
    const ok = (v) => typeof v === "string" && v.length <= 80 && /^[\w-]*$/.test(v);
    if (!ok(voice.zh) || !voice.zh || !ok(voice.en ?? "")) throw new Error("声音设置不合法");
    const speed = Number(voice.speed);
    const all = await readJson(path.join(dir, "voice.json"), {});
    all[ttsProvider] = { zh: voice.zh, en: voice.en ?? "", speed: speed >= 0.6 && speed <= 1.5 ? speed : 1 };
    await writeFile(path.join(dir, "voice.json"), JSON.stringify(all, null, 2), "utf8");
  }
  if (typeof name === "string" || typeof description === "string") {
    const manifest = await readJson(path.join(dir, "manifest.json"), {});
    if (typeof name === "string" && name.trim()) manifest.name = name.trim().slice(0, 30);
    if (typeof description === "string") manifest.description = description.trim().slice(0, 200);
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  }
  await loadCharacters();
  return characters.get(id);
}

/** 移除用户导入的角色：文件夹挪到 backup/removed-characters，不直接删除。 */
export async function removeCharacter(id) {
  const c = characters.get(id);
  if (!c) throw new Error("没有这个角色");
  if (!c.userCreated) throw new Error("自带的角色不能移除");
  if (characters.size <= 1) throw new Error("至少要保留一个角色");
  const bin = path.join(ROOT, "backup", "removed-characters");
  await mkdir(bin, { recursive: true });
  await rename(path.join(CHAR_DIR, id), path.join(bin, `${id}-${Date.now()}`));
  await loadCharacters();
}
