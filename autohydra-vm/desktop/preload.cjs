// Sandboxed preload: the dashboard gets one small, explicit bridge to the
// native folder picker and one to the shell's own two settings (tray, notifications).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('autohydra', {
  pickFolder: (options) => ipcRenderer.invoke('autohydra:pick-folder', options || {}),
  shellSettings: (change) => ipcRenderer.invoke('autohydra:shell-settings', change || null),
});
