// 桌面角色模式（网址带 ?pet=1，由桌面程序打开）：页面只剩角色，背景透明。
// 这里管三件事：鼠标在不在角色身上（不在就让点击穿过去）、按住拖动、右键菜单。单击角色 = 开始对话。
(() => {
  if (!document.documentElement.classList.contains("pet")) return;
  const api = window.pet; // 只有在桌面程序里才有；用普通浏览器打开 ?pet=1 时没有，页面照样能看
  // 角色大致占窗口中间的一个椭圆：在椭圆里算"在角色身上"
  const inside = (e) => {
    const dx = (e.clientX - innerWidth / 2) / (innerWidth * 0.38), dy = (e.clientY - innerHeight / 2) / (innerHeight * 0.42);
    return dx * dx + dy * dy <= 1;
  };
  let over = false, down = null, started = false, roaming = false;
  const setOver = (now) => {
    if (now === over) return;
    over = now;
    api?.ignore(!now);
    document.documentElement.classList.toggle("pet-over", now);
  };
  const start = () => { if (!started && !window.micIsOn?.()) { started = true; document.getElementById("start").click(); } };
  // 告诉桌面程序现在在不在听（菜单据此显示"开始对话"还是"停止收听"）
  setInterval(() => { const on = !!window.micIsOn?.(); api?.listening?.(on); document.documentElement.classList.toggle("pet-listening", on); }, 700);

  window.addEventListener("mousemove", (e) => { if (!down) setOver(!roaming && inside(e)); });
  document.addEventListener("mouseleave", () => { if (!down) setOver(false); });
  window.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || roaming || !inside(e)) return;
    down = { x: e.screenX, y: e.screenY, t: performance.now(), moved: false };
    try { document.documentElement.setPointerCapture(e.pointerId); } catch {}
    api?.drag(true);
  });
  window.addEventListener("pointermove", (e) => { if (down && Math.hypot(e.screenX - down.x, e.screenY - down.y) > 5) down.moved = true; });
  const up = () => {
    if (!down) return;
    api?.drag(false);
    const click = !down.moved && performance.now() - down.t < 400;
    down = null;
    if (click) { if (window.micIsOn?.()) { window.stopMic?.(); started = false; } else start(); } // 单击：没在听就开始，正在听就停止
  };
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  window.addEventListener("blur", up);
  window.addEventListener("contextmenu", (e) => { e.preventDefault(); api?.menu(); });
  api?.onCommand((c) => {
    if (c === "start") start();
    if (c === "stop") { window.stopMic?.(); started = false; }
    if (c === "kun") window.voice.actions.push("form:鲲");
    if (c === "agent:1" || c === "agent:0") {
      const box = document.getElementById("agent-on");
      if (box && box.checked !== (c === "agent:1")) { box.checked = c === "agent:1"; box.dispatchEvent(new Event("change")); }
    }
  });

  // 遨游：他变成鲲的时候，窗口临时铺满整个屏幕，鲲从屏幕这头游到那头；变回来以后窗口缩回原处。
  // 铺满期间整个窗口都让点击穿过去，不挡任何操作。
  api?.onRoam?.((geom) => {
    roaming = Boolean(geom);
    document.documentElement.classList.toggle("pet-roam", roaming);
    if (roaming) setOver(false);
    window.avatar?.setRoam?.(geom);
    if (!geom) window.dispatchEvent(new Event("pet-roam-end"));
  });
  let asked = false;
  setInterval(() => {
    const o = window.avatar?.orb?.();
    if (!o || !api?.roam) return;
    const kun = !/^字:/.test(o.form ?? "") && /鲲|kun/i.test(o.form ?? "");
    if (kun && !asked) { asked = true; api.roam(true); }
    else if (!kun && asked && o.morph < 0.03) { asked = false; api.roam(false); } // 等完全变回球再缩窗口，不然会看到被切掉的一截
  }, 150);

  // 粒子角色是一团光，在浅色的桌面上会看不清：给它垫一圈淡淡的暗底。人形角色不需要
  setInterval(() => document.documentElement.classList.toggle("pet-orb", !!window.avatar?.orb?.()), 1000);
})();
