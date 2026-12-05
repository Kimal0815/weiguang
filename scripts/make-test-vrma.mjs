// 生成一个最小的 .vrma 动作文件，只用来测试"角色包带动作文件"这条链路（不是给用户用的动作）。
// 运行：node scripts/make-test-vrma.mjs <输出文件>
// 内容：2 秒，右臂抬起摆两下，头向一侧歪。
import { writeFile } from "node:fs/promises";

const out = process.argv[2];
if (!out) { console.error("用法：node scripts/make-test-vrma.mjs <输出文件>"); process.exit(1); }

// 骨架（T 字站姿，只放用得到的骨骼）
const nodes = [
  { name: "hips", translation: [0, 1, 0], children: [1] },
  { name: "spine", translation: [0, 0.1, 0], children: [2] },
  { name: "chest", translation: [0, 0.15, 0], children: [3, 5, 6] },
  { name: "neck", translation: [0, 0.2, 0], children: [4] },
  { name: "head", translation: [0, 0.08, 0] },
  { name: "leftUpperArm", translation: [0.15, 0.15, 0] },
  { name: "rightUpperArm", translation: [-0.15, 0.15, 0] },
];
const humanBones = Object.fromEntries(nodes.map((n, i) => [n.name, { node: i }]));

const quatZ = (a) => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
const times = [], rightArm = [], leftArm = [], head = [];
for (let i = 0; i <= 40; i++) {
  const t = i / 20, p = t / 2;
  const e = Math.sin(Math.min(1, p / 0.2) * Math.PI / 2) * Math.sin(Math.min(1, (1 - p) / 0.2) * Math.PI / 2);
  times.push(t);
  rightArm.push(...quatZ(1.25 + (-1.9 + Math.sin(t * 9) * 0.25) * e)); // 垂下是 +1.25，抬到斜上方
  leftArm.push(...quatZ(-1.25));
  head.push(...quatZ(0.25 * e));
}

const f32 = (arr) => Buffer.from(new Float32Array(arr).buffer);
const chunks = [f32(times), f32(rightArm), f32(leftArm), f32(head)];
const bufferViews = [], accessors = [];
let offset = 0;
chunks.forEach((c, i) => {
  bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: c.length });
  accessors.push(i === 0
    ? { bufferView: i, componentType: 5126, count: times.length, type: "SCALAR", min: [0], max: [times.at(-1)] }
    : { bufferView: i, componentType: 5126, count: times.length, type: "VEC4" });
  offset += c.length;
});
const targets = [6, 5, 4]; // rightUpperArm, leftUpperArm, head
const json = {
  asset: { version: "2.0", generator: "holo-companion test" },
  extensionsUsed: ["VRMC_vrm_animation"],
  extensions: { VRMC_vrm_animation: { specVersion: "1.0", humanoid: { humanBones } } },
  scene: 0, scenes: [{ nodes: [0] }], nodes,
  buffers: [{ byteLength: offset }], bufferViews, accessors,
  animations: [{
    name: "test",
    samplers: targets.map((_, i) => ({ input: 0, output: i + 1, interpolation: "LINEAR" })),
    channels: targets.map((node, i) => ({ sampler: i, target: { node, path: "rotation" } })),
  }],
};

const pad = (buf, fill) => (buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4), fill)]) : buf);
const jsonBuf = pad(Buffer.from(JSON.stringify(json), "utf8"), 0x20);
const binBuf = pad(Buffer.concat(chunks), 0);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);
const chunkHead = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
await writeFile(out, Buffer.concat([header, chunkHead(jsonBuf.length, 0x4e4f534a), jsonBuf, chunkHead(binBuf.length, 0x004e4942), binBuf]));
console.log("已生成 " + out);
