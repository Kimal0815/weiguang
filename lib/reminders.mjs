// 提醒：存在本机 data/reminders.json，重启程序也不会丢。到点由服务让角色开口说出来；
// 到点时页面没开着，就等页面下次打开时补上，并说明原定是几点。
import path from "node:path";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { ROOT } from "./util.mjs";

const FILE = path.join(process.env.KEYS_DIR || path.join(ROOT, "data"), "reminders.json");
let list = null; // [{ id, at 毫秒时间戳, text }]

async function load() {
  if (list) return list;
  try { list = JSON.parse(await readFile(FILE, "utf8")); } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  return list;
}
async function save() {
  await mkdir(path.dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify(list, null, 2), "utf8");
}

/**
 * 把模型写的时间解析成时间戳。支持："15:30 内容"（今天，过了就是明天）、"明天 9:00 内容"、"12-25 9:00 内容"。
 * @returns {{at:number, text:string}|null}
 */
export function parseReminder(arg, now = new Date()) {
  const m = String(arg).trim().match(/^(?:(明天|后天|tomorrow)\s*|(\d{1,2})[-\/月](\d{1,2})日?\s*)?(\d{1,2})[:：点](\d{2})?分?\s+(.+)$/is);
  if (!m) return null;
  const h = Number(m[4]), min = Number(m[5] ?? 0);
  if (h > 23 || min > 59) return null;
  const d = new Date(now);
  d.setSeconds(0, 0); d.setHours(h, min);
  if (m[1]) d.setDate(d.getDate() + (m[1] === "后天" ? 2 : 1));
  else if (m[2]) { d.setMonth(Number(m[2]) - 1, Number(m[3])); if (d < now) d.setFullYear(d.getFullYear() + 1); }
  else if (d <= now) d.setDate(d.getDate() + 1); // 今天这个点已经过了：算明天
  if (d - now > 366 * 86400000) return null;
  return { at: d.getTime(), text: m[6].trim().slice(0, 100) };
}

export async function addReminder(at, text) {
  await load();
  if (list.length >= 50) throw new Error("提醒太多了，先清掉一些");
  const r = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at, text };
  list.push(r);
  list.sort((a, b) => a.at - b.at);
  await save();
  return r;
}
export async function listReminders() { return [...(await load())]; }
export async function removeReminder(id) {
  await load();
  list = list.filter((r) => r.id !== id);
  await save();
}
/** 取出已经到点的提醒（并从清单里删掉）。 */
export async function takeDue(now = Date.now()) {
  await load();
  const due = list.filter((r) => r.at <= now);
  if (due.length) { list = list.filter((r) => r.at > now); await save(); }
  return due;
}
