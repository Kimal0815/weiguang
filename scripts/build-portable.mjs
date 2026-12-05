// 打一个免安装的 Windows 便携版：解压后双击 Start.bat 就能用，不需要装 Node，也不需要命令行。
// 运行：npm run build:portable     产物：dist/HoloCompanion-win-x64/ 和同名 .zip
// 做法：把当前这份 Node 运行环境（node.exe）和程序文件放进一个文件夹。不含任何密钥、记忆、用户导入的角色。
import path from "node:path";
import { cp, mkdir, rm, writeFile, readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync, execSync } from "node:child_process";

const ROOT = path.join(import.meta.dirname, "..");
const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
const NAME = "HoloCompanion-win-x64";
const OUT = path.join(ROOT, "dist", NAME);
const APP = path.join(OUT, "app");

await rm(OUT, { recursive: true, force: true });
await mkdir(APP, { recursive: true });

// 1. 程序文件
for (const f of ["server.mjs", "package.json", "lib", "public"]) await cp(path.join(ROOT, f), path.join(APP, f), { recursive: true });
// 只带自带的角色，不带用户自己导入的（u- 开头）
for (const d of await readdir(path.join(ROOT, "characters"))) {
  if (!d.startsWith("u-")) await cp(path.join(ROOT, "characters", d), path.join(APP, "characters", d), { recursive: true });
}

// 2. 依赖：只带运行需要的包；three 很大，只带浏览器实际加载的部分
const deps = execSync("npm ls --omit=dev --all --parseable", { cwd: ROOT, encoding: "utf8" })
  .split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes("node_modules"))
  .map((l) => l.slice(l.lastIndexOf("node_modules") + "node_modules".length + 1));
for (const dep of [...new Set(deps)]) {
  const from = path.join(ROOT, "node_modules", dep), to = path.join(APP, "node_modules", dep);
  if (dep === "three") {
    await mkdir(path.join(to, "build"), { recursive: true });
    for (const f of ["package.json", "LICENSE"]) await cp(path.join(from, f), path.join(to, f));
    for (const f of ["three.module.js", "three.core.js"]) await cp(path.join(from, "build", f), path.join(to, "build", f));
    await cp(path.join(from, "examples", "jsm"), path.join(to, "examples", "jsm"), { recursive: true });
  } else {
    await cp(from, to, { recursive: true, filter: (src) => !/\.(map|md|ts)$/i.test(src) || /LICENSE|license/.test(src) });
  }
}

// 3. 运行环境
await mkdir(path.join(OUT, "runtime"), { recursive: true });
await cp(process.execPath, path.join(OUT, "runtime", "node.exe"));
const nodeLicense = path.join(path.dirname(process.execPath), "LICENSE");
if (existsSync(nodeLicense)) await cp(nodeLicense, path.join(OUT, "runtime", "NODE-LICENSE.txt"));

