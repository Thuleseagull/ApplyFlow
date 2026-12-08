const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('japi', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  toggleFullscreen: () => ipcRenderer.invoke('app:toggle-fullscreen'),
  onFullscreenChanged: (cb) => ipcRenderer.on('app:fullscreen', (_event, enabled) => cb(enabled)),
  getStore: () => ipcRenderer.invoke('store:get'),
  saveConfig: (config) => ipcRenderer.invoke('store:save-config', config),
  addDelivered: (rows) => ipcRenderer.invoke('store:add-delivered', rows),
  clearDelivered: () => ipcRenderer.invoke('store:clear-delivered'),
  setRuntime: (patch) => ipcRenderer.invoke('store:set-runtime', patch),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  exportLog: (text) => ipcRenderer.invoke('export-log', text),
  onWebviewOpenUrl: (cb) => {
    ipcRenderer.on('webview-open-url', (_event, url) => cb(url));
  }
});
