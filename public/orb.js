// 粒子角色：一团光点，用聚散、形状、颜色表达状态。和人形角色用同一套输入：
//   状态（待机 / 聆听 / 思考 / 说话）、情绪标签、动作标签、说话音量、麦克风音量、摄像头里人的位置、风。
// 还能变形：动作标签 form:XXX 让粒子聚成别的形状——
//   form:鲲 / form:鹏 / form:鲲鹏   手工做的立体形状（大鱼会游，大鸟会扇翅膀；鲲鹏是先鱼后鸟）
//   form:任意表情符号或一两个字       把它画到一张看不见的画布上，粒子去填它的轮廓和颜色
// 所有粒子的位置都在显卡里按公式算（顶点着色器），这里的 JS 只负责把"现在是什么状态"变成几个平滑变化的数字。
//
// 用法：const orb = createOrb(THREE); scene.add(orb.points); 每帧 orb.update(dt, voice, level)

let COUNT = 26000; // 粒子数，createOrb 时按画质档位定
const RADIUS = 0.42;
export const ORB_CENTER_Y = 1.2;

// 每种情绪：两种颜色（粒子在两者之间随机取）、亮度、流动快慢、下坠、抖动
const MOODS = {
  neutral: { a: "#5ec2ff", b: "#e8f6ff", dim: 1, speed: 1, droop: 0, jitter: 0 },
  happy: { a: "#ffc94d", b: "#fff4cf", dim: 1.1, speed: 1.25, droop: 0, jitter: 0 },
  excited: { a: "#ff9f3d", b: "#fff1d0", dim: 1.2, speed: 1.7, droop: 0, jitter: 0.15 },
  sad: { a: "#3f6dff", b: "#9db7ff", dim: 0.8, speed: 0.6, droop: 1, jitter: 0 },
  angry: { a: "#ff3d3d", b: "#ffa987", dim: 1.1, speed: 1.5, droop: 0, jitter: 1 },
  surprised: { a: "#ffffff", b: "#9be7ff", dim: 1.25, speed: 1.4, droop: 0, jitter: 0.1 },
  relaxed: { a: "#5fe3b0", b: "#d6fbec", dim: 0.95, speed: 0.75, droop: 0, jitter: 0 },
  shy: { a: "#ff8fc4", b: "#ffe3f0", dim: 0.9, speed: 0.85, droop: 0.25, jitter: 0 },
  worried: { a: "#9f84f7", b: "#dcd4ff", dim: 0.9, speed: 1.1, droop: 0.3, jitter: 0.3 },
  smug: { a: "#ffc22e", b: "#ff8fb1", dim: 1.05, speed: 0.9, droop: 0, jitter: 0 },
  sleepy: { a: "#5567d8", b: "#a9b5fb", dim: 0.55, speed: 0.4, droop: 0.5, jitter: 0 },
  pout: { a: "#ff5fa5", b: "#ffd2e3", dim: 1, speed: 1.1, droop: 0.15, jitter: 0.35 },
};
const ACTION_LEN = { nod: 0.9, shake: 1.0, wave: 1.6, tilt: 1.3, bow: 1.6, shrug: 1.2, think: 1.9, cheer: 1.5, wink: 0.6, laugh: 0.8 };

