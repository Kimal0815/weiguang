// 让支持 MCP 的 AI 程序（Claude 桌面版、Claude Code 等）把微光当成自己的声音和身体。
// 这个脚本只是个转接头：那些程序通过标准输入输出和它说话，它把指令转给本机正在运行的桌面伙伴（/api/control）。
//
// 用法：先照常启动桌面伙伴并在浏览器里打开页面，然后在那个 AI 程序的 MCP 配置里加上：
//   { "command": "node", "args": ["<这个项目的路径>/scripts/mcp-server.mjs"] }
// 端口不是 3210 时，设环境变量 HOLO_PORT。
import { createInterface } from "node:readline";

const BASE = `http://127.0.0.1:${process.env.HOLO_PORT || 3210}`;
const EMOTIONS = ["neutral", "happy", "sad", "angry", "surprised", "relaxed", "excited", "shy", "worried", "smug", "sleepy", "pout"];
const ACTIONS = ["nod", "shake", "wave", "tilt", "bow", "shrug", "think", "cheer", "wink"];

const TOOLS = [
  {
    name: "say",
    description: "Speak a sentence aloud through the desktop companion (a glowing particle character on the user's desk). Keep it to one or two short sentences; it is read out by a voice. Optionally set the emotion, a gesture, or a shape to morph into while speaking.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "What to say. Plain spoken language, no markdown." },
        emotion: { type: "string", enum: EMOTIONS },
        action: { type: "string", enum: ACTIONS },
        form: { type: "string", description: "Morph into a shape while speaking: 心 (heart), 星系 (galaxy), 行星 (planet), 螺旋 (DNA helix), 花, 树, 星, 月, 立方, 鲲 (a giant fish swimming past, about 16 seconds), or any single emoji." },
      },
      required: ["text"],
    },
  },
  {
    name: "express",
    description: "Change how the desktop companion looks without speaking: an emotion (colour and motion of the particles), a gesture, or a shape to morph into.",
    inputSchema: { type: "object", properties: { emotion: { type: "string", enum: EMOTIONS }, action: { type: "string", enum: ACTIONS }, form: { type: "string" } } },
  },
  {
    name: "weather",
    description: "Set the scene around the desktop companion: rain (with clouds, lightning and sound), snow, or clear.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["rain", "snow", "clear"] } }, required: ["kind"] },
  },
];

async function control(body) {
  try {
    const r = await fetch(BASE + "/api/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    const d = await r.json();
    if (d.error) return { text: "Failed: " + d.error, isError: true };
    return d.ok ? { text: "Done." } : { text: "The companion is running but no page is open, so nothing happened. Ask the user to open the companion page in their browser.", isError: true };
  } catch {
    return { text: `Could not reach the desktop companion at ${BASE}. Ask the user to start it.`, isError: true };
  }
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
createInterface({ input: process.stdin }).on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return; // 通知，不用回
  const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
  if (msg.method === "initialize") return reply({ protocolVersion: msg.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "holo-companion", version: "0.1.0" } });
  if (msg.method === "ping") return reply({});
  if (msg.method === "tools/list") return reply({ tools: TOOLS });
  if (msg.method === "tools/call") {
    const a = msg.params?.arguments ?? {};
    const name = msg.params?.name;
    let r;
    if (name === "say") r = await control({ say: String(a.text ?? ""), emotion: a.emotion, action: a.action, form: a.form });
    else if (name === "express") r = await control({ emotion: a.emotion, action: a.action, form: a.form });
    else if (name === "weather") r = await control({ weather: a.kind });
    else return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Unknown tool: " + name } });
    return reply({ content: [{ type: "text", text: r.text }], isError: Boolean(r.isError) });
  }
  send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found: " + msg.method } });
});
