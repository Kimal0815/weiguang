// 语音对话服务入口：静态页面 + 几个查询接口 + 浏览器的 WebSocket 连接。
// 运行：npm start   然后打开 http://localhost:3210
// 业务逻辑都在 lib/ 里：session（会话）、llm（模型）、tts（合成）、memory（记忆）、characters（角色包）、protocol（标签协议）
import http from "node:http";
import os from "node:os";
import { exec } from "node:child_process";
import path from "node:path";
import { appendFileSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { WebSocketServer } from "ws";
import { ROOT } from "./lib/util.mjs";
import { listModels, warmUp, DEFAULT_MODEL, complete } from "./lib/llm.mjs";
import { tts } from "./lib/tts/index.mjs";
import { getFacts, setFacts } from "./lib/memory.mjs";
import { loadCharacters, getCharacter, defaultCharacterId, CHAR_DIR, publicInfo, createCharacter, updateCharacter, removeCharacter, exportCharacter, importCharacter } from "./lib/characters.mjs";
import { Session, ASR_MODEL, charactersChanged, controlAll, deliverReminder, hasSessions } from "./lib/session.mjs";
import { takeDue, listReminders, removeReminder } from "./lib/reminders.mjs";
import { loadSavedKeys, keyStatus, keysReady, saveKey, onKeysChange } from "./lib/keys.mjs";
import { resetClients } from "./lib/llm.mjs";
import { getShape } from "./lib/shapes.mjs";
import { detectLocalModel, localModelInfo } from "./lib/local-llm.mjs";

// 没接住的错误：记到 logs/server-errors.log（带调用栈），服务继续运行。一次对话出错不该让整个程序停掉
const ERR_LOG = path.join(ROOT, "logs", "server-errors.log");
function logCrash(kind, e) {
  const line = `[${new Date().toISOString()}] ${kind}: ${e?.stack ?? e}\n`;
  console.error(line);
  try { mkdirSync(path.dirname(ERR_LOG), { recursive: true }); appendFileSync(ERR_LOG, line); } catch {}
}
process.on("uncaughtException", (e) => logCrash("uncaughtException", e));
process.on("unhandledRejection", (e) => logCrash("unhandledRejection", e));

const PORT = Number(process.env.PORT || 3210);
// 加 --lan 启动时，局域网里的手机、平板可以打开 display.html 只看角色。
// 局域网来的访问只能拿到显示页需要的文件，不能对话、不能读写角色和记忆。
const LAN = process.argv.includes("--lan") || process.env.LAN === "1";
const isLocal = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
const LAN_OK = (p) => p === "/display.html" || p === "/display.js" || p === "/i18n.js" || p === "/avatar.js" || p === "/orb.js" || p === "/weather.js" || p.startsWith("/vendor/") || p.startsWith("/models/") || (p.startsWith("/characters/") && /\.vrma?$/i.test(p));
const lanUrls = () => Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => `http://${i.address}:${PORT}`);

// 密钥不齐也照常启动：页面会引导用户去填
await loadSavedKeys();
onKeysChange(() => resetClients());
await detectLocalModel(); // 没填对话模型时，自动接上本机开着的 Ollama
setInterval(() => detectLocalModel().catch(() => {}), 30000); // 用户后来才装好或打开 Ollama 也能接上
if (!keysReady()) console.log("密钥还没填齐：打开页面，在“服务和密钥”里填写。");
await loadCharacters();
await warmUp();

