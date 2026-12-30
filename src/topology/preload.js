/* ============================================================
   topology/preload.js — 拓扑窗口最小权限桥（2.11）
   ------------------------------------------------------------
   · 配置包写入 导出/配置包_*
   · 主题同步（主窗口昼夜主题 → 拓扑窗口；拓扑窗口切换回传）
   · 只读现网采集（复用主窗口已保存的 SSH 会话）
   · 本机 Batfish 环境探测（默认关闭，仅在用户勾选后点击时调用）
   渲染层无 Node / fs / path 权限，全部参数在主进程复核。
   ============================================================ */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('topoApi', {
  saveConfigPackage: (payload) => ipcRenderer.invoke('topology:saveConfigPackage', payload),
  exportImage: (payload) => ipcRenderer.invoke('topology:exportImage', payload),
  revealExport: (filePath) => ipcRenderer.invoke('topology:revealExport', filePath),
  getAppInfo: () => ipcRenderer.invoke('topology:getAppInfo'),
  setTheme: (theme) => ipcRenderer.invoke('topology:setTheme', theme),
  onTheme: (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, theme) => { try { handler(theme); } catch (_) {} };
    ipcRenderer.on('topology:theme', listener);
    return () => ipcRenderer.removeListener('topology:theme', listener);
  },
  listSessions: () => ipcRenderer.invoke('topology:listSessions'),
  collectLive: (payload) => ipcRenderer.invoke('topology:collectLive', payload),
  batfishCheck: () => ipcRenderer.invoke('topology:batfishCheck')
});