const VERT = /* glsl */ `
  attribute vec3 aDir;     // 单位球面上的方向：每个粒子在球形态时的"家"
  attribute vec4 aRand;    // 四个 0..1 的随机数
  attribute vec4 aShapeA;  // 变形：上一个形状里这个粒子的位置（xyz）和动画参数（w）
  attribute vec4 aShapeB;  // 变形：当前形状
  attribute vec3 aColB;    // 当前形状自带的颜色（表情符号的像素颜色）
  uniform float uTime, uPixelRatio, uSize, uRadius;
  uniform float uListen, uThink, uSpeak;   // 三种状态各占多少（待机是剩下的）
  uniform float uLevel, uMic;              // 说话音量、麦克风音量 0..1
  uniform float uBurst, uDroop, uJitter, uRipple, uTilt, uWind, uFocus;
  uniform float uMorph, uShapeMix, uAnimA, uAnimB, uOwnColor;
  uniform float uFormT;                    // 当前形状出现了多少秒（鲲的轨迹用）
  uniform float uSpin;                     // 粒子团绕竖轴慢慢自转的角度
  uniform float uShapeSpin;                // 立体形状自转的角度
  varying float vDepth;
  uniform vec3 uScale, uOffset;
  uniform vec2 uAtt;                       // 对方在哪（-1..1）
  varying float vBright, vMix, vOwn;
  varying vec3 vCol;

  // 鲲的轨迹：KUN_T 秒里，从左后方很深的远处游来，在面前从左向右掠过，再向右上方远去。
  // 写成时间的函数，这样每个粒子都可以问"几秒之前头在哪"——身体的每一节走的都是头走过的路。
  const float KUN_T = 16.0;
  const float KUN_BASE = 2.4;   // 放大倍数：身长约 3 米，而面前的画面只有不到 2 米宽
  uniform float uKunScale;      // 再乘一个倍数：在整个桌面上游的时候，轨迹和身体一起放大
  #define KUN_S (KUN_BASE * uKunScale)
  uniform vec3 uPath[64];    // 轨迹上等距的 64 个点（JS 里算好的），等距所以匀速
  uniform float uKunSpeed;   // 沿轨迹的速度（米每秒）
  vec3 pathPoint(int i) { return uPath[i < 0 ? 0 : (i > 63 ? 63 : i)]; }
  vec3 kunPath(float t) {
    float f = clamp(t / KUN_T, 0.0, 1.0) * 63.0;
    int i = int(floor(f));
    float x = f - float(i);
    // 用前后四个点做平滑曲线（Catmull-Rom），转弯处不会有折角
    vec3 p0 = pathPoint(i - 1), p1 = pathPoint(i), p2 = pathPoint(i + 1), p3 = pathPoint(i + 2);
    return 0.5 * ((2.0 * p1) + (-p0 + p2) * x + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * x * x + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * x * x * x);
  }
  vec3 kun(vec4 q, vec4 rnd, out float trail) {
    // 少数粒子是它身后拖着的"尾迹"：落后得更多、散得更开
    trail = step(rnd.w, 0.09);
    float head = uFormT;
    float v = uKunSpeed;
    float back = (0.58 - q.x) * KUN_S;                 // 这个粒子在头后面多少米
    float seg = head - back / v - trail * (0.5 + rnd.x * 3.5);
    vec3 c = kunPath(seg);
    // 方向在路线两端各让开一点再取：到了尽头（或还没出发）时前后两个取样点会重合，直接求方向会除以零，
    // 粒子的位置就成了无效值，变回球形时一批一批地消失
    float sg = clamp(seg, 0.07, KUN_T - 0.07);
    vec3 tan_ = normalize(kunPath(sg + 0.06) - kunPath(sg - 0.06));
    vec3 side = normalize(cross(tan_, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(side, tan_);
    float tb = clamp(back / (1.3 * KUN_S), 0.0, 1.0);  // 0 头 … 1 尾
    // 身体的起伏：一道从头传向尾的波，越往后摆得越大；大东西摆得慢
    float wave = sin(tb * 4.2 - head * 1.5) * 0.11 * KUN_S * tb * tb;
    float y = q.y, z = q.z;
    // 胸鳍像翅膀一样缓缓扇动（q.w 在 1..2 之间表示这是胸鳍，小数部分是离身体多远）
    float fin = step(0.999, q.w) * (q.w - 1.0);
    y += fin * fin * sin(head * 1.5 - fin * 1.2 + 1.0) * 0.16;
    float spread = 1.0 + trail * (1.5 + 2.5 * rnd.y);
    return c + up * (y * KUN_S * spread + wave) + side * (z * KUN_S * spread) - vec3(0.0, trail * rnd.z * 0.5, 0.0);
  }

  // 形状自己的动作。kind 1：游动（w 是从头到尾 0..1，尾巴摆得更大）；kind 2：扇翅膀（w 是翅膀上离身体多远，带左右正负）
  vec3 animate(vec3 q, float w, float kind) {
    if (kind > 4.5) {
      // 蝴蝶：两边翅膀绕身体往后合拢再张开（w 带正负，是离身体多远）；整只慢慢左右转，看得出立体
      float flap = 0.5 + 0.5 * sin(uFormT * 5.2);
      float ang = (0.12 + 0.8 * flap * flap) * sign(w + 1e-4) * step(0.001, abs(w));
      float r = q.x;
      q.x = r * cos(ang);
      q.z += -abs(r) * sin(abs(ang));
      q.y += sin(uFormT * 5.2 + 1.2) * 0.018 + sin(uFormT * 0.9) * 0.03;  // 扇一下身子起伏一下
      float c = cos(uShapeSpin * 0.25), sn = sin(uShapeSpin * 0.25);
      q = vec3(q.x * c + q.z * sn, q.y, -q.x * sn + q.z * c);
    } else if (kind > 0.5 && kind < 1.5) {
      q.y += sin(w * 5.0 - uTime * 3.2) * 0.07 * w;
      q.x += sin(uTime * 0.7) * 0.04;
      q.y += sin(uTime * 0.9) * 0.03;
    } else if (kind > 3.5) {
      // 立体形状：绕竖轴慢慢转，让人看出它是立体的
      float c = cos(uShapeSpin), sn = sin(uShapeSpin);
      q = vec3(q.x * c + q.z * sn, q.y + sin(uTime * 0.9) * 0.015, -q.x * sn + q.z * c);
    } else if (kind > 1.5 && kind < 2.5) {
      float a = abs(w);
      q.y += pow(a, 1.3) * sin(uTime * 4.6 - a * 1.6) * 0.24;   // 翅尖比翅根慢半拍
      q.x *= 1.0 - pow(a, 2.0) * 0.12 * (0.5 + 0.5 * sin(uTime * 4.6));
      q.y += sin(uTime * 4.6 + 1.6) * 0.03 * (1.0 - a);          // 身体随扇动上下起伏
    }
    return q;
  }

  void main() {
    float cs = cos(uSpin), sn = sin(uSpin);
    vec3 dir = vec3(aDir.x * cs + aDir.z * sn, aDir.y, -aDir.x * sn + aDir.z * cs);
    // 缓慢流动的起伏，让球面像在呼吸、在流
    float n = sin(dot(dir, vec3(3.1, 2.7, 4.3)) + uTime * 0.6 + aRand.x * 6.2832) * 0.5
            + sin(dot(dir.zxy, vec3(5.3, 4.1, 3.7)) - uTime * 0.9) * 0.5;
    // 大多数粒子在球壳上，少数在里面
    float shell = mix(0.5, 1.0, pow(aRand.y, 0.35));
    vec3 p = dir * uRadius * shell * (1.0 + 0.07 * n + 0.03 * sin(uTime * 1.3));

    // 说话：随音量向外散开再聚回。每个粒子散开的程度不同
    float sp = uLevel * (0.12 + 0.75 * aRand.z * aRand.z) * (0.7 + 0.3 * sin(dir.y * 5.0 - uTime * 6.0 + aRand.x * 2.0));
    p += dir * uRadius * sp * uSpeak;

    // 聆听：向内收拢，表面随对方的音量细细地颤
    p *= 1.0 - 0.16 * uListen + uMic * 0.12 * uListen * sin(aRand.x * 40.0 + uTime * 14.0);

    // 思考：拉成一个倾斜的、旋转的环
    float ang = aRand.x * 6.2832 + uTime * (1.3 + aRand.z * 1.6);
    float rr = uRadius * (0.8 + 0.4 * aRand.y);
    vec3 ring = vec3(cos(ang) * rr, (aRand.w - 0.5) * uRadius * 0.22 + sin(ang * 2.0 + uTime) * 0.03, sin(ang) * rr);
    float ct = cos(0.5), st = sin(0.5);
    ring = vec3(ring.x, ring.y * ct - ring.z * st, ring.y * st + ring.z * ct);
    p = mix(p, ring, uThink);

    // 变形：从上一个形状过渡到当前形状，再从球过渡到形状。每个粒子出发的时刻略有先后，像一群东西陆续飞过去
    vec3 sa = animate(aShapeA.xyz, aShapeA.w, uAnimA);
    vec3 sb;
    float trail = 0.0;
    float isKun = step(2.5, uAnimB) * step(uAnimB, 3.5);   // 种类 3：沿轨迹游动的鲲（位置已经是世界坐标，不再加中心偏移）
    if (isKun > 0.5) sb = kun(aShapeB, aRand, trail) - uOffset;
    else sb = animate(aShapeB.xyz, aShapeB.w, uAnimB);
    float km = smoothstep(0.0, 1.0, clamp(uShapeMix * 1.35 - aRand.x * 0.35, 0.0, 1.0));
    vec3 sh = mix(sa, sb, km);
    sh += dir * (0.012 * n + uRadius * sp * uSpeak * 0.22) * (1.0 + isKun * 2.0);   // 形状也会微微流动，说话时轻轻鼓动
    float mo = smoothstep(0.0, 1.0, clamp(uMorph * 1.35 - aRand.w * 0.35, 0.0, 1.0));
    if (mo > 0.0) p = mix(p, sh, mo);   // 完全是球的时候不碰形状的位置：即使形状算出了无效值也不会带坏球
    vOwn = uOwnColor * mo * km;
    vCol = aColB;

    // 炸开（惊讶、欢呼、耸肩，以及变形途中）
    p += dir * uRadius * uBurst * (0.3 + 1.7 * aRand.z);
    // 下坠（难过、困）：下半部分的粒子往下淌
    p.y -= uDroop * uRadius * (0.2 + 0.7 * aRand.w) * smoothstep(0.4, -1.0, dir.y) * (1.0 - mo);
    // 抖动（生气、焦虑）
    p += vec3(sin(uTime * 41.0 + aRand.x * 90.0), sin(uTime * 37.0 + aRand.y * 90.0), sin(uTime * 43.0 + aRand.z * 90.0)) * uJitter * uRadius * 0.045;
    // 波纹（挥手）：一道横着传过去的起伏
    p.y += uRipple * uRadius * 0.28 * sin(p.x / uRadius * 3.2 - uTime * 9.0);
    // 风：一部分粒子被吹出去拖成尾巴，阵风过去再回来
    float gust = 0.6 + 0.4 * sin(uTime * 1.7 + aRand.x * 6.2832);
    p.x += uWind * uRadius * (0.15 + 2.2 * aRand.z * aRand.z * aRand.w) * gust;
    p.y += abs(uWind) * uRadius * 0.25 * (aRand.w - 0.5) * gust;

    // 整体的挤压、倾斜、位移（点头、摇头、鞠躬、歪头）
    p *= uScale;
    float cz = cos(uTilt), sz = sin(uTilt);
    p = vec3(p.x * cz - p.y * sz, p.x * sz + p.y * cz, p.z);
    p += uOffset;

    // 亮度：说话时整体更亮；朝向对方的一面更亮，像是在看着对方
    vec3 toUser = normalize(vec3(uAtt * 0.9, 1.0));
    vBright = 0.5 + 0.5 * aRand.y + uLevel * uSpeak * 0.4 + max(0.0, dot(dir, toUser)) * 0.45 * uFocus * (1.0 - mo);
    vBright *= 1.0 - 0.55 * trail * mo;
    vMix = aRand.z;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    // 远近层次：远处暗，近处亮（只在鲲的时候明显）。点的大小本来就随距离变化
    vDepth = mix(1.0, mix(0.3, 1.5, smoothstep(-13.0 * uKunScale, -2.6, mv.z)), isKun * mo);
    // 在整个桌面上游时鲲被放大了：同样多的粒子铺在更大的面积上会变暗变稀，按放大倍数补回亮度
    vDepth *= mix(1.0, 1.8 * uKunScale, isKun * mo); // 1.8：鲲本身也比原形暗一截，一起补
    // 鲲在近处时点不能跟着无限变大，否则变成一个个大光斑：给点的大小封顶
    float size = uSize * (0.55 + 0.9 * aRand.x) * (1.0 - 0.25 * mo) * uPixelRatio / -mv.z;
    // 前后层次：离观众近的粒子更亮、更大，远的更暗、更小（鲲有自己的远近处理，不叠加）
    float centerZ = (modelViewMatrix * vec4(uOffset, 1.0)).z;
    float rel = clamp((mv.z - centerZ) / (uRadius * 1.2), -1.0, 1.0);
    float layered = 1.0 - isKun * mo;
    vBright *= 1.0 + 0.55 * rel * layered;
    size *= 1.0 + 0.35 * rel * layered;
    gl_PointSize = mix(size, min(size, 5.5 * uPixelRatio * uKunScale), isKun * mo);
  }
`;
const FRAG = /* glsl */ `
  uniform vec3 uColorA, uColorB;
  uniform float uDim, uGain;
  varying float vBright, vMix, vOwn, vDepth;
  varying vec3 vCol;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d);
    vec3 col = mix(mix(uColorA, uColorB, vMix), vCol * 1.25, vOwn);
    gl_FragColor = vec4(col * vBright * uDim * vDepth, a * a * uGain);
  }
`;

