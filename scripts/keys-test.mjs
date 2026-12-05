// 密钥设置流程的测试：不带任何密钥启动一个服务，检查它能启动、会引导填写、拒绝坏密钥、接受好密钥。
// 运行：npm run test:keys   （好密钥从 .env 里取，只在本机传给测试用的服务，测试结束后删除）
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { rm, readFile } from "node:fs/promises";
import WebSocket from "ws";

const ROOT = path.join(import.meta.dirname, "..");
const PORT = 3299;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYS_DIR = path.join(os.tmpdir(), `holo-keys-test-${Date.now()}`);
const real = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, DEEPGRAM_API_KEY: process.env.DEEPGRAM_API_KEY, CARTESIA_API_KEY: process.env.CARTESIA_API_KEY };

// 子进程的环境里去掉所有密钥
const env = { ...process.env, PORT: String(PORT), KEYS_DIR, MEMORY_DIR: path.join(KEYS_DIR, "memory") };
for (const k of Object.keys(env)) if (/_API_KEY$/.test(k)) delete env[k];
// 设了 APP_DIR / NODE_BIN 就测那一份程序（用来测打包后的便携版）
const APP_DIR = process.env.APP_DIR || ROOT;
const child = spawn(process.env.NODE_BIN || process.execPath, ["server.mjs"], { cwd: APP_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
child.stdout.on("data", (d) => { out += d; });
child.stderr.on("data", (d) => { out += d; });

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "通过" : "失败"}  ${name}${detail ? "  " + detail : ""}`); };
const put = async (id, value, headers = {}) => {
  const r = await fetch(BASE + "/api/keys", { method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ id, value }) });
  return { status: r.status, body: await r.json() };
};
const wsOpens = () => new Promise((resolve) => {
  const w = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  w.on("open", () => { resolve(true); w.close(); });
  w.on("error", () => resolve(false));
});
const secretsLeaked = (text) => Object.values(real).some((v) => v && text.includes(v));

try {
  const t0 = Date.now();
  while (!out.includes("listening") && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 100));
  check("没有任何密钥也能启动", out.includes("listening"), out.includes("listening") ? "" : out.slice(0, 300));

  let s = await (await fetch(BASE + "/api/keys")).json();
  check("状态显示还不能对话", s.ready === false && s.keys.every((k) => !k.set));
  check("密钥没齐时拒绝对话连接", !(await wsOpens()));
  check("页面能打开", (await fetch(BASE + "/")).status === 200);
  const files = ["/app.js", "/avatar.js", "/display.html", "/vendor/three/build/three.module.js", "/vendor/three/build/three.core.js", "/vendor/three/examples/jsm/loaders/GLTFLoader.js", "/vendor/three-vrm/three-vrm.module.js", "/vision.js", "/orb.js", "/weather.js", "/vendor/three-vrm-animation/three-vrm-animation.module.js", "/vendor/mediapipe/vision_bundle.mjs", "/vendor/mediapipe/wasm/vision_wasm_internal.wasm", "/models/face_landmarker.task", "/models/gesture_recognizer.task"];
  const missing = [];
  for (const f of files) if ((await fetch(BASE + f)).status !== 200) missing.push(f);
  check("页面需要的文件都在", missing.length === 0, missing.join(" "));

  let r = await put("DEEPGRAM_API_KEY", "not-a-real-key-123");
  check("拒绝无效的 Deepgram 密钥", r.status === 400 && /无效/.test(r.body.error), r.body.error);
  r = await put("ANTHROPIC_API_KEY", "sk-ant-not-a-real-key");
  check("拒绝无效的 Claude 密钥", r.status === 400 && /无效/.test(r.body.error), r.body.error);
  r = await put("CARTESIA_API_KEY", "not-a-real-key-123");
  check("拒绝无效的 Cartesia 密钥", r.status === 400 && /无效/.test(r.body.error), r.body.error);
  r = await put("SOMETHING_ELSE", "x");
  check("拒绝不认识的密钥名", r.status === 400);
  r = await put("DEEPGRAM_API_KEY", "has space");
  check("拒绝带空格的密钥", r.status === 400);
  r = await put("DEEPGRAM_API_KEY", "x", { Origin: "http://evil.example" });
  check("拒绝别的网站发来的修改请求", r.status === 403);
  s = await (await fetch(BASE + "/api/keys")).json();
  check("坏密钥都没有被存下来", s.keys.every((k) => !k.set));

  if (real.ANTHROPIC_API_KEY && real.DEEPGRAM_API_KEY && real.CARTESIA_API_KEY) {
    let leaked = false;
    r = await put("DEEPGRAM_API_KEY", real.DEEPGRAM_API_KEY);
    check("只有语音密钥、没有对话模型时仍不能对话", r.status === 200 && r.body.ready === false);
    for (const id of ["DEEPGRAM_API_KEY", "CARTESIA_API_KEY", "ANTHROPIC_API_KEY"]) {
      r = await put(id, real[id]);
      leaked ||= secretsLeaked(JSON.stringify(r.body));
      check(`接受有效的 ${id}`, r.status === 200 && r.body.keys.find((k) => k.id === id).set, r.body.error ?? "");
    }
    s = await (await fetch(BASE + "/api/keys")).json();
    check("三个都填好后可以对话", s.ready === true);
    check("填好后对话连接能建立", await wsOpens());
    leaked ||= secretsLeaked(JSON.stringify(s)) || secretsLeaked(out);
    check("接口返回和服务日志里都没有密钥内容", !leaked);
    const file = JSON.parse(await readFile(path.join(KEYS_DIR, "keys.json"), "utf8"));
    check("密钥写进了本机的 keys.json", Object.keys(file).length === 3);
    r = await put("CARTESIA_API_KEY", "");
    check("清掉语音合成的密钥后仍能对话（退到系统自带的声音）", r.status === 200 && r.body.ready === true);
    r = await put("ANTHROPIC_API_KEY", "");
    check("清掉对话模型的密钥后变成不能对话", r.status === 200 && r.body.ready === false);
  } else console.log("跳过  有效密钥的测试（.env 里没有齐全的密钥）");
} finally {
  child.kill();
  await rm(KEYS_DIR, { recursive: true, force: true });
}
const failed = results.filter((x) => !x).length;
console.log(failed ? `\n结果：${failed} 项失败` : "\n结果：全部通过");
process.exit(failed ? 1 : 0);
