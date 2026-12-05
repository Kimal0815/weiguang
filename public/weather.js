// 天气特效：雨和雪。画在角色所在的同一个空间里，有远近、会被风吹斜、落到地面有水花。
// window.voice.weather 是 "rain" / "snow" / 空；window.voice.wind（-1..1）会把雨雪吹斜。
// 位置都在显卡里按时间算，JS 每帧只更新几个数。
//
// 做得像的几个要点：
//   雨不是一个个点，而是一段段拖影（下落快，眼睛和相机看到的都是短线），而且远处的细、暗、慢
//   每一滴的速度、长短、亮度都不同；风大时整体斜，而且越往下偏得越多
//   落地的位置有一圈很快散开的水花，和那一滴落地的时刻对得上
//   雪下得慢，边落边左右飘，大小不一，近处的大而虚

const DROPS = 3200;      // 雨丝
const SPLASHES = 900;    // 水花（和前 900 滴雨共用落点和时刻）
const FLAKES = 2200;     // 雪花
const AREA = { x: 4.4, zNear: 1.6, zFar: -5.0 };

const RAIN_VERT = /* glsl */ `
  attribute vec4 aSeed;   // x 位置、z 位置、落下的进度偏移、随机数
  attribute float aEnd;   // 0 是雨丝的头（下端），1 是尾（上端）
  uniform float uTime, uWind, uAmount, uTop, uFloor, uFlash;
  varying float vAlpha;
  void main() {
    float h = uTop - uFloor;
    float speed = 6.0 + 3.5 * aSeed.w;                     // 米每秒：大雨滴落得快
    float t = fract(aSeed.z + uTime * speed / h);            // 这一滴从顶到地走了多少
    float fall = t * h;
    vec3 vel = vec3(uWind * 2.6, -speed, 0.0);               // 风给一个横向速度
    vec3 p = vec3(aSeed.x + vel.x * (fall / speed), uTop - fall, aSeed.y);
    float len = (0.07 + 0.09 * aSeed.w) * (0.75 + 0.5 * fract(aSeed.w * 7.3));  // 拖影长度：快的更长
    p -= normalize(vel) * len * aEnd;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = smoothstep(-9.0, -1.5, mv.z);              // 远处暗
    float show = step(fract(aSeed.w * 13.7), uAmount);       // 雨量小的时候只显示一部分
    vAlpha = (1.0 - aEnd) * (0.18 + 0.5 * depth) * show * smoothstep(0.0, 0.04, t) * (0.6 + 0.4 * aSeed.w) * (1.0 + uFlash * 1.6); // 闪电时雨丝也被照亮
  }
`;
const RAIN_FRAG = /* glsl */ `
  varying float vAlpha;
  void main() { gl_FragColor = vec4(vec3(0.78, 0.88, 1.0), vAlpha); }
`;
const SPLASH_VERT = /* glsl */ `
  attribute vec4 aSeed;
  uniform float uTime, uWind, uAmount, uTop, uFloor, uPixelRatio;
  varying float vAge, vAlpha;
  void main() {
    float h = uTop - uFloor;
    float speed = 6.0 + 3.5 * aSeed.w;
    float t = fract(aSeed.z + uTime * speed / h);            // 和雨丝同一个公式：t 刚过 0 就是这一滴刚落地
    vAge = t / 0.16;                                         // 水花只存在这一小段时间
    vec3 p = vec3(aSeed.x + uWind * 2.6 * (h / speed), uFloor + 0.004, aSeed.y);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float show = step(fract(aSeed.w * 13.7), uAmount) * step(vAge, 1.0);
    vAlpha = show * (1.0 - vAge) * (0.25 + 0.5 * smoothstep(-9.0, -1.5, mv.z));
    gl_PointSize = (10.0 + 34.0 * vAge) * uPixelRatio / -mv.z * (0.7 + 0.6 * aSeed.w);
  }
`;
const SPLASH_FRAG = /* glsl */ `
  varying float vAge, vAlpha;
  void main() {
    // 一个被压扁的圆环（从斜上方看地面上的水圈），外加刚落地时中间的一小点
    vec2 c = (gl_PointCoord - 0.5) * vec2(1.0, 2.6);
    float d = length(c) * 2.0;
    float ring = smoothstep(0.25, 0.0, abs(d - 0.75));
    float dot_ = smoothstep(0.35, 0.0, d) * (1.0 - vAge);
    float a = (ring + dot_) * vAlpha;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vec3(0.82, 0.92, 1.0), a);
  }
`;
const SNOW_VERT = /* glsl */ `
  attribute vec4 aSeed;
  uniform float uTime, uWind, uAmount, uTop, uFloor, uPixelRatio;
  varying float vAlpha;
  void main() {
    float h = uTop - uFloor;
    float speed = 0.45 + 0.55 * aSeed.w;
    float t = fract(aSeed.z + uTime * speed / h);
    float fall = t * h;
    // 边落边左右飘，每一片的节奏不同；风会把整片雪带着走
    float sway = sin(uTime * (0.6 + aSeed.w) + aSeed.z * 40.0) * 0.12 + sin(uTime * 1.7 + aSeed.x * 9.0) * 0.04;
    float x = aSeed.x + sway + uWind * 1.4 * (fall / speed) * 0.35;
    x = mod(x + 2.2, 4.4) - 2.2;
    vec4 mv = modelViewMatrix * vec4(x, uTop - fall, aSeed.y, 1.0);
    gl_Position = projectionMatrix * mv;
    float show = step(fract(aSeed.w * 13.7), uAmount);
    vAlpha = show * (0.25 + 0.6 * smoothstep(-9.0, -1.2, mv.z)) * smoothstep(0.0, 0.05, t) * smoothstep(1.0, 0.93, t);
    gl_PointSize = (5.0 + 9.0 * aSeed.w) * uPixelRatio / -mv.z;
  }
`;
const SNOW_FRAG = /* glsl */ `
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = smoothstep(1.0, 0.1, d) * vAlpha;
    if (a < 0.01) discard;
    gl_FragColor = vec4(1.0, 1.0, 1.0, a);
  }
`;

