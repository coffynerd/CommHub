'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('callToastApi', {
  onCallUpdate: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('call-toast:update', (_e, data) => cb(data));
  },
  sendAction: (action) => ipcRenderer.invoke('call-toast:action', { action })
});