const TYPES = { ".mjs": "text/javascript; charset=utf-8", ".wasm": "application/wasm", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".vrm": "application/octet-stream", ".json": "application/json; charset=utf-8" };
const PUBLIC = path.join(ROOT, "public");
// 渲染库直接从 node_modules 提供，不依赖外网
const VENDOR = {
  "/vendor/three/": path.join(ROOT, "node_modules", "three"),
  "/vendor/three-vrm/": path.join(ROOT, "node_modules", "@pixiv", "three-vrm", "lib"),
  "/vendor/three-vrm-animation/": path.join(ROOT, "node_modules", "@pixiv", "three-vrm-animation", "lib"),
  "/vendor/mediapipe/": path.join(ROOT, "node_modules", "@mediapipe", "tasks-vision"), // 摄像头识别，在浏览器里本机运行
};
/** 读取请求体，超过上限就拒绝。 */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("文件太大")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
const json = (res, code, obj) => res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(obj));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const urlPath = decodeURIComponent(url.pathname);
  try {
    if (!isLocal(req) && !LAN_OK(urlPath)) { res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("只能在运行程序的电脑上打开"); return; }
    // 改动数据的请求必须来自这个页面自己，防止别的网站借用户的浏览器偷偷调用
    if (req.method !== "GET" && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return json(res, 403, { error: "来源不对" });
    // 本机控制接口：让这台电脑上别的程序（别的 AI、脚本）指挥角色说话和变化。只有本机能访问（上面已经挡掉了局域网）
    if (urlPath === "/api/control") {
      if (req.method !== "POST") return json(res, 200, {
        usage: "POST JSON 到这个地址。字段都是可选的：say 要说的话（可以带 [happy] 这类标签），emotion 情绪，action 动作，form 变成什么形状，weather 是 rain / snow / clear",
        example: { say: "任务完成了。", emotion: "happy", form: "星" },
        emotions: ["neutral", "happy", "sad", "angry", "surprised", "relaxed", "excited", "shy", "worried", "smug", "sleepy", "pout"],
        actions: ["nod", "shake", "wave", "tilt", "bow", "shrug", "think", "cheer", "wink"],
      });
      try {
        const body = JSON.parse((await readBody(req, 8192)).toString("utf8"));
        const pages = controlAll(body && typeof body === "object" ? body : {});
        return json(res, 200, { ok: pages > 0, pages, note: pages ? undefined : "没有打开着的页面，角色没有收到。先在浏览器里打开对话页面" });
      } catch (e) { return json(res, 400, { error: String(e.message) }); }
    }
    if (urlPath === "/api/reminders") {
      if (req.method === "DELETE") await removeReminder(url.searchParams.get("id") ?? "");
      return json(res, 200, { reminders: await listReminders() });
    }
    if (urlPath === "/api/keys") {
      if (req.method === "PUT") {
        try {
          const body = JSON.parse((await readBody(req, 4096)).toString("utf8"));
          return json(res, 200, await saveKey(body.id, body.value));
        } catch (e) { return json(res, 400, { error: String(e.message) }); }
      }
      await detectLocalModel();
      return json(res, 200, { ...keyStatus(), local: localModelInfo() });
    }
    if (urlPath === "/api/info") return json(res, 200, { lan: LAN, urls: LAN ? lanUrls() : [] });
    if (urlPath === "/api/memory") {
      const id = url.searchParams.get("character") ?? defaultCharacterId();
      if (!getCharacter(id)) return json(res, 404, { error: "没有这个角色" });
      if (req.method === "DELETE") await setFacts(id, []);
      return json(res, 200, { character: id, facts: await getFacts(id) });
    }
    // 角色：新建（上传 VRM）、读取人设、修改、移除
    if (urlPath === "/api/characters" && req.method === "GET") {
      // 还没填密钥时页面连不上对话，但也要能把默认角色显示出来（只给显示用的信息，没有人设）
      return json(res, 200, { default: publicInfo(getCharacter(defaultCharacterId())) });
    }
    if (urlPath === "/api/characters" && req.method === "POST") {
      try {
        const c = await createCharacter(url.searchParams.get("name"), await readBody(req, 200 * 1024 * 1024), url.searchParams.get("lang"));
        charactersChanged();
        return json(res, 200, { character: publicInfo(c) });
      } catch (e) { return json(res, 400, { error: String(e.message) }); }
    }
    // 单文件角色包：导入、导出
    if (urlPath === "/api/characters/import" && req.method === "POST") {
      try {
        const c = await importCharacter(await readBody(req, 250 * 1024 * 1024));
        charactersChanged();
        return json(res, 200, { character: publicInfo(c) });
      } catch (e) { return json(res, 400, { error: String(e.message) }); }
    }
    const exp = urlPath.match(/^\/api\/characters\/([a-z0-9_-]+)\/export$/);
    if (exp) {
      try {
        const { filename, data } = await exportCharacter(exp[1]);
        res.writeHead(200, {
          "Content-Type": "application/zip", "Content-Length": data.length, "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="character.holochar"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        });
        return res.end(data);
      } catch (e) { return json(res, 404, { error: String(e.message) }); }
    }
    const one = urlPath.match(/^\/api\/characters\/([a-z0-9_-]+)$/);
    if (one) {
      const c = getCharacter(one[1]);
      if (!c) return json(res, 404, { error: "没有这个角色" });
      try {
        if (req.method === "PUT") {
          const body = JSON.parse((await readBody(req, 1024 * 1024)).toString("utf8"));
          await updateCharacter(c.id, { ...body, ttsProvider: tts.name });
          charactersChanged();
        } else if (req.method === "DELETE") {
          await removeCharacter(c.id);
          charactersChanged();
          return json(res, 200, { removed: one[1] });
        }
        return json(res, 200, { character: publicInfo(c), persona: c.persona });
      } catch (e) { return json(res, 400, { error: String(e.message) }); }
    }
    if (urlPath === "/api/shape") {
      // 说什么变什么：词 → 模型拼出来的立体形状（或一个表情符号作退路）
      try { return json(res, 200, await getShape(url.searchParams.get("word") ?? "")); }
      catch (e) { return json(res, 502, { error: String(e?.message ?? e) }); }
    }
    if (urlPath === "/api/emoji") {
      // 打字变形用：给一个词，请模型挑一个最贴切的表情符号（粒子按它的轮廓聚成形状）。只回一个符号。
      const word = [...(url.searchParams.get("word") ?? "").trim()].slice(0, 8).join("");
      if (!word) return json(res, 400, { error: "缺少 word" });
      try {
        const out = await complete({
          model: DEFAULT_MODEL, maxTokens: 20,
          system: "用户给你一个词。只回复一个最能代表它的 emoji 表情符号，不要任何别的字。实在没有合适的就回复：无",
          messages: [{ role: "user", content: word }],
        });
        const emoji = String(out ?? "").match(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u)?.[0] ?? "";
        return json(res, 200, { emoji });
      } catch (e) { return json(res, 502, { error: String(e?.message ?? e) }); }
    }
    if (urlPath === "/api/voices") {
      try { return json(res, 200, { ...(await tts.listVoices()), defaults: tts.defaultVoice, provider: tts.name }); }
      catch (e) { return json(res, 502, { error: String(e.message) }); }
    }
    let base = PUBLIC;
    let rel = urlPath === "/" ? "index.html" : urlPath;
    for (const [prefix, dir] of Object.entries(VENDOR)) {
      if (urlPath.startsWith(prefix)) { base = dir; rel = urlPath.slice(prefix.length); }
    }
    // 角色包里只对外提供模型文件，人设等文本不直接暴露
    if (urlPath.startsWith("/characters/")) {
      if (!/\.vrma?$/i.test(urlPath)) { res.writeHead(403).end(); return; }
      base = CHAR_DIR;
      rel = urlPath.slice("/characters/".length);
    }
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(base + path.sep)) { res.writeHead(403).end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "Cache-Control": "no-store" });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("找不到");
  }
});