// ---------- 形状 ----------
// 每个形状给出 COUNT 个点：位置（相对中心，单位米）、动画参数、颜色（可选）、动画种类
const R = Math.random;
const gauss = () => (R() + R() + R() - 1.5) / 1.5; // 近似正态，-1..1

/**
 * 鲲：鲸一样的巨鱼。本地坐标：x 向前（头 +0.58，尾叶末端约 -0.74），y 向上，z 向两侧。
 * 第四个数：0 表示身体；1..2 表示胸鳍（小数部分是离身体多远，用来扇动）。
 * 粒子基本都铺在体表上：叠加发光的画法下，轮廓边缘视线穿过的粒子多，自然更亮，形体就立起来了。
 */
function shapeKun() {
  const pos = new Float32Array(COUNT * 4);
  // 身体半径随位置变化：头圆钝，胸腹最粗，向尾柄收细
  const radius = (tb) => 0.205 * Math.pow(Math.sin(Math.PI * (0.07 + 0.9 * Math.pow(tb, 0.72))), 0.72);
  for (let i = 0; i < COUNT; i++) {
    const k = R();
    let x, y, z, w = 0;
    if (k < 0.72) {
      // 身体表面。一部分粒子排成纵向的条纹（像鲸的喉腹褶），让体表有纹理而不是一团雾
      const tb = Math.pow(R(), 0.9);
      let a = R() * Math.PI * 2;
      if (R() < 0.35) a = Math.round(a / (Math.PI / 14)) * (Math.PI / 14);
      const r = radius(tb) * (0.97 + 0.03 * R());
      x = 0.58 - tb * 1.12;
      y = Math.sin(a) * r * (Math.sin(a) > 0 ? 0.9 : 1.05) - 0.012; // 背略平，腹略鼓
      z = Math.cos(a) * r;
    } else if (k < 0.85) {
      // 胸鳍：一对很长的、向后下方斜出去的鳍，像翅膀。大鱼的气势主要靠它
      const sp = Math.pow(R(), 0.75), side = R() < 0.5 ? 1 : -1;
      const chord = 0.16 * Math.pow(1 - sp, 0.55) + 0.02;
      const cx = R(); // 沿鳍的宽度方向：0 是前缘，1 是后缘
      x = 0.22 - sp * 0.3 - cx * chord * 0.8;
      // 鳍向外下方斜出去，鳍面本身也是斜的（后缘比前缘低），所以无论从侧面还是正面看都是一片而不是一根线
      y = -0.1 - sp * 0.2 - cx * chord * 0.75 + gauss() * 0.018 * (1 - sp * 0.6);
      z = side * (0.14 + sp * 0.26);
      w = 1 + sp;
    } else if (k < 0.94) {
      // 尾叶：横着的月牙，左右两叶
      const sp = Math.pow(R(), 0.8), side = R() < 0.5 ? 1 : -1;
      const chord = 0.11 * (1 - sp) + 0.015;
      x = -0.56 - sp * 0.1 - R() * chord;
      y = gauss() * 0.022 * (1 - sp * 0.6) + sp * 0.05; // 两叶略微上翘成浅 V 形
      z = side * sp * 0.29;
    } else if (k < 0.975) {
      // 背鳍：靠后的一小片
      const sp = R(), h = R();
      x = -0.16 - sp * 0.14; y = radius((0.58 - x) / 1.12) * 0.9 + h * 0.07 * (1 - sp); z = gauss() * 0.006;
    } else {
      // 眼睛：头两侧各一小簇，密所以亮
      const side = R() < 0.5 ? 1 : -1;
      x = 0.4 + gauss() * 0.012; y = 0.02 + gauss() * 0.012; z = side * (radius(0.16) * 0.98);
    }
    pos.set([x, y, z, w], i * 4);
  }
  return { pos, anim: 3 };
}

/**
 * 蝴蝶：正面朝着观众，前翅大、后翅小，翅膀有亮的边、从翅根放射出去的翅脉、前翅尖上一排白点。
 * 颜色是暖橙到金黄（发光显示下暗色等于看不见，所以不用黑边，靠更亮的边线勾出轮廓）。
 * 第四个数是翅膀上离身体多远（带左右正负），着色器用它让翅膀合拢、张开。
 */
