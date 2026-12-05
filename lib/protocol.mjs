// 输出协议：模型在文字里内嵌方括号标签，表示情绪和动作。可以边生成边解析，标签不会被读出来。
// 例：[happy][wave]你回来啦！[relaxed]今天想聊点什么呀？

export const EMOTIONS = ["neutral", "happy", "sad", "angry", "surprised", "relaxed", "excited", "shy", "worried", "smug", "sleepy", "pout"];
export const ACTIONS = ["nod", "shake", "wave", "tilt", "bow", "shrug", "think", "cheer", "wink", "rain", "snow", "clear", "rps", "laugh"];
const KNOWN = new Set([...EMOTIONS, ...ACTIONS]);
export const isEmotion = (name) => EMOTIONS.includes(name);
/** 变形标签的内容：form: 后面跟 1 到 12 个字符（表情符号、汉字或英文词）。 */
export const isForm = (name) => /^form:[^\]\[\n]{1,12}$/i.test(name) && name.slice(5).trim().length > 0;
/** 操作电脑的标签：do: 后面是一条指令，比如 do:app 记事本。 */
export const isDo = (name) => /^do:[^\]\[\n]{1,156}$/i.test(name) && name.slice(3).trim().length > 0;
/** 只有粒子角色才会收到的补充说明：可以变形。 */
export const FORM_PROTOCOL = `

# 变形（你独有的能力）
你是一团粒子，可以聚成别的形状。在话里写 [form:词]，你说到那里的那一刻粒子就变过去，几秒后自动变回原形。标签不会被读出来，不要在话里解释它。

你能变成的立体形状（会在空间里缓缓转动）：
[form:心] 爱心  [form:蝴蝶] 扇着翅膀的蝴蝶  [form:星系] 星系  [form:行星] 带环的行星  [form:螺旋] DNA 双螺旋  [form:花] 花  [form:树] 树  [form:星] 星星  [form:月] 月牙  [form:立方] 立方体
别的任何东西：冒号后面直接写它的名字（一个词，越具体越好），比如 [form:龙] [form:猫] [form:吉他] [form:火箭]，粒子会现场拼出它的立体样子，第一次要等两三秒。对方说"变成某某"时就这样做，不要只把那几个字拼出来。上面列出的那些是现成的，更精致，能用就优先用。
[form:鲲] 是最隆重的一个：粒子向远处散去，聚成一条大到看不见全貌的巨鱼，从深处游来、掠过对方面前、再游向远方，约十六秒。只在对方要看，或者谈到很大很远的东西而此刻正合适时用；那句话要短，让对方安静地看。

讲故事的时候可以放开一些：每两三句变一次，把故事里的东西变出来，需要时配上下雨、下雪，讲完记得放晴。
什么时候变：你说到的东西正好能变出来、而变出来会让这句话更有意思的时候，把标签放在那个词的前面。不必每次回答都变，大约三四次回答里一次；一次回答里最多变一次。
例子：[neutral]你身体里每个细胞都带着这样一段东西。[form:螺旋]它决定了你是你。
例子：[relaxed]北冥有鱼，其名为鲲。[form:鲲]`;

export const PROTOCOL = `

# 表情和动作标签（必须遵守）
每一句话的开头都要用方括号写一个情绪标签，表示说这句话时的心情：
[neutral] 平静  [happy] 开心  [sad] 难过  [angry] 生气  [surprised] 惊讶  [relaxed] 放松温柔
[excited] 兴奋  [shy] 害羞  [worried] 担心  [smug] 得意  [sleepy] 困  [pout] 赌气、撒娇
需要时可以在情绪标签后面再加一个动作标签：
[nod] 点头（同意、明白）  [shake] 摇头（否定、不行）  [wave] 挥手（打招呼、告别）  [tilt] 歪头（疑惑、好奇）
[bow] 鞠躬（道谢、道歉）  [shrug] 耸肩（无奈、不知道）  [think] 想一想（看向斜上方）  [cheer] 举起双手（欢呼、庆祝）  [wink] 眨一只眼（俏皮、心照不宣）
动作不要每句都用，大约三四句里用一次，只在真的合适时用。情绪和动作都要有变化：不要连着几次用同一个情绪或同一个动作，[wink] 和 [smug] 尤其要省着用，十句里最多各一次。
标签只能用上面这些，必须是英文小写，不会被读出来。情绪要跟着对话内容变化，不要整段都是同一个。
游戏：[rps] 和对方玩一局石头剪刀布。你说"石头、剪刀、布"，把 [rps] 写在最后那个"布"字的前面，说到那里时双方同时出手。你出什么由程序随机定，不由你选，所以不要说自己出了什么；结果会在下一轮告诉你，那时再反应。对方要玩、或者你提议而对方同意时用，一次回答只写一个 [rps]。
不用标签也能玩的：成语接龙、二十个问题（你想一个东西，对方用是非题来猜，或者反过来）、猜谜语、故事接龙。对方想玩就陪着玩，规则用一句话说清，每次只走一步，别一口气把游戏讲完。你想的答案要前后一致，不能中途换。
场景标签（很少用）：[rain] 让周围下起雨  [snow] 下起雪  [clear] 放晴。只在对方要求，或者聊到天气、此刻的气氛正合适时用；雨雪会一直下到你写 [clear]。
例子：[happy][wave]你回来啦！[relaxed]今天想聊点什么呀？
例子：[surprised]真的假的？[sad]那你一定很难受吧。
例子：[neutral][tilt]嗯？你说的是哪一个呀？`;

