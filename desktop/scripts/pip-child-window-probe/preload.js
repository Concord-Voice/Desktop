'use strict';
// Sandboxed preload for the probe: one ping (so main can see WHICH webContents a
// call from a given window arrives on) and the zoom setter the shell exposes.
const { contextBridge, ipcRenderer, webFrame } = require('electron');
contextBridge.exposeInMainWorld('probeBridge', {
  ping: () => ipcRenderer.invoke('probe:ping'),
  setZoom: (factor) => webFrame.setZoomFactor(factor),
});