function shapeButterfly() {
  const pos = new Float32Array(COUNT * 4), col = new Float32Array(COUNT * 3);
  // 翅膀的轮廓：从翅根出发的极坐标，角度从水平向上量。前翅向上外伸，后翅向下外伸
  const fore = (t) => 0.5 * Math.pow(Math.sin(Math.PI * t), 0.55) * (1 + 0.18 * Math.sin(Math.PI * t * 2.2)); // t 0..1 对应 -5°..80°
  const hind = (t) => 0.34 * Math.pow(Math.sin(Math.PI * t), 0.7) * (1 + 0.12 * Math.cos(Math.PI * t * 3));   // t 0..1 对应 -95°..-12°
  const amber = [1.0, 0.62, 0.16], gold = [1.0, 0.86, 0.38], deep = [0.95, 0.38, 0.1], white = [1, 0.97, 0.9], body = [0.55, 0.42, 0.32];
  const mixc = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
  for (let i = 0; i < COUNT; i++) {
    const k = R(), side = R() < 0.5 ? 1 : -1;
    let x, y, z = gauss() * 0.006, w = 0, c;
    if (k < 0.84) {
      const isFore = R() < 0.62;
      const t = R(), a = isFore ? (-5 + 85 * t) * Math.PI / 180 : (-95 + 83 * t) * Math.PI / 180;
      const R0 = isFore ? fore(t) : hind(t);
      const kind = R();
      let f;
      if (kind < 0.3) f = 0.97 + 0.03 * R();                       // 边线：最亮
      else if (kind < 0.48) f = Math.pow(R(), 0.6) * 0.95;          // 翅脉：沿放射线
      else f = Math.sqrt(R()) * 0.95;                               // 翅面
      let aa = a;
      if (kind >= 0.3 && kind < 0.48) aa = (isFore ? (-5 + 85 * (Math.round(t * 6) / 6)) : (-95 + 83 * (Math.round(t * 4) / 4))) * Math.PI / 180;
      const r = R0 * f;
      x = side * (0.03 + r * Math.cos(aa));
      y = 0.03 + r * Math.sin(aa);
      w = side * Math.min(1, Math.abs(x) / 0.5);
      // 颜色：翅根深橙，往外变金黄；边线偏白；前翅尖附近一排白点
      c = mixc(deep, gold, Math.min(1, f * 1.1));
      if (kind < 0.3) c = mixc(gold, white, 0.55);
      else if (kind < 0.48) c = mixc(amber, white, 0.25);
      if (isFore && f > 0.78 && t > 0.55 && t < 0.95 && kind >= 0.48 && R() < 0.45) {
        // 白点：在边线内侧排成一串
        const spot = Math.round((t - 0.55) / 0.08) * 0.08 + 0.59;
        const sa = (-5 + 85 * spot) * Math.PI / 180, sr = fore(spot) * 0.86;
        x = side * (0.03 + sr * Math.cos(sa)) + gauss() * 0.008; y = 0.03 + sr * Math.sin(sa) + gauss() * 0.008;
        w = side * Math.min(1, Math.abs(x) / 0.5);
        c = white;
      }
      if (!isFore) c = mixc(c, deep, 0.25);
    } else if (k < 0.93) {
      // 身体：细长，竖着
      const a = R() * Math.PI * 2, v = R() * 2 - 1, q = Math.sqrt(1 - v * v);
      x = q * Math.cos(a) * 0.022; y = v * 0.2 - 0.02; z = q * Math.sin(a) * 0.022; c = body;
    } else if (k < 0.96) {
      // 头
      const p = onSphere(0.035); x = p[0]; y = 0.2 + p[1]; z = p[2]; c = body;
    } else {
      // 触角：从头顶弯出去，末端一个小球
      const s = R();
      if (s > 0.85) { const p = onSphere(0.014); x = side * 0.11 + p[0]; y = 0.43 + p[1]; z = p[2]; }
      else { x = side * (0.01 + 0.1 * s * s); y = 0.23 + 0.2 * s; z = 0; }
      c = gold;
    }
    pos.set([x, y, z, w], i * 4);
    col.set(c, i * 3);
  }
  return { pos, col, anim: 5 };
}

/** 鹏：展开双翼的大鸟，正面朝着观众。 */
function shapePeng() {
  const pos = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    const k = R();
    let x, y, z, w = 0;
    if (k < 0.7) {
      // 翅膀：前缘是一道向上拱的弧，羽毛从前缘往下垂，越靠外越短
      const s = Math.pow(R(), 0.8), side = R() < 0.5 ? 1 : -1;
      const chord = 0.34 * (1 - 0.72 * s) + 0.03;
      const feather = Math.pow(R(), 1.6);
      x = side * (0.07 + 0.78 * s); y = 0.1 + 0.13 * Math.sin(s * Math.PI * 0.85) - feather * chord; z = gauss() * 0.03;
      w = side * s;
    } else if (k < 0.84) {
      // 身体
      const a = R() * Math.PI * 2, v = R() * 2 - 1, q = Math.sqrt(1 - v * v);
      x = q * Math.cos(a) * 0.085; y = v * 0.17 - 0.02; z = q * Math.sin(a) * 0.08;
    } else if (k < 0.9) {
      // 头和喙
      const a = R() * Math.PI * 2, v = R() * 2 - 1, q = Math.sqrt(1 - v * v);
      x = q * Math.cos(a) * 0.055; y = 0.2 + v * 0.055; z = q * Math.sin(a) * 0.055 + (R() < 0.2 ? 0.07 : 0);
    } else {
      // 尾羽：向下散开的扇面
      const s = R();
      x = gauss() * 0.16 * (0.25 + s); y = -0.17 - s * 0.3; z = gauss() * 0.02;
    }
    pos.set([x, y, z, w], i * 4);
  }
  return { pos, anim: 2 };
}

/** 任意表情符号或文字：画到画布上，在有颜色的像素里取点。 */
function shapeGlyph(text) {
  const S = 180;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#fff";
  const chars = [...text].slice(0, 5); // 最多五个字符，这样 12:30 这样的时间也画得下
  // 字越多字号越小，保证画得下
  let size = 150;
  ctx.font = `${size}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji","Microsoft YaHei",sans-serif`;
  const wide = ctx.measureText(chars.join("")).width;
  if (wide > S * 0.94) { size = Math.floor(size * (S * 0.94) / wide); ctx.font = ctx.font.replace(/^\d+px/, size + "px"); }
  ctx.fillText(chars.join(""), S / 2, S / 2 + size * 0.04);
  const px = ctx.getImageData(0, 0, S, S).data;
  const pts = [];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const i = (y * S + x) * 4; if (px[i + 3] > 70) pts.push(i); }
  if (pts.length < 40) return null; // 画不出来（比如系统没有这个符号）
  const pos = new Float32Array(COUNT * 4), col = new Float32Array(COUNT * 3);
  const scale = 1.1 / S;
  for (let i = 0; i < COUNT; i++) {
    const idx = pts[Math.floor(R() * pts.length)];
    const x = (idx / 4) % S, y = Math.floor(idx / 4 / S);
    pos.set([(x + R() - S / 2) * scale, -(y + R() - S / 2) * scale, gauss() * 0.035, 0], i * 4);
    col.set([px[idx] / 255, px[idx + 1] / 255, px[idx + 2] / 255], i * 3);
  }
  return { pos, col, anim: 0 };
}