// 乌云：一百多个很大的、边缘不规则的柔和云团叠在画面顶部。黑底上画不出"比黑更黑"，
// 所以云是暗灰蓝色的，叠得多的地方稍亮；闪电亮起的一瞬间整片云被照亮，云的形状才真正显出来。
const CLOUD_VERT = /* glsl */ `
  attribute vec4 aSeed;   // x、z、高度偏移、随机数
  uniform float uDrift, uCloud, uFlash, uPixelRatio;
  varying float vAlpha, vSeed, vFlash;
  void main() {
    float x = mod(aSeed.x + uDrift * (0.6 + 0.8 * aSeed.w) + 3.2, 6.4) - 3.2;   // 随风慢慢飘，飘出去的从另一边回来
    float y = 1.72 + 0.42 * aSeed.z - aSeed.y * 0.2;                           // 越远的云在空间里越高，这样在画面上都压在顶部
    vec4 mv = modelViewMatrix * vec4(x, y, aSeed.y, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = (300.0 + 320.0 * aSeed.w) * uPixelRatio / -mv.z;
    vAlpha = uCloud * (0.09 + 0.09 * aSeed.w);
    vSeed = aSeed.w * 31.0 + aSeed.x;
    vFlash = uFlash * (0.4 + 0.9 * fract(aSeed.w * 5.7));
  }
`;
const CLOUD_FRAG = /* glsl */ `
  uniform float uTime;
  varying float vAlpha, vSeed, vFlash;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c * vec2(1.0, 1.35)) * 2.0;                               // 云团是扁的
    vec2 q = gl_PointCoord * 3.0 + vSeed + vec2(uTime * 0.03, 0.0);            // 边缘慢慢翻涌
    float n = noise(q) * 0.65 + noise(q * 2.3) * 0.35;
    float a = smoothstep(1.0, 0.15, d + (n - 0.5) * 0.9) * vAlpha;
    if (a < 0.004) discard;
    // 云底更暗，云顶略亮；闪电时整体偏蓝白地亮起来
    vec3 col = mix(vec3(0.20, 0.23, 0.30), vec3(0.09, 0.10, 0.14), smoothstep(-0.3, 0.4, c.y));
    col += vec3(0.75, 0.85, 1.0) * vFlash * (0.5 + n);
    gl_FragColor = vec4(col, a);
  }
`;
const CLOUDS = 150;

