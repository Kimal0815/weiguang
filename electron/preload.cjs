// 桌面角色窗口和页面之间只开这四个口子：鼠标是否穿透、拖动、右键菜单、收菜单里的指令。
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pet", {
  ignore: (v) => ipcRenderer.send("pet:ignore", !!v),
  drag: (on) => ipcRenderer.send("pet:drag", !!on),
  menu: () => ipcRenderer.send("pet:menu"),
  listening: (on) => ipcRenderer.send("pet:listening", !!on),
  roam: (on) => ipcRenderer.send("pet:roam", !!on),
  onRoam: (fn) => ipcRenderer.on("pet:roam-geom", (_e, g) => fn(g)),
  onCommand: (fn) => ipcRenderer.on("pet:cmd", (_e, c) => fn(String(c))),
});