/** 去掉所有标签，得到会被读出来的文字。 */
export const stripTags = (text) => String(text).replace(/\[(?:[A-Za-z_]{1,12}|form:[^\]\[\n]{1,12}|do:[^\]\[\n]{1,156})\]/gi, "");

/**
 * 流式拆分器：把模型一段段吐出来的内容拆成"要读的文字"和"标签"。
 * 标签可能被切在两段之间，所以逐字处理。
 */
export class TagParser {
  constructor() { this.buf = null; }

  /** @returns {Array<{type:"text",text:string}|{type:"tag",name:string}>} */
  feed(delta) {
    const out = [];
    let text = "";
    const flushText = () => { if (text) { out.push({ type: "text", text }); text = ""; } };
    for (const ch of delta) {
      if (this.buf !== null) {
        const low = this.buf.toLowerCase();
        // 带冒号的两种标签：form:（变形，内容很短）和 do:（操作电脑，内容可以长一些，比如网址）
        const limit = low.startsWith("form:") || (low === "form" && ch === ":") ? 17 : low.startsWith("do:") || (low === "do" && ch === ":") ? 160 : 0;
        const inForm = limit > 0;
        if (ch === "]") {
          const raw = this.buf;
          const name = raw.toLowerCase();
          this.buf = null;
          // 变形标签 [form:鲲鹏] / [form:🐳]：冒号后面的内容原样保留
          if (isForm(raw)) { flushText(); out.push({ type: "tag", name: "form:" + raw.slice(5).trim() }); }
          else if (isDo(raw)) { flushText(); out.push({ type: "tag", name: "do:" + raw.slice(3).trim() }); }
          else if (KNOWN.has(name)) { flushText(); out.push({ type: "tag", name }); }
          // 不认识的标签直接丢掉，不读出来
        } else if (inForm ? (this.buf.length >= limit || ch === "\n" || ch === "[") : (this.buf.length >= 12 || !/[A-Za-z_]/.test(ch))) {
          text += "[" + this.buf + ch; // 不是标签，是普通方括号
          this.buf = null;
        } else this.buf += ch;
      } else if (ch === "[") this.buf = "";
      else text += ch;
    }
    flushText();
    return out;
  }

  /** 输出结束时调用：没闭合的方括号按普通文字处理。 */
  end() {
    if (this.buf === null) return [];
    const text = "[" + this.buf;
    this.buf = null;
    return [{ type: "text", text }];
  }
}

/** 检查一段完整回答是否符合协议，返回问题列表（给测试用）。 */
export function checkProtocol(raw) {
  const problems = [];
  const tags = [...raw.matchAll(/\[([^\]\n]{1,160})\]/g)].map((m) => m[1]);
  const unknown = tags.filter((t) => !KNOWN.has(t) && !isForm(t) && !isDo(t));
  if (unknown.length) problems.push(`用了不认识的标签：${[...new Set(unknown)].join("、")}`);
  if (!EMOTIONS.some((e) => raw.trimStart().startsWith("[" + e + "]"))) problems.push("开头没有情绪标签");
  const spoken = stripTags(raw);
  if (/[*#`_~]|^\s*[-•]\s/m.test(spoken)) problems.push("出现了会被读出来的标记符号");
  if (/\p{Extended_Pictographic}/u.test(spoken)) problems.push("出现了表情符号");
  return problems;
}