export function createWeather(THREE) {
  const R = Math.random;
  const seed = () => [(R() - 0.5) * AREA.x, AREA.zFar + R() * (AREA.zNear - AREA.zFar), R(), R()];
  const U = { uTime: { value: 0 }, uWind: { value: 0 }, uAmount: { value: 0 }, uTop: { value: 2.7 }, uFloor: { value: 0.5 }, uPixelRatio: { value: 1 }, uFlash: { value: 0 }, uDrift: { value: 0 }, uCloud: { value: 0 } };
  const material = (vert, frag) => new THREE.ShaderMaterial({ uniforms: U, vertexShader: vert, fragmentShader: frag, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });

  // 雨丝：每滴两个顶点（头和尾）
  const seeds = new Float32Array(DROPS * 2 * 4), ends = new Float32Array(DROPS * 2), dummy = new Float32Array(DROPS * 2 * 3);
  const splashSeeds = new Float32Array(SPLASHES * 4);
  for (let i = 0; i < DROPS; i++) {
    const s = seed();
    seeds.set(s, i * 8); seeds.set(s, i * 8 + 4);
    ends[i * 2 + 1] = 1;
    if (i < SPLASHES) splashSeeds.set(s, i * 4);
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute("position", new THREE.BufferAttribute(dummy, 3));
  rainGeo.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 4));
  rainGeo.setAttribute("aEnd", new THREE.BufferAttribute(ends, 1));
  const rain = new THREE.LineSegments(rainGeo, material(RAIN_VERT, RAIN_FRAG));

  const splashGeo = new THREE.BufferGeometry();
  splashGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SPLASHES * 3), 3));
  splashGeo.setAttribute("aSeed", new THREE.BufferAttribute(splashSeeds, 4));
  const splash = new THREE.Points(splashGeo, material(SPLASH_VERT, SPLASH_FRAG));

  const snowSeeds = new Float32Array(FLAKES * 4);
  for (let i = 0; i < FLAKES; i++) snowSeeds.set(seed(), i * 4);
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(FLAKES * 3), 3));
  snowGeo.setAttribute("aSeed", new THREE.BufferAttribute(snowSeeds, 4));
  // 雪和雨用各自的"量"，这样从雨换成雪时是一个淡出、一个淡入
  const snowU = { ...U, uAmount: { value: 0 } };
  const snowMat = new THREE.ShaderMaterial({ uniforms: snowU, vertexShader: SNOW_VERT, fragmentShader: SNOW_FRAG, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
  const snow = new THREE.Points(snowGeo, snowMat);

  // 乌云
  const cloudSeeds = new Float32Array(CLOUDS * 4);
  for (let i = 0; i < CLOUDS; i++) cloudSeeds.set([(R() - 0.5) * 6.4, -5.2 + R() * 6.2, R(), R()], i * 4);
  const cloudGeo = new THREE.BufferGeometry();
  cloudGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(CLOUDS * 3), 3));
  cloudGeo.setAttribute("aSeed", new THREE.BufferAttribute(cloudSeeds, 4));
  const clouds = new THREE.Points(cloudGeo, material(CLOUD_VERT, CLOUD_FRAG));

  // 闪电：一条从云里折着劈到地面的线，带一两条分叉。每次闪电重新生成形状
  const BOLT_MAX = 80;
  const boltPos = new Float32Array(BOLT_MAX * 6);
  const boltGeo = new THREE.BufferGeometry();
  boltGeo.setAttribute("position", new THREE.BufferAttribute(boltPos, 3));
  const boltMat = new THREE.LineBasicMaterial({ color: 0xdfe9ff, transparent: true, opacity: 0, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
  const bolt = new THREE.LineSegments(boltGeo, boltMat);
  function strike(floor) {
    let n = 0;
    const seg = (a, b) => { if (n < BOLT_MAX) { boltPos.set([a[0], a[1], a[2], b[0], b[1], b[2]], n * 6); n++; } };
    const walk = (from, toY, steps, jitter, branch) => {
      let p = from;
      for (let i = 0; i < steps; i++) {
        const q = [p[0] + (R() - 0.5) * jitter, p[1] - (from[1] - toY) / steps, p[2] + (R() - 0.5) * jitter * 0.4];
        seg(p, q);
        if (branch && R() < 0.22) walk(q, q[1] - 0.25 - R() * 0.35, 4, jitter * 0.9, false); // 分叉
        p = q;
      }
    };
    walk([(R() - 0.5) * 2.6, 2.05, -2.6 + R() * 2.2], floor, 16, 0.24, true);
    for (let i = n * 6; i < boltPos.length; i++) boltPos[i] = 0;
    boltGeo.attributes.position.needsUpdate = true;
    boltGeo.setDrawRange(0, n * 2);
  }
  let nextFlash = 4 + R() * 6, flash = 0, secondAt = -1, clock = 0, holdFlash = 0;

  const group = new THREE.Group();
  for (const o of [clouds, rain, splash, snow, bolt]) { o.frustumCulled = false; o.visible = false; group.add(o); }

  return {
    group,
    /** floor：地面的高度（粒子角色在半空，地面取画面下沿；人形角色脚踩的是 0）。 */
    update(dt, voice, floor) {
      const kind = voice?.weather;
      U.uTime.value += dt;
      U.uWind.value += ((Number(voice?.wind) || 0) - U.uWind.value) * Math.min(1, dt * 1.5);
      U.uFloor.value += (floor - U.uFloor.value) * Math.min(1, dt * 4);
      U.uAmount.value += ((kind === "rain" ? 1 : 0) - U.uAmount.value) * Math.min(1, dt * 0.9); // 雨是慢慢下起来、慢慢停的
      snowU.uAmount.value += ((kind === "snow" ? 1 : 0) - snowU.uAmount.value) * Math.min(1, dt * 0.7);
      rain.visible = splash.visible = U.uAmount.value > 0.01;
      snow.visible = snowU.uAmount.value > 0.01;

      // 乌云：下雨时最浓，下雪时淡一些；随风飘
      U.uCloud.value += ((kind === "rain" ? 1 : kind === "snow" ? 0.55 : 0) - U.uCloud.value) * Math.min(1, dt * 0.6);
      U.uDrift.value += dt * (0.035 + U.uWind.value * 0.3);
      clouds.visible = U.uCloud.value > 0.01;

      // 闪电：只在雨下起来之后，隔几秒到十几秒一次；一次闪电通常连着闪两下
      clock += dt;
      if (kind === "rain" && U.uAmount.value > 0.6) {
        if (clock > nextFlash) {
          flash = 1; secondAt = clock + 0.09 + R() * 0.1;
          nextFlash = clock + 6 + R() * 12;
          const withBolt = R() < 0.6;
          if (withBolt) strike(U.uFloor.value);
          bolt.visible = withBolt;
          // 告诉页面：过一会儿该打雷了（光比声音快；远的闪电雷来得晚、也更闷）
          window.dispatchEvent(new CustomEvent("weather-thunder", { detail: { delay: 0.35 + R() * 1.6, power: withBolt ? 1 : 0.55 } }));
        }
        if (secondAt > 0 && clock > secondAt) { flash = 0.85; secondAt = -1; }
      } else nextFlash = clock + 3 + R() * 5;
      if (holdFlash > 0 && flash > 0.5) { holdFlash -= dt; flash = 1; } // 测试时让闪电多亮一会儿，好截图
      flash = Math.max(0, flash - dt * 5.5);
      U.uFlash.value = flash;
      boltMat.opacity = Math.min(1, flash * 1.4);
      if (flash <= 0.01) bolt.visible = false;
    },
    setPixelRatio(r) { U.uPixelRatio.value = r; },
    /** 立刻来一次闪电（测试用）。 */
    flashNow(hold = 0) { nextFlash = 0; holdFlash = hold; },
    debug: () => ({ rain: +U.uAmount.value.toFixed(2), snow: +snowU.uAmount.value.toFixed(2), cloud: +U.uCloud.value.toFixed(2), flash: +U.uFlash.value.toFixed(2), floor: +U.uFloor.value.toFixed(2) }),
  };
}
