// 角色包的单文件格式（.holochar）：就是一个普通的 zip，任何解压软件都能打开。
//   manifest.json  persona.md  voice.json  expressions.json  model.vrm
// 不包含记忆：记忆是用户和角色之间的私事，不随角色包分享。
// 这里自己读写 zip（只用 Node 自带的 zlib），不引入额外依赖。
import { deflateRawSync, inflateRawSync, crc32 } from "node:zlib";

export const PACK_EXT = ".holochar";
export const PACK_FORMAT = "holochar";
export const PACK_VERSION = 1;
const MAX_ENTRIES = 32;
const MAX_TOTAL = 300 * 1024 * 1024; // 解压后总大小上限，防止压缩炸弹

/** files: [{ name, data: Buffer }] → zip Buffer。模型文件本身已压缩过，直接存储不再压。 */
export function zipFiles(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const store = /\.vrm$/i.test(f.name);
    const body = store ? f.data : deflateRawSync(f.data);
    const crc = crc32(f.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);            // 解压需要的版本
    head.writeUInt16LE(0x0800, 6);        // 文件名是 UTF-8
    head.writeUInt16LE(store ? 0 : 8, 8); // 0 存储，8 deflate
    head.writeUInt16LE(0, 10);            // 时间
    head.writeUInt16LE(0x21, 12);         // 日期 1980-01-01
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(f.data.length, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(0, 28);
    parts.push(head, name, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    head.copy(cd, 6, 4, 30); // 版本、标志、方法、时间、日期、校验、大小、名字长度、附加长度
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

/** zip Buffer → Map(name → Buffer)。只接受顶层文件；格式不对就抛错。 */
export function unzipFiles(buf) {
  const bad = (why) => new Error(`角色包文件损坏或不是角色包（${why}）`);
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw bad("不是 zip");
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  }
  if (e < 0) throw bad("找不到目录");
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  if (count > MAX_ENTRIES) throw bad("文件数太多");
  const out = new Map();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw bad("目录不完整");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/")) continue; // 文件夹条目
    if (flags & 1) throw bad("带密码");
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw bad("文件太大");
    total += usize;
    if (total > MAX_TOTAL) throw bad("解压后太大");
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw bad("条目位置不对");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + csize > buf.length) throw bad("条目不完整");
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) {
      try { data = inflateRawSync(raw, { maxOutputLength: usize + 1 }); } catch { throw bad("解压失败"); }
    } else throw bad("不支持的压缩方式");
    if (data.length !== usize || crc32(data) !== crc) throw bad("校验不通过");
    out.set(name, data);
  }
  return out;
}