// ---------- 立体形状库 ----------
// 每个都是真正的立体点云（不是平面剪影），显示时会慢慢转动（anim 4）。带颜色的会用自己的颜色。
function build(fn) {
  const pos = new Float32Array(COUNT * 4), col = new Float32Array(COUNT * 3);
  let colored = false;
  for (let i = 0; i < COUNT; i++) {
    const q = fn(i);
    pos.set([q[0], q[1], q[2], 0], i * 4);
    if (q.length > 3) { col.set([q[3], q[4], q[5]], i * 3); colored = true; } else col.set([1, 1, 1], i * 3);
  }
  return colored ? { pos, col, anim: 4 } : { pos, anim: 4 };
}
const onSphere = (r) => { const u = R() * 2 - 1, a = R() * 6.2832, q = Math.sqrt(1 - u * u); return [q * Math.cos(a) * r, u * r, q * Math.sin(a) * r]; };
const SHAPES = {
  // 爱心：心形曲线向里填充，中间厚、边缘薄，像一颗鼓起来的心
  heart: () => build(() => {
    const t = R() * 6.2832, k = Math.pow(R(), 0.45);
    const x = 16 * Math.pow(Math.sin(t), 3) / 34 * k, y = (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 34 * k + 0.04;
    const z = gauss() * 0.2 * Math.sqrt(Math.max(0, 1 - k * k)) + gauss() * 0.01;
    const hot = 0.6 + 0.4 * R();
    return [x, y, z, 1, 0.18 * hot, 0.32 * hot];
  }),
  // DNA：两条互相缠绕的链，中间是一级级的横档
  helix: () => build(() => {
    const t = R() * 2 - 1, a = t * 7.5, r = 0.2;
    if (R() < 0.62) { const b = R() < 0.5 ? 0 : Math.PI; return [Math.cos(a + b) * r + gauss() * 0.012, t * 0.55, Math.sin(a + b) * r + gauss() * 0.012, b ? 1 : 0.2, b ? 0.35 : 0.85, 1]; }
    const tq = Math.round(t * 14) / 14, aq = tq * 7.5, k = R() * 2 - 1;
    return [Math.cos(aq) * r * k, tq * 0.55 + gauss() * 0.004, Math.sin(aq) * r * k, 0.85, 0.9, 1];
  }),
  // 星系：三条旋臂的盘，中心一个亮核，整体倾斜着
  galaxy: () => build(() => {
    let x, y, z, c;
    if (R() < 0.18) { const q = onSphere(0.09 * Math.pow(R(), 0.6)); x = q[0]; y = q[1] * 0.7; z = q[2]; c = [1, 0.93, 0.75]; }
    else {
      const r = 0.08 + 0.52 * Math.pow(R(), 0.8), arm = Math.floor(R() * 3) * 2.0944;
      const a = arm + r * 7.0 + gauss() * (0.2 + 0.25 * r);
      x = Math.cos(a) * r; z = Math.sin(a) * r; y = gauss() * 0.02 * (1 - r);
      c = [0.55 + 0.45 * (1 - r), 0.6 + 0.2 * R(), 1];
    }
    const t = 1.05; // 向观众倾斜
    return [x, y * Math.cos(t) - z * Math.sin(t), y * Math.sin(t) + z * Math.cos(t), c[0], c[1], c[2]];
  }),
  // 带环的行星
  saturn: () => build(() => {
    let x, y, z, c;
    if (R() < 0.5) { [x, y, z] = onSphere(0.24); const band = 0.75 + 0.25 * Math.sin(y * 60); c = [1 * band, 0.8 * band, 0.5 * band]; }
    else { const r = 0.34 + 0.24 * R(), a = R() * 6.2832, gap = Math.abs(r - 0.47) < 0.012 ? 0 : 1; x = Math.cos(a) * r; z = Math.sin(a) * r; y = gauss() * 0.004; c = [0.95 * gap, 0.88 * gap, 0.7 * gap]; }
    const t = 0.42;
    return [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t), z, c[0], c[1], c[2]];
  }),
  // 立方体：大部分粒子在十二条棱上，少数在面上，所以看得出框架
  cube: () => build(() => {
    const h = 0.32, v = () => (R() < 0.5 ? -h : h), f = () => (R() * 2 - 1) * h;
    const axis = Math.floor(R() * 3), q = R() < 0.7 ? [v(), v(), v()] : [f(), f(), f()];
    if (R() < 0.7) q[axis] = f(); else q[axis] = v();
    return q;
  }),
  // 花：一圈向外向上翻开的花瓣，中间是花蕊
  flower: () => build(() => {
    if (R() < 0.12) { const q = onSphere(0.07 * Math.pow(R(), 0.5)); return [q[0], q[1] * 0.6 + 0.02, q[2], 1, 0.85, 0.25]; }
    if (R() < 0.12) { const t = R(); return [gauss() * 0.008, -0.06 - t * 0.5, gauss() * 0.008, 0.35, 0.8, 0.4]; } // 花茎
    // 五片花瓣，微微向上拢；整朵花朝观众倾过来，看到的是花的正面
    const a = R() * 6.2832, petal = Math.pow(Math.abs(Math.cos(a * 2.5)), 0.7), r = (0.08 + 0.42 * petal) * Math.pow(R(), 0.55);
    const lift = r * r * 0.7, x = Math.cos(a) * r, y = lift + gauss() * 0.006, z = Math.sin(a) * r, t = 1.0;
    return [x, y * Math.cos(t) - z * Math.sin(t) + 0.08, y * Math.sin(t) + z * Math.cos(t), 1, 0.45 + 0.35 * (r / 0.5), 0.7 + 0.2 * R()];
  }),
  // 树：树干加三层向上收拢的树冠
  tree: () => build(() => {
    if (R() < 0.12) { const a = R() * 6.2832, r = 0.035 * R(); return [Math.cos(a) * r, -0.55 + R() * 0.25, Math.sin(a) * r, 0.6, 0.42, 0.25]; }
    const layer = Math.floor(R() * 3), base = -0.32 + layer * 0.24, hgt = 0.36, t = R();
    const rad = (0.34 - layer * 0.08) * (1 - t) * (0.75 + 0.25 * R()), a = R() * 6.2832;
    const g = 0.55 + 0.45 * R();
    return [Math.cos(a) * rad, base + t * hgt, Math.sin(a) * rad, 0.25 * g, 0.95 * g, 0.45 * g];
  }),
  // 星星：五角星，中间厚、角尖薄
  star: () => build(() => {
    const a = R() * 6.2832, k = Math.pow(R(), 0.5);
    const seg = ((a / 0.6283) % 2 + 2) % 2, edge = 0.2 + 0.32 * Math.abs(1 - seg); // 在外角和内角之间来回
    const r = edge * k;
    return [Math.sin(a) * r, Math.cos(a) * r, gauss() * 0.1 * (1 - k), 1, 0.88, 0.35];
  }),
  // 月牙：一个圆盘被另一个错开的圆盘挖掉一块，带一点厚度（做成整球的话，背面的粒子会透出来，看着就是满月）
  moon: () => build(() => {
    for (let n = 0; n < 40; n++) {
      const a = R() * 6.2832, r = 0.4 * Math.sqrt(R()), x = Math.cos(a) * r, y = Math.sin(a) * r;
      const dx = x - 0.17, dy = y - 0.05;
      if (dx * dx + dy * dy > 0.36 * 0.36) return [x - 0.1, y, gauss() * 0.05 * Math.sqrt(Math.max(0, 1 - (r / 0.4) * (r / 0.4))), 1, 0.95, 0.72];
    }
    return [-0.48, 0, 0, 1, 0.95, 0.72];
  }),
};
// 关键词 → 形状。能对上的用立体形状，对不上的才退回到"表情符号的平面轮廓"
const SHAPE_WORDS = [
  [/心|爱|❤|♥|💗|💖|💕|heart|love/, "heart"], [/螺旋|基因|dna|🧬|helix/, "helix"], [/星系|银河|宇宙|🌌|galaxy/, "galaxy"],
  [/土星|行星|🪐|saturn|planet/, "saturn"], [/立方|方块|🧊|cube|box/, "cube"], [/花|🌸|🌹|🌺|🌼|flower|rose/, "flower"],
  [/树|🌲|🎄|🌳|tree/, "tree"], [/月|🌙|🌛|moon/, "moon"], [/星|⭐|🌟|✨|star/, "star"],
];
export const SHAPE_NAMES = Object.keys(SHAPES);

