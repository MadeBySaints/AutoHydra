// Sandboxed preload: the dashboard gets one small, explicit bridge to the
// native folder picker. Nothing else from Electron is exposed.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('autohydra', {
  pickFolder: (options) => ipcRenderer.invoke('autohydra:pick-folder', options || {}),
});
