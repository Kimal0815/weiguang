# Mote · 微光

**Talk to your computer. A calm cloud of light on your desktop that opens apps, plays music, sets reminders and translates your game chat, just from your voice.**
用说话控制电脑。一团住在桌面上的光：开程序、放歌、定提醒、翻译游戏聊天，开口就行。

**[Download for Windows / 下载 Windows 版](https://github.com/Kimal0815/weiguang/releases/latest)**: unzip, double-click `Weiguang.exe`. No install, no command line. 解压后双击 `Weiguang.exe`，不用安装，不用命令行。

<p align="center"><img src="docs/demo.webp" width="720" alt="Mote turns into a rocket, then into the Kun, a giant fish that swims across the whole desktop"></p>

If you like it, a ⭐ star helps a lot. 觉得有意思的话，请点个 Star。

[English](#english) · [中文](#中文)

> Status: early alpha, built and tested by one developer; expect rough edges. 早期测试版。

---

## English

### What it does

- **Voice control of your PC**: "open the browser", "next song", "volume down", "remind me at 3 pm", "find my resume". Turn it on with a right-click. It can never delete, move, rename or change files.
- **Game chat translation**: it watches a corner of the screen and reads new foreign-language lines aloud in your language.
- **Free to start**: works with [Ollama](https://ollama.com) on your own computer with no key at all; or add a Claude or DeepSeek key for better answers.
- **Voice conversation** with interruption: speak over it and it stops to listen. Remembers what you talked about last time.
- **Mote**, the default character: tens of thousands of particles that gather and scatter as it listens, thinks and speaks. Say "turn into a dragon" or "a guitar" and the particles build a 3D version of it. Ask for the Kun and a giant fish swims across your whole desktop.
- **Desktop character**: a transparent, draggable window that floats above other windows. Clicks pass through everywhere except the character.
- **Bring your own character**: import any VRM model with expressions and hair/cloth physics, write its personality, and share it as a single `.holochar` file.
- **No subscription**: you pay the services you choose directly, and keys stay on your computer.
- Chinese and English interface and conversation.

### Quick start

1. [Download](https://github.com/Kimal0815/weiguang/releases/latest) `Weiguang-win-x64.zip`, unzip, double-click `Weiguang.exe`.
2. Give it a brain: install [Ollama](https://ollama.com) and pull a model (`ollama pull qwen3`), and Mote connects by itself. Or paste a Claude or DeepSeek key in Settings.
3. Click Mote and talk. Right-click it and tick "Computer assistant" to let it operate your PC.

Optional: Deepgram (speech recognition) and Cartesia (voice) keys give the best voice quality; without them Windows' built-in recognition and voices are used.

### Run from source

Requires Windows 10/11 (assistant and screen features are Windows-only) and [Node.js](https://nodejs.org/) 22+.

```bash
npm install
npm start          # then open http://localhost:3210 and enter your keys
npm run pet        # the floating desktop character
```

On Windows you can also double-click `start-weiguang.cmd` for the desktop character.

### Privacy

Camera and screen reading are off until you turn them on, and run on your computer. Keys, memory and reminders are stored only in the local `data/` folder. Conversation text is sent to the model and voice services you choose.

### FAQ

**Is it a voice assistant for Windows, like Siri for PC?**
Yes. Mote is a desktop voice assistant for Windows: say "open the browser", "next song", "volume down" or "remind me at 3 pm" and it does it. It also chats, remembers you, and turns into shapes as it talks.

**Can I use it free, without an API key?**
Yes. Install [Ollama](https://ollama.com), pull a local model such as `ollama pull qwen3`, and Mote connects by itself. Nothing leaves your computer except what you choose to send.

**Is it a desktop pet?**
It is a desktop companion that floats on top of your windows like a desktop pet or desktop mascot, but it is built to do things: control your PC by voice, translate game chat, set reminders.

**How is it different from Razer's Project AVA or other AI desktop companions?**
You can run it today, it is source-available, and you choose the brain: Claude, DeepSeek, or a free local LLM. You can also import any VRM anime character instead of the default cloud of light.

**Can it translate game chat?**
Yes. Turn on screen reading, pick the corner where the chat box is, and say "keep watching". New lines in other languages are read aloud in your language. Text recognition runs on your PC.

**Is it safe to let it control my computer?**
It can open websites, apps and folders, search, control music and volume, and set timers and reminders. It can never delete, move, rename or change files, and text on the screen can never make it act.

### License

Source-available under the **Business Source License 1.1** (see [`LICENSE`](LICENSE)):

- Free for anyone to read, modify and use for non-production purposes.
- Free for production and commercial use by individuals and by organizations with less than **US$1,000,000** in combined revenue and funding over the last 12 months, **as long as every public use credits "Based on Weiguang (Mote) by Kim" with a link to this repository (https://github.com/Kimal0815/weiguang)**.
- Larger organizations need a commercial license. Open an issue to ask.
- Each version becomes **Apache-2.0** four years after release (this version: 2030-12-04).

This is not an OSI-approved open-source license. Third-party components keep their own licenses; see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Contributions: see [`CONTRIBUTING.md`](CONTRIBUTING.md).

---

## 中文

### 能做什么

- **用说话控制电脑**："打开浏览器""下一首""音量小一点""下午三点提醒我""帮我找一下简历"。右键他就能打开这个功能。他永远不能删除、移动、改名或修改文件。
- **游戏聊天翻译**：盯着屏幕的一角，有新的外语就用你的语言念出来。
- **免费就能用**：装好本机的 [Ollama](https://ollama.com)，不用填任何密钥；想要更好的回答，再填一个 Claude 或 DeepSeek 的密钥。
- **语音对话**，可以随时插话打断；记得你们上次聊到哪。
- **默认角色微光**：几万个粒子，听、想、说时聚散变化。说"变成一条龙""变成吉他"，粒子会拼出它的立体样子；说"变成鲲"，一条巨鱼会游过你的整个桌面。
- **桌面角色**：透明、可拖动、浮在其他窗口上面；角色以外的地方点击会穿过去。
- **导入自己的角色**：任何 VRM 模型都能导入，带表情和头发衣服的物理；可以写人设，打包成一个 `.holochar` 文件分享。
- **不订阅**：费用直接付给你选的服务，密钥只存在你的电脑上。
- 中英文界面和对话。

### 快速开始

1. [下载](https://github.com/Kimal0815/weiguang/releases/latest) `Weiguang-win-x64.zip`，解压，双击 `Weiguang.exe`。
2. 给他一个大脑：装好 [Ollama](https://ollama.com) 并下载一个模型（`ollama pull qwen3`），微光会自己接上；或者在设置里填一个 Claude 或 DeepSeek 的密钥。
3. 单击微光开始说话。右键他，勾上"电脑助手"，就能让他操作电脑。

可选：填 Deepgram（语音识别）和 Cartesia（声音）的密钥，声音效果最好；不填时用 Windows 自带的识别和声音。

### 从源代码运行

需要 Windows 10/11（电脑助手和读屏只支持 Windows）和 [Node.js](https://nodejs.org/) 22 或更新。

```bash
npm install
npm start          # 然后打开 http://localhost:3210 填写密钥
npm run pet        # 桌面上的悬浮角色
```

在 Windows 上也可以双击 `start-weiguang.cmd` 打开桌面角色。

### 隐私

摄像头和读屏在你打开之前都是关的，只在你的电脑上处理。密钥、记忆和提醒只存在本机的 `data/` 文件夹里。对话文字会发给你选的模型和语音服务。

### 常见问题

**它是 Windows 上的语音助手吗？类似电脑版的 Siri？**
是的。微光是 Windows 桌面语音助手：说"打开浏览器""下一首""音量小一点""下午三点提醒我"，它就去做。它也能聊天、记得你，说话时还会变成各种形状。

**不填 API 密钥能免费用吗？**
能。装好 [Ollama](https://ollama.com)，下载一个本地大模型（比如 `ollama pull qwen3`），微光会自己接上。

**它是桌宠吗？**
它像桌面宠物一样浮在窗口上面，但它主要是用来做事的：用语音控制电脑、翻译游戏聊天、定提醒。

**能翻译游戏里的聊天吗？**
能。打开读屏功能，选聊天框所在的那一角，说"一直盯着"。有新的外语就用你的语言念出来，文字识别在你的电脑上完成。

**让它控制电脑安全吗？**
它能打开网页、应用和文件夹，搜索，控制音乐和音量，定时提醒。它永远不能删除、移动、改名或修改文件，屏幕上的文字也不能让它执行任何操作。

**关键词**：语音控制电脑、电脑语音助手、AI 桌宠、桌面宠物、桌面助手、本地大模型、Ollama 语音助手、游戏翻译、VRM 二次元角色、粒子特效。

### 协议

源代码公开，使用 **Business Source License 1.1**（见 [`LICENSE`](LICENSE)）：

- 任何人都可以免费阅读、修改，并用于非生产用途。
- 个人，以及最近 12 个月收入加融资合计低于 **100 万美元**的团队，可以免费用于生产和商业用途，**前提是每一处公开使用都注明"Based on Weiguang (Mote) by Kim"并附上本仓库链接（https://github.com/Kimal0815/weiguang）**。
- 超过这个规模需要购买商用授权，请开 issue 联系。
- 每个版本发布四年后自动转为 **Apache-2.0**（这个版本：2030-12-04）。

这不是 OSI 认可的开源协议。第三方组件保留各自的协议，见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。参与贡献见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。