// ---------- 模型现场拼出来的形状 ----------
// 服务让模型把一个词拆成几个零件（椭球、方块、圆柱、圆锥、圆环），这里把粒子铺到零件的表面上。
const RECIPES = new Map(); // 词 → 零件清单
export function addRecipe(word, parts) { if (Array.isArray(parts) && parts.length) RECIPES.set(String(word).trim().toLowerCase(), parts); }
function shapeRecipe(parts) {
  // 零件越大分到的粒子越多（按表面积的粗略估计）
  const area = parts.map(({ t, s: [a, b, c] }) => Math.max(0.004,
    t === "sphere" ? 4.2 * (a * b + b * c + a * c) : t === "box" ? 8 * (a * b + b * c + a * c) : t === "torus" ? 39 * a * b : t === "cone" ? 3.3 * Math.max(a, c) * (b * 2 + a) : 6.3 * Math.max(a, c) * (b * 2 + a)));
  const total = area.reduce((x, y) => x + y, 0);
  const rot = parts.map(({ r }) => r.map((d) => (d * Math.PI) / 180));
  const rgb = parts.map(({ c }) => {
    const v = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255), top = Math.max(...v, 0.001);
    return top < 0.55 ? v.map((x) => (x / top) * 0.55) : v; // 太暗的颜色提亮：粒子是发光的，暗色等于看不见
  });
  const K = RADIUS * 1.0; // 模型的 -1..1 对应到球的大小附近
  return build(() => {
    let pick = R() * total, k = 0;
    while (k < parts.length - 1 && pick > area[k]) pick -= area[k++];
    const { t, p, s } = parts[k], a = R() * 6.2832;
    let x, y, z;
    if (t === "sphere") { [x, y, z] = onSphere(1); x *= s[0]; y *= s[1]; z *= s[2]; }
    else if (t === "box") {
      const q = [R() * 2 - 1, R() * 2 - 1, R() * 2 - 1], w = [s[1] * s[2], s[0] * s[2], s[0] * s[1]];
      let f = R() * (w[0] + w[1] + w[2]), ax = 0; // 落在哪一对面上：面积大的面粒子多
      while (ax < 2 && f > w[ax]) f -= w[ax++];
      q[ax] = R() < 0.5 ? -1 : 1;
      x = q[0] * s[0]; y = q[1] * s[1]; z = q[2] * s[2];
    } else if (t === "torus") {
      const b = R() * 6.2832, rr = s[0] + s[1] * Math.cos(b);
      x = rr * Math.cos(a); y = s[1] * Math.sin(b); z = rr * Math.sin(a);
    } else if (t === "cone") {
      const f = Math.sqrt(R()); // 越靠底越粗，粒子也越多
      x = Math.cos(a) * s[0] * f; y = (1 - 2 * f) * s[1]; z = Math.sin(a) * s[2] * f;
    } else if (R() < 0.8) { x = Math.cos(a) * s[0]; y = (R() * 2 - 1) * s[1]; z = Math.sin(a) * s[2]; } // 圆柱的侧面
    else { const f = Math.sqrt(R()); x = Math.cos(a) * s[0] * f; y = R() < 0.5 ? -s[1] : s[1]; z = Math.sin(a) * s[2] * f; } // 圆柱的两个底
    // 依次绕 x、y、z 轴转
    const [rx, ry, rz] = rot[k];
    let c = Math.cos(rx), n = Math.sin(rx); [y, z] = [y * c - z * n, y * n + z * c];
    c = Math.cos(ry); n = Math.sin(ry); [x, z] = [x * c + z * n, -x * n + z * c];
    c = Math.cos(rz); n = Math.sin(rz); [x, y] = [x * c - y * n, x * n + y * c];
    return [(x + p[0]) * K, (y + p[1]) * K, (z + p[2]) * K, ...rgb[k]];
  });
}

/** 这个词有没有现成的会动的形状（鲲、鹏、立体形状库）。 */
export function knowsForm(word) {
  const w = String(word).trim().toLowerCase();
  return /鲲|^kun(peng)?$|鹏|^peng$|蝴蝶|🦋|butterfly/.test(w) || SHAPE_WORDS.some(([re]) => re.test(w));
}

/**
 * form: 后面的词 → 依次出现的形状。
 * 词前面可以带一个指定："字:" 表示就把这几个字拼出来；"物:" 表示要会动的物品
 * （有现成形状用现成的，没有就把给的表情符号做成一个缓缓转动的轮廓）。不带指定时自己判断。
 */
function planForm(word) {
  const mode = /^[字物]:/.test(word) ? word[0] : "";
  if (mode) word = word.slice(2);
  const w = word.trim().toLowerCase();
  if (!w || w === "orb" || w === "球" || w === "原形") return [];
  if (mode === "字") return [{ make: () => shapeGlyph(word.trim()), hold: 5 }];
  if (!knowsForm(w) && RECIPES.has(w)) return [{ make: () => shapeRecipe(RECIPES.get(w)), hold: 8 }];
  if (mode === "物" && !knowsForm(w)) return [{ make: () => { const g = shapeGlyph(word.trim()); return g && { ...g, anim: 4 }; }, hold: 6 }];
  // 鲲沿轨迹游一整趟：16 秒（和着色器里的 KUN_T 一致）。"鲲鹏"暂时也只出鲲
  if (/鲲|^kun(peng)?$/.test(w)) return [{ make: shapeKun, hold: 16 }];
  if (/鹏|^peng$/.test(w)) return [{ make: shapePeng, hold: 4.5 }];
  if (/蝴蝶|🦋|butterfly/.test(w)) return [{ make: shapeButterfly, hold: 6 }];
  for (const [re, name] of SHAPE_WORDS) if (re.test(w)) return [{ make: SHAPES[name], hold: 5.5 }];
  return [{ make: () => shapeGlyph(word.trim()), hold: 4 }];
}

/**
 * 鲲的轨迹：从左后方的深处游来，在面前从左向右横着掠过，再向右后方的深处游去，一路缓缓上升。
 * 先按公式密密地取点，再按走过的距离重新取 64 个等距的点。返回这些点和总长度。
 */
function kunPathPoints(THREE) {
  const raw = [];
  for (let i = 0; i <= 600; i++) {
    // 左右只摆到 ±2.9 米：这样它在最深处（约 13 米外）时仍然落在画面里，看得到它从远处一点点变大
    const u = i / 600, x = 2.9 * (2 * u - 1);
    raw.push(new THREE.Vector3(x, 0.7 + 1.1 * u + 0.2 * Math.sin(2.5 * Math.PI * u), 0.25 - 0.3 * x * x - 0.11 * x * x * x * x));
  }
  const dist = [0];
  for (let i = 1; i < raw.length; i++) dist.push(dist[i - 1] + raw[i].distanceTo(raw[i - 1]));
  const total = dist.at(-1), pts = [];
  for (let k = 0, j = 0; k < 64; k++) {
    const d = (k / 63) * total;
    while (j < raw.length - 2 && dist[j + 1] < d) j++;
    pts.push(raw[j].clone().lerp(raw[j + 1], (d - dist[j]) / Math.max(1e-6, dist[j + 1] - dist[j])));
  }
  return { pts, total };
}

