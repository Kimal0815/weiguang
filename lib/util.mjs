// 各模块共用的小工具。
import path from "node:path";
import { appendFile, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";

export const ROOT = path.join(import.meta.dirname, "..");
export const now = () => performance.now();

export const CJK = /[㐀-鿿]/;
/** 比较两段识别文字是否相同时忽略标点和空格。 */
export const norm = (t) => t.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
/** 合成服务的时间戳按非空白字符逐个给出，所以字数也这样数。 */
export const countChars = (t) => t.replace(/\s/g, "").length;
/** 一句话的长度：汉字按字数，其他语言按词数。 */
export const unitCount = (t) =>
  (t.match(/[㐀-鿿]/g)?.length ?? 0) + (t.replace(/[㐀-鿿]/g, " ").match(/[\p{L}\p{N}]+/gu)?.length ?? 0);

/** 拼接识别片段：英文之间补空格，中文不补。 */
export function joinText(a, b) {
  if (!a) return b;
  const needSpace = /[A-Za-z0-9,.!?]$/.test(a) && /^[A-Za-z0-9]/.test(b);
  return a + (needSpace ? " " : "") + b;
}

await mkdir(path.join(ROOT, "logs"), { recursive: true });
const LOG_FILE = process.env.LOG_FILE || path.join(ROOT, "logs", "latency.jsonl");
export const logLine = (obj) =>
  appendFile(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), ...obj }) + "\n").catch(() => {});

// 本机时间：Node 自带的时区数据可能跟不上系统（例如新设立的 "British Columbia Standard Time"，会慢一小时），
// 所以在 Windows 上直接问系统要时差。
function osUtcOffsetMinutes() {
  if (process.env.UTC_OFFSET_MINUTES) return Number(process.env.UTC_OFFSET_MINUTES);
  if (process.platform === "win32") {
    try {
      const out = execFileSync("powershell", ["-NoProfile", "-Command", "[DateTimeOffset]::Now.Offset.TotalMinutes"], { encoding: "utf8", timeout: 8000 });
      const n = Number(out.trim());
      if (Number.isFinite(n)) return n;
    } catch {}
  }
  return -new Date().getTimezoneOffset();
}
let utcOffsetMin = osUtcOffsetMinutes();
setInterval(() => { utcOffsetMin = osUtcOffsetMinutes(); }, 3600_000).unref(); // 每小时重查一次，应对夏令时切换
export const localNow = () =>
  new Date(Date.now() + utcOffsetMin * 60000).toLocaleString("zh-CN", { dateStyle: "full", timeStyle: "short", timeZone: "UTC" });