// 两条 WebSocket：/ws 是对话（只允许本机），/mirror 把角色状态转给显示页
const wss = new WebSocketServer({ noServer: true });
const mirror = new WebSocketServer({ noServer: true });
const viewers = new Set();
let lastCharacterMsg = null;
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://x");
  const local = isLocal(req);
  if (url.pathname === "/ws" && local && keysReady()) return wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  if (url.pathname === "/mirror") {
    const role = url.searchParams.get("role");
    if (role === "view" || (role === "source" && local)) return mirror.handleUpgrade(req, socket, head, (ws) => mirror.emit("connection", ws, role));
  }
  socket.destroy();
});
mirror.on("connection", (ws, role) => {
  ws.on("error", () => {});
  if (role === "view") {
    viewers.add(ws);
    if (lastCharacterMsg) ws.send(lastCharacterMsg);
    ws.on("close", () => viewers.delete(ws));
    return; // 显示页发来的内容一律不理
  }
  ws.on("message", (data, isBinary) => {
    if (isBinary || data.length > 20000) return;
    const text = data.toString();
    if (text.startsWith('{"t":"c"')) lastCharacterMsg = text;
    for (const v of viewers) if (v.readyState === 1 && v.bufferedAmount < 100000) v.send(text);
  });
});
wss.on("connection", (browser) => {
  const session = new Session(browser);
  browser.on("message", (data, isBinary) => {
    if (isBinary) session.onAudio(data);
    else { try { session.onControl(JSON.parse(data.toString())); } catch (e) { console.error("控制消息出错:", e); } }
  });
  browser.on("close", () => session.close());
  browser.on("error", () => session.close());
});

// 提醒：每二十秒看一次有没有到点的。页面没开着时不取，留到下次有页面时再说（会说明原定是几点）
setInterval(async () => {
  if (!hasSessions()) return;
  for (const r of await takeDue().catch(() => [])) {
    const late = Date.now() - r.at > 120000, d = new Date(r.at);
    deliverReminder((late ? `原定 ${d.getHours()} 点 ${String(d.getMinutes()).padStart(2, "0")} 分的提醒：` : "") + r.text);
  }
}, 20000);

const OPEN = process.argv.includes("--open"); // 启动后自动打开浏览器（便携版用）
const openBrowser = () => { if (OPEN && process.platform === "win32") exec(`start "" "http://localhost:${PORT}"`); };
server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.log(`端口 ${PORT} 已被占用，程序可能已经在运行了。 Port ${PORT} is in use; the program may already be running.`);
    openBrowser();
    setTimeout(() => process.exit(1), 500);
  } else throw e;
});
server.listen(PORT, LAN ? "0.0.0.0" : "127.0.0.1", () => {
  openBrowser();
  console.log(`listening http://localhost:${PORT}  模型 ${DEFAULT_MODEL} · 识别 ${ASR_MODEL} · 合成 ${tts.label}`);
  if (LAN) console.log("手机显示页：" + (lanUrls().map((u) => u + "/display.html").join("  ") || "没找到局域网地址"));
});