export function createOrb(THREE, count = 26000) {
  COUNT = count;
  // 粒子越多，每个粒子要越暗、越小，不然叠在一起会发白
  const gain = Math.pow(26000 / COUNT, 0.75), sizeScale = Math.pow(26000 / COUNT, 0.22);
  const kunPath = kunPathPoints(THREE);
  const dirs = new Float32Array(COUNT * 3), rand = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    // 球面上均匀取点
    const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    dirs.set([s * Math.cos(th), u, s * Math.sin(th)], i * 3);
    rand.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(dirs.slice(), 3)); // three 需要有 position；真正的位置在着色器里算
  geo.setAttribute("aDir", new THREE.BufferAttribute(dirs, 3));
  geo.setAttribute("aRand", new THREE.BufferAttribute(rand, 4));
  const shapeA = new THREE.BufferAttribute(new Float32Array(COUNT * 4), 4);
  const shapeB = new THREE.BufferAttribute(new Float32Array(COUNT * 4), 4);
  const colB = new THREE.BufferAttribute(new Float32Array(COUNT * 3).fill(1), 3);
  geo.setAttribute("aShapeA", shapeA); geo.setAttribute("aShapeB", shapeB); geo.setAttribute("aColB", colB);
  const U = {
    uTime: { value: 0 }, uPixelRatio: { value: 1 }, uSize: { value: 13 * sizeScale }, uGain: { value: gain }, uSpin: { value: 0 }, uShapeSpin: { value: 0 }, uRadius: { value: RADIUS },
    uListen: { value: 0 }, uThink: { value: 0 }, uSpeak: { value: 0 }, uLevel: { value: 0 }, uMic: { value: 0 },
    uBurst: { value: 0 }, uDroop: { value: 0 }, uJitter: { value: 0 }, uRipple: { value: 0 }, uTilt: { value: 0 }, uWind: { value: 0 }, uFocus: { value: 0 },
    uMorph: { value: 0 }, uShapeMix: { value: 1 }, uAnimA: { value: 0 }, uAnimB: { value: 0 }, uOwnColor: { value: 0 }, uFormT: { value: 0 },
    uPath: { value: kunPath.pts }, uKunSpeed: { value: kunPath.total / 16 }, uKunScale: { value: 1 },
    uScale: { value: new THREE.Vector3(1, 1, 1) }, uOffset: { value: new THREE.Vector3(0, ORB_CENTER_Y, 0) }, uAtt: { value: new THREE.Vector2() },
    uColorA: { value: new THREE.Color(MOODS.neutral.a) }, uColorB: { value: new THREE.Color(MOODS.neutral.b) }, uDim: { value: 1 },
  };
  const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;

  const cA = new THREE.Color(), cB = new THREE.Color();
  const ease = (cur, to, dt, rate) => cur + (to - cur) * Math.min(1, dt * rate);
  let action = null, lastEmo = "neutral", burstKick = 0, speed = 1, micSmooth = 0, levelSmooth = 0;
  const off = { x: 0, y: 0 };

  // 变形的进度：queue 是还没出现的形状；holdLeft 是当前形状还要保持多久
  const form = { queue: [], active: false, holdLeft: 0, name: "" };
  function showShape(shape) {
    // 当前形状变成"上一个"，新形状写进"当前"，然后从 0 过渡到 1
    shapeA.array.set(shapeB.array); shapeA.needsUpdate = true;
    U.uAnimA.value = U.uAnimB.value;
    shapeB.array.set(shape.pos); shapeB.needsUpdate = true;
    U.uAnimB.value = shape.anim;
    if (shape.col) { colB.array.set(shape.col); colB.needsUpdate = true; }
    U.uOwnColor.value = shape.col ? 1 : 0;
    U.uShapeMix.value = form.active ? 0 : 1; // 从球变过来时不需要"上一个形状"
    U.uFormT.value = 0;
    form.active = true;
  }
  function startForm(word) {
    const plan = planForm(word);
    form.queue = plan;
    form.name = word;
    form.holdLeft = 0;
    if (!plan.length) form.active = false; // form:球 → 回到原形
  }

  let hidden = 0; // 场景出现时隐去的程度 0..1
  let focus = 0, night = 0, musicLv = 0, musicBass = 0; // 专注模式、深夜、电脑在放的声音：都是平滑后的 0..1
  const ambient = [0.37, 0.76, 1]; // 现在整团光的颜色（给氛围灯用）
  function update(dt, voice, level, hide = 0) {
    hidden = ease(hidden, hide, dt, 1.4);
    const state = voice?.state ?? "idle";
    const own = voice?.emotion ?? "neutral";
    const emo = own !== "neutral" ? own : (voice?.mirrorEmotion ?? "neutral");
    const mood = MOODS[emo] ?? MOODS.neutral;

    // 专注模式：缩成一个安静的小点。深夜：暗一些、慢一些。
    focus = ease(focus, voice?.focus ? 1 : 0, dt, 1.2);
    night = ease(night, voice?.night ? 1 : 0, dt, 0.5);
    // 电脑在放音乐（页面把音量和低音送过来）：不说话时跟着它起伏
    const m = voice?.music;
    const musicOn = m && state !== "speaking" && focus < 0.05;
    musicLv = ease(musicLv, musicOn ? Math.min(1, m.level * 1.6) : 0, dt, musicOn && m.level > musicLv ? 28 : 6);
    musicBass = ease(musicBass, musicOn ? Math.min(1, m.bass) : 0, dt, musicOn && m.bass > musicBass ? 30 : 5);
    if (musicLv > 0.03) level = Math.max(level, musicLv);
    // 时间按情绪的快慢流逝：兴奋时一切都快，困的时候都慢
    speed = ease(speed, mood.speed * (1 - 0.3 * night) * (1 - 0.5 * focus) * (1 + 0.5 * musicLv), dt, 2);
    U.uTime.value += dt * speed;
    U.uSpin.value += dt * speed * 0.14; // 慢慢自转

    // 状态
    U.uListen.value = ease(U.uListen.value, state === "listening" ? 1 : 0, dt, 5);
    U.uSpeak.value = ease(U.uSpeak.value, state === "speaking" ? 1 : musicLv > 0.03 ? 0.75 : 0, dt, 8);
    // 音量：起得快、落得慢，粒子散开后有一个"聚回来"的过程
    levelSmooth = level > levelSmooth ? ease(levelSmooth, level, dt, 30) : ease(levelSmooth, level, dt, 7);
    U.uLevel.value = levelSmooth;
    micSmooth = ease(micSmooth, Math.min(1, (voice?.micLevel ?? 0) * 12), dt, 12);
    U.uMic.value = micSmooth;

    // 情绪：颜色、亮度、下坠、抖动；刚变成惊讶的那一下炸开
    if (emo !== lastEmo) { if (emo === "surprised" || emo === "excited") burstKick = emo === "surprised" ? 0.8 : 0.45; lastEmo = emo; }
    burstKick = Math.max(0, burstKick - dt * 1.6);
    cA.set(mood.a); cB.set(mood.b);
    U.uColorA.value.lerp(cA, Math.min(1, dt * 4));
    U.uColorB.value.lerp(cB, Math.min(1, dt * 4));
    U.uDroop.value = ease(U.uDroop.value, mood.droop, dt, 2.5);
    U.uJitter.value = ease(U.uJitter.value, mood.jitter, dt, 4);

    // 动作标签（form:XXX 是变形，随时可以打断上一个变形）
    const peek = voice?.actions?.[0];
    if (typeof peek === "string" && peek.startsWith("form:")) { voice.actions.shift(); voice.actionsOut?.push(peek); startForm(peek.slice(5)); }
    else if (!action) {
      const next = voice?.actions?.shift();
      if (next && ACTION_LEN[next]) { action = { name: next, t: 0, len: ACTION_LEN[next] * (0.85 + Math.random() * 0.35), amp: 0.75 + Math.random() * 0.5, side: Math.random() < 0.5 ? 1 : -1 }; voice.actionsOut?.push(next); }
    }

    // 变形的推进
    let morphBurst = 0;
    if (form.holdLeft > 0) form.holdLeft -= dt;
    if (form.holdLeft <= 0) {
      const next = form.queue.shift();
      if (next) {
        const shape = next.make();
        if (shape) { showShape(shape); form.holdLeft = next.hold; }
      } else form.active = false;
    }
    U.uFormT.value += dt; // 形状的时间按真实时间走，不受情绪快慢影响
    U.uShapeSpin.value = Math.sin(U.uFormT.value * 0.55) * 1.1; // 左右各转约六十度再转回来：既看得出立体，又不会长时间背对观众
    U.uMorph.value = ease(U.uMorph.value, form.active ? 1 : 0, dt, form.active ? 2.2 : 1.6);
    if (form.active && U.uShapeMix.value < 1) {
      U.uShapeMix.value = Math.min(1, U.uShapeMix.value + dt / 1.3);
      morphBurst = Math.sin(U.uShapeMix.value * Math.PI) * 0.22; // 两个形状之间先散开一点再聚拢
    }

    let ox = 0, oy = 0, sx = 1, sy = 1, tilt = 0, ripple = 0, burst = burstKick + morphBurst, think = state === "thinking" && !form.active ? 1 : 0, dim = mood.dim;
    if (action) {
      action.t += dt;
      const p = action.t / action.len;
      if (p >= 1) action = null;
      else {
        const e = Math.sin(Math.min(1, p / 0.2) * Math.PI / 2) * Math.sin(Math.min(1, (1 - p) / 0.25) * Math.PI / 2);
        const { name, amp, side } = action;
        if (name === "nod") oy = -Math.abs(Math.sin(p * Math.PI * 2)) * 0.11 * e * amp;
        else if (name === "shake") ox = Math.sin(p * Math.PI * 5) * 0.12 * e * amp;
        else if (name === "tilt") tilt = 0.45 * e * amp * side;
        else if (name === "bow") { sy = 1 - 0.4 * e; sx = 1 + 0.15 * e; oy = -0.12 * e; }
        else if (name === "wave") ripple = e * amp;
        else if (name === "cheer") { burst += 0.55 * e * amp; oy = 0.1 * e; }
        else if (name === "shrug") { burst += 0.4 * e * amp; sy = 1 - 0.12 * e; }
        else if (name === "think") think = Math.max(think, e);
        else if (name === "wink") dim *= 1 - 0.75 * Math.sin(p * Math.PI);
        else if (name === "laugh") { oy = Math.abs(Math.sin(p * Math.PI * 4)) * 0.05 * e; burst += 0.12 * e; } // 笑：快速地轻轻颤几下
      }
    }
    U.uThink.value = ease(U.uThink.value, think, dt, 4);
    // 专注时缩小变暗；深夜变暗；低音来的时候整团鼓一下
    const k = (1 - 0.7 * focus) * (1 + 0.16 * musicBass);
    sx *= k; sy *= k;
    dim *= (1 - 0.5 * focus) * (1 - 0.35 * night);
    // 隐去：粒子向四周散开，同时变暗到看不见；回来时反过来聚拢
    burst += hidden * 1.4;
    dim *= 1 - hidden;
    U.uBurst.value = ease(U.uBurst.value, burst, dt, 12);
    U.uRipple.value = ripple;
    U.uTilt.value = ease(U.uTilt.value, tilt, dt, 10);
    U.uDim.value = ease(U.uDim.value, dim, dt, 10);
    U.uWind.value = ease(U.uWind.value, Math.max(-1, Math.min(1, Number(voice?.wind) || 0)), dt, 1.5);

    // 对方的位置：整团稍微朝对方偏，朝向对方的一面更亮
    const att = voice?.attention;
    U.uFocus.value = ease(U.uFocus.value, att ? 1 : 0.35, dt, 3);
    U.uAtt.value.x = ease(U.uAtt.value.x, att ? att.x : 0, dt, 5);
    U.uAtt.value.y = ease(U.uAtt.value.y, att ? att.y : 0, dt, 5);
    off.x = ease(off.x, ox + (att ? att.x * 0.05 : 0), dt, 14);
    off.y = ease(off.y, oy + (att ? att.y * 0.03 : 0), dt, 14);
    U.uOffset.value.set(off.x, ORB_CENTER_Y + off.y, 0);
    U.uScale.value.x = U.uScale.value.z = ease(U.uScale.value.x, sx, dt, 12);
    U.uScale.value.y = ease(U.uScale.value.y, sy, dt, 12);
    // 给氛围灯的颜色：两种主色的平均，乘上现在的亮度
    const d = Math.min(1.2, U.uDim.value) * (0.75 + 0.25 * levelSmooth);
    ambient[0] = Math.min(1, (U.uColorA.value.r * 0.7 + U.uColorB.value.r * 0.3) * d);
    ambient[1] = Math.min(1, (U.uColorA.value.g * 0.7 + U.uColorB.value.g * 0.3) * d);
    ambient[2] = Math.min(1, (U.uColorA.value.b * 0.7 + U.uColorB.value.b * 0.3) * d);
  }

  return {
    points, update,
    setPixelRatio(r) { U.uPixelRatio.value = r; },
    /**
     * 鲲游动的范围。平时是面前那一小块；桌面角色在整个屏幕上游的时候，把轨迹整体搬到屏幕中心并放大。
     * region = { cx, cy, scale }（世界坐标里屏幕中心的位置和放大倍数），传 null 恢复原样。
     */
    setKunRegion(region) {
      const s = region?.scale ?? 1, cx = region?.cx ?? 0, cy = region?.cy ?? ORB_CENTER_Y;
      U.uPath.value = kunPath.pts.map((p) => new THREE.Vector3(cx + p.x * s, cy + (p.y - ORB_CENTER_Y) * s, p.z * s));
      U.uKunSpeed.value = (kunPath.total * s) / 16;
      U.uKunScale.value = s;
    },
    ambient: () => ambient.map((v) => Math.round(v * 255)),
    // 给测试和调试用
    debug: () => ({ listen: +U.uListen.value.toFixed(2), think: +U.uThink.value.toFixed(2), speak: +U.uSpeak.value.toFixed(2), level: +U.uLevel.value.toFixed(2), burst: +U.uBurst.value.toFixed(2), color: "#" + U.uColorA.value.getHexString(), morph: +U.uMorph.value.toFixed(2), shapeMix: +U.uShapeMix.value.toFixed(2), form: form.active ? form.name : null, queued: form.queue.length, formT: +U.uFormT.value.toFixed(1), count: COUNT }),
  };
}
