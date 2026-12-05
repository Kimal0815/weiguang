# 把录好的画面帧（scripts/record-demo.cjs 的输出）合成演示视频：
# 背景是一张干净的"桌面"（渐变 + 一个示意窗口），粒子按发光叠加上去，再加中英文字幕。
# 用法：python scripts/compose-demo.py <帧文件夹> <输出文件夹>
# 输出：frames/ 合成后的每一帧、demo.webp 完整动图、demo-short.webp README 用的短版
import sys, os, math
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import numpy as np

SRC, OUT = sys.argv[1], sys.argv[2]
FPS = 25
_first = sorted(f for f in os.listdir(SRC) if f.endswith(".png"))[0]
W, H = Image.open(os.path.join(SRC, _first)).size
S = W / 960  # 版面按 960 宽设计，按比例放大
os.makedirs(os.path.join(OUT, "frames"), exist_ok=True)
FONTS = "C:/Windows/Fonts/"
zh_big = ImageFont.truetype(FONTS + "msyhbd.ttc", round(30 * S))
zh_small = ImageFont.truetype(FONTS + "msyh.ttc", round(15 * S))
en = ImageFont.truetype(FONTS + "segoeui.ttf", round(17 * S))
en_label = ImageFont.truetype(FONTS + "msyhbd.ttc", round(12 * S))  # 标签里有中文，用雅黑
title_zh = ImageFont.truetype(FONTS + "msyhbd.ttc", round(46 * S))
title_en = ImageFont.truetype(FONTS + "msyh.ttc", round(22 * S))  # 这一行中英混排

# ---------- 背景：深色渐变 + 两团很淡的颜色 + 一个示意窗口 ----------
def background():
    y = np.linspace(0, 1, H)[:, None]
    top, bot = np.array([13, 18, 34]), np.array([24, 20, 44])
    grad = np.zeros((H, W, 3))
    for c in range(3): grad[:, :, c] = top[c] * (1 - y) + bot[c] * y
    img = Image.fromarray(grad.astype(np.uint8))
    glow = Image.new("RGB", (W, H))
    d = ImageDraw.Draw(glow)
    d.ellipse(tuple(v * S for v in (-120, -160, 420, 300)), fill=(16, 52, 70))
    d.ellipse(tuple(v * S for v in (560, 300, 1120, 760)), fill=(46, 26, 72))
    glow = glow.filter(ImageFilter.GaussianBlur(110 * S))
    img = Image.fromarray(np.clip(np.asarray(img, float) + np.asarray(glow, float) * 0.9, 0, 255).astype(np.uint8))
    # 示意窗口：说明他浮在别的窗口上面
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    x0, y0, x1, y1 = [round(v * S) for v in (46, 64, 400, 318)]
    u = lambda v: round(v * S)
    d.rounded_rectangle((x0, y0, x1, y1), u(12), fill=(26, 30, 44, 235), outline=(255, 255, 255, 28))
    d.rounded_rectangle((x0, y0, x1, y0 + u(30)), u(12), fill=(34, 39, 56, 255))
    d.rectangle((x0, y0 + u(18), x1, y0 + u(30)), fill=(34, 39, 56, 255))
    for i, c in enumerate([(236, 95, 90), (240, 190, 70), (98, 200, 110)]):
        d.ellipse((x0 + u(14 + i * 18), y0 + u(10), x0 + u(24 + i * 18), y0 + u(20)), fill=c + (200,))
    for i, w in enumerate([250, 300, 210, 280, 160, 240]):
        yy = y0 + u(52 + i * 34)
        d.rounded_rectangle((x0 + u(22), yy, x0 + u(22 + w), yy + u(9)), u(4), fill=(255, 255, 255, 30 if i else 55))
    img = Image.alpha_composite(img.convert("RGBA"), layer)
    return np.asarray(img.convert("RGB"), dtype=np.float32)

BG = background()

