// 打一个"解压后双击就能用"的 Windows 版：Weiguang.exe 打开桌面上的微光，不用装 Node，也不用命令行。
// 运行：npm run build:app     产物：dist/Weiguang-win-x64/ 和 dist/Weiguang-win-x64.zip
// 做法：Electron 本身就带着 Node。把 Electron 的运行文件拷过来、把 electron.exe 改名，程序放进 resources/app。
// 不含任何密钥、记忆、日志、用户导入的角色。
import path from "node:path";
import { cp, mkdir, rm, writeFile, readFile, readdir, stat, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync, execSync } from "node:child_process";

const ROOT = path.join(import.meta.dirname, "..");
const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
const NAME = "Weiguang-win-x64";
const OUT = path.join(ROOT, "dist", NAME);
const APP = path.join(OUT, "resources", "app");
const ELECTRON = path.join(ROOT, "node_modules", "electron", "dist");
if (!existsSync(path.join(ELECTRON, "electron.exe"))) { console.error("没找到 Electron 的运行文件：先运行 npm install"); process.exit(1); }

await rm(OUT, { recursive: true, force: true });
await mkdir(path.dirname(OUT), { recursive: true });

// 1. Electron 运行文件；electron.exe 改名，去掉它自带的示例程序
await cp(ELECTRON, OUT, { recursive: true });
await rename(path.join(OUT, "electron.exe"), path.join(OUT, "Weiguang.exe"));
await rm(path.join(OUT, "resources", "default_app.asar"), { force: true });
// 界面语言文件只留中英文（其他几十种语言的文件占几十 MB）
for (const f of await readdir(path.join(OUT, "locales"))) if (!/^(en-US|en-GB|zh-CN|zh-TW)\.pak$/.test(f)) await rm(path.join(OUT, "locales", f));

// 2. 程序文件
await mkdir(APP, { recursive: true });
for (const f of ["server.mjs", "lib", "public", "electron", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "README.md"]) {
  if (existsSync(path.join(ROOT, f))) await cp(path.join(ROOT, f), path.join(APP, f), { recursive: true });
}
for (const d of await readdir(path.join(ROOT, "characters"))) {
  if (!d.startsWith("u-")) await cp(path.join(ROOT, "characters", d), path.join(APP, "characters", d), { recursive: true });
}
// package.json：入口改成桌面程序；去掉开发用的东西
const appPkg = { name: "weiguang", productName: "Weiguang", version: pkg.version, description: pkg.description, license: pkg.license, author: pkg.author, type: pkg.type, main: "electron/main.cjs", dependencies: pkg.dependencies };
await writeFile(path.join(APP, "package.json"), JSON.stringify(appPkg, null, 2));

// 3. 运行需要的依赖；three 很大，只带浏览器实际加载的部分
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

// 4. 说明（中英），放在最外层，用户第一眼看到
await writeFile(path.join(OUT, "README.txt"), "﻿" + `Mote (微光) ${pkg.version}
=====================

HOW TO USE
1. Double-click Weiguang.exe. Mote appears at the bottom right of your screen.
   If Windows says "Windows protected your PC", click "More info", then "Run anyway".
2. Click Mote to start talking, click again to stop. Right-click it for the menu:
   settings, computer assistant, become the Kun, quit.
3. You need one chat model:
   - Free: install Ollama (https://ollama.com) and pull a model such as qwen3.
     Mote connects to it automatically; nothing to fill in.
   - Better: paste a Claude or DeepSeek key under "Services and keys" in Settings.
   Keys stay on this computer. You pay those services directly.
4. To let it open websites and apps, play music or set reminders, right-click it
   and tick "Computer assistant". It can never delete, move or change your files.

YOUR DATA
Everything lives in resources\\app\\data. Delete the whole folder to uninstall.

LICENSE
Business Source License 1.1 (resources\\app\\LICENSE). Free for individuals and small teams.
Public use must credit "Based on Weiguang (Mote) by Kim" with a link to
https://github.com/Kimal0815/weiguang

------------------------------------
中文说明

1. 双击 Weiguang.exe，微光会出现在屏幕右下角。
   Windows 提示"已保护你的电脑"时：点"更多信息"→"仍要运行"。
2. 单击微光开始说话，再单击停止。右键他有菜单：设置、电脑助手、变成鲲、退出。
3. 需要一个对话模型，二选一：
   - 免费：装好 Ollama（https://ollama.com）并下载一个模型，比如 qwen3，微光会自动接上。
   - 效果更好：在设置页的"服务和密钥"里填一个 Claude 或 DeepSeek 的密钥。
   密钥只保存在你这台电脑上，费用由你直接付给这些服务。
4. 想让他开网页、开程序、放歌、定提醒：右键他，勾上"电脑助手"。他不能删除、移动或修改任何文件。
你的数据都在 resources\\app\\data 里，删掉整个文件夹就是卸载。
协议：BSL 1.1，个人和小团队可免费商用，公开使用请注明"Based on Weiguang (Mote) by Kim"并附上仓库链接。
`, "utf8");

// 5. 自检：包里不能有密钥、记忆、日志
const banned = [".env", "data", "logs", "backup", ".cache", "reports", "scripts", ".git", "CLAUDE.md", "HANDOFF.md"];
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

// 6. 压成 zip（Windows 自带的 tar）
const zip = path.join(ROOT, "dist", NAME + ".zip");
await rm(zip, { force: true });
execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), ["-a", "-cf", zip, NAME], { cwd: path.join(ROOT, "dist") });
console.log(`压缩包：${zip}（${Math.round((await stat(zip)).size / 1048576)} MB）`);