// 4. 启动脚本和说明。bat 文件用纯英文，避免不同语言的 Windows 上出现乱码
const bat = (args) => `@echo off\r\ntitle Holo Companion\r\ncd /d "%~dp0app"\r\necho.\r\necho  Holo Companion is starting. Your browser will open in a moment.\r\necho  Keep this window open while you use it. Close this window to stop.\r\necho.\r\n"%~dp0runtime\\node.exe" server.mjs --open${args}\r\necho.\r\necho  The program has stopped. Press any key to close this window.\r\npause >nul\r\n`;
await writeFile(path.join(OUT, "Start.bat"), bat(""), "latin1");
await writeFile(path.join(OUT, "Start (with phone display).bat"), bat(" --lan"), "latin1");
await writeFile(path.join(OUT, "README.txt"), "\ufeff" + `桌面伙伴 Holo Companion  ${pkg.version}
====================================

【怎么用】
1. 双击 Start.bat。会出现一个黑色窗口，然后浏览器自动打开。
   （第一次运行时 Windows 可能提示"已保护你的电脑"，点"更多信息"→"仍要运行"。）
2. 第一次使用：在页面右侧的"服务和密钥"里填三个密钥（每一项旁边有"去拿密钥"的链接）：
   - 对话模型：Claude 或 DeepSeek，任选一个
   - 语音识别：Deepgram
   - 语音合成：Cartesia
   密钥只保存在你这台电脑上。使用这些服务的费用由你直接付给它们。
3. 点"开始对话"，允许浏览器使用麦克风，就可以说话了。建议戴耳机。
4. 用完关掉黑色窗口。

【界面语言】
页面顶部的"界面语言"可以在中文和 English 之间切换。

【让角色看见你（可选）】
页面上的"摄像头"默认关闭。打开后角色会看向你、跟着你笑、回应挥手。画面只在本机浏览器里识别，不上传、不保存。

【没有密钥也能先用】
只填一个对话模型就能对话：语音识别和朗读会用浏览器和电脑自带的（效果差一些）。对话模型也可以填本机的 Ollama 等本地模型的地址。

【让他操作电脑】
页面上的"电脑助手"默认关闭。打开后可以说：打开计算器、下一首、十分钟后提醒我、帮我找一下某某文件。再打开"允许他看屏幕上的一块"，就可以说"翻译一下"，他会读那一块屏幕上的字并翻译给你听。他不会删除、移动或修改任何文件。

【他自己会做的事】
他会主动打招呼、记得上次聊到哪、没人理时自己变形玩、深夜自动变暗。页面上可以关掉"他可以主动开口"和"没人理他时自己玩"。

【放自己的角色】
把 .vrm 模型文件拖到页面上的黑色区域，起个名字存为新角色，再写人设、选声音。
别人分享的 .holochar 角色包也是拖进去。请只使用你有权使用的模型和角色形象。

【用手机或平板当显示屏】
双击 "Start (with phone display).bat"，页面上会显示一个地址，手机连同一个 Wi-Fi 后用浏览器打开它。

【你的数据在哪里】
都在这个文件夹的 app\\data 里（密钥、记忆）和 app\\characters 里（角色）。删掉整个文件夹就是卸载。

【许可】
自带角色的模型：VRoid 项目的 AvatarSample_D 和 AvatarSample_E，pixiv 已放弃版权（CC0）。
测试用模型：VRM1_Constraint_Twist_Sample，(c) 2022 pixiv Inc.，VRM Public License 1.0。
运行环境 Node.js 及各开源组件的许可见 runtime 和 app\\node_modules 里各自的 LICENSE 文件。

------------------------------------
HOW TO USE (English)
1. Double-click Start.bat. A console window appears and your browser opens.
   (If Windows shows "Windows protected your PC", click "More info" then "Run anyway".)
2. First run: in the page's key panel, paste your own API keys for a chat model
   (Claude or DeepSeek), Deepgram (speech recognition) and Cartesia (speech synthesis).
   Keys stay on this computer. You pay those services directly.
3. Click the start button, allow the microphone, and talk. Headphones recommended.
4. Close the console window to stop.
Drag a .vrm model onto the black stage to add your own character.
The interface follows your browser language; switch it with the "Interface" menu at the top.
`, "utf8");

// 5. 自检：包里不能有密钥、记忆、日志
const banned = [".env", "data", "logs", "backup", ".cache", "reports", "scripts", ".git"];
const leaked = banned.filter((b) => existsSync(path.join(APP, b)));
if (leaked.length) { console.error("包里混进了不该有的东西：" + leaked.join("、")); process.exit(1); }

async function size(dir) {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await size(p) : (await stat(p)).size;
  }
  return total;
}
console.log(`文件夹：${OUT}（${Math.round((await size(OUT)) / 1048576)} MB）`);

// 6. 压成 zip（用 Windows 自带的 tar）
const zip = path.join(ROOT, "dist", NAME + ".zip");
await rm(zip, { force: true });
try {
  execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), ["-a", "-cf", zip, NAME], { cwd: path.join(ROOT, "dist") });
  console.log(`压缩包：${zip}（${Math.round((await stat(zip)).size / 1048576)} MB）`);
} catch (e) {
  console.error("压缩失败（文件夹本身可以直接用）：" + (e?.message ?? e));
}