# ---------- 字幕 ----------
# (开始秒, 结束秒, 小标签, 中文, 英文)
CAPS = [
    (0.3, 2.9, None, "微光 Mote", "a calm cloud of light that lives on your desktop"),
    (3.0, 7.4, "你说 · YOU SAY", "“变成火箭”", "“Turn into a rocket.”"),
    (9.4, 13.8, "你说 · YOU SAY", "“变成一只蝴蝶”", "“A butterfly.”"),
    (15.6, 20.0, "你说 · YOU SAY", "“变成土星”", "“Saturn.”"),
    (22.0, 26.6, "你说 · YOU SAY", "“变成鲲”", "“Become the Kun.”"),
    (28.0, 34.5, None, "它会游过你的整个桌面", "It swims across your whole desktop."),
]
END_CARD = (39.8, 43.0)
FADE = 0.35

def alpha_for(t, a, b):
    if t < a or t > b: return 0.0
    return min(1.0, (t - a) / FADE, (b - t) / FADE)

def caption_layer(t):
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for a, b, label, zh, en_text in CAPS:
        k = alpha_for(t, a, b)
        if k <= 0: continue
        zw = d.textlength(zh, font=zh_big); ew = d.textlength(en_text, font=en)
        lw = d.textlength(label, font=en_label) if label else 0
        bw = int(max(zw, ew, lw) + 44 * S)
        bh = round((98 if label else 84) * S)
        x, y = round(36 * S), H - bh - round(34 * S)
        d.rounded_rectangle((x, y, x + bw, y + bh), round(16 * S), fill=(8, 10, 20, int(170 * k)), outline=(140, 200, 255, int(60 * k)))
        ty = y + round(12 * S)
        if label:
            d.text((x + round(22 * S), ty), label, font=en_label, fill=(120, 200, 255, int(255 * k))); ty += round(18 * S)
        d.text((x + round(22 * S), ty), zh, font=zh_big, fill=(240, 246, 255, int(255 * k))); ty += round(40 * S)
        d.text((x + round(22 * S), ty), en_text, font=en, fill=(170, 184, 205, int(255 * k)))
    k = alpha_for(t, *END_CARD) if t < END_CARD[1] - 0.01 else 1.0 if t >= END_CARD[0] else 0
    if k > 0:
        d.rectangle((0, 0, W, H), fill=(6, 8, 16, int(150 * k)))
        for text, font, col, yy in [("微光 Mote", title_zh, (240, 246, 255), 190 * S), ("用说话控制电脑 · Talk to your computer", title_en, (160, 210, 255), 262 * S), ("github.com/Kimal0815/weiguang", en, (170, 184, 205), 310 * S)]:
            tw = d.textlength(text, font=font)
            d.text(((W - tw) / 2, yy), text, font=font, fill=col + (int(255 * k),))
    return layer

files = sorted(f for f in os.listdir(SRC) if f.endswith(".png"))
out_frames = []
for i, f in enumerate(files):
    t = i / FPS
    light = np.asarray(Image.open(os.path.join(SRC, f)).convert("RGB"), dtype=np.float32)
    # 发光叠加：亮的地方在背景上加光；再轻轻提一点，让细小的光点在缩小后也看得见
    comp = np.clip(BG + light * 1.25, 0, 255).astype(np.uint8)
    img = Image.alpha_composite(Image.fromarray(comp).convert("RGBA"), caption_layer(t)).convert("RGB")
    p = os.path.join(OUT, "frames", f"c{i:04d}.png")
    img.save(p)
    out_frames.append(p)
    if i % 200 == 0: print("合成", i, "/", len(files))

def webp(paths, name, size=None, step=1, quality=75):
    ims = [Image.open(p) for p in paths[::step]]
    if size: ims = [im.resize(size, Image.LANCZOS) for im in ims]
    out = os.path.join(OUT, name)
    ims[0].save(out, save_all=True, append_images=ims[1:], duration=int(1000 / FPS * step), loop=0, quality=quality, method=4)
    print(name, round(os.path.getsize(out) / 1048576, 1), "MB")

webp(out_frames, "demo.webp", size=(960, 540), quality=72)
# README 用的短版：火箭 → 鲲游过桌面，720 宽、每秒 12.5 帧
short = out_frames[int(3.0 * FPS):int(9.0 * FPS)] + out_frames[int(22.0 * FPS):int(35.0 * FPS)]
webp(short, "demo-short.webp", size=(720, 405), step=2, quality=70)
