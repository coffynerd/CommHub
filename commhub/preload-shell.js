'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('commhubShell', {
  getInitialData: () => ipcRenderer.invoke('shell:get-initial-data'),
  registerWebview: (serviceId, webContentsId) => ipcRenderer.invoke('shell:register-webview', { serviceId, webContentsId }),
  onStateUpdate: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('shell:state-update', listener);
    return () => ipcRenderer.removeListener('shell:state-update', listener);
  },
  onNewNotification: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_event, notif) => cb(notif);
    ipcRenderer.on('shell:new-notification', listener);
    return () => ipcRenderer.removeListener('shell:new-notification', listener);
  },
  switchService: (serviceId) => ipcRenderer.invoke('shell:switch-service', serviceId),
  reloadService: (serviceId) => ipcRenderer.invoke('shell:reload-service', serviceId),
  goBack: (serviceId) => ipcRenderer.invoke('shell:go-back', serviceId),
  goHome: (serviceId) => ipcRenderer.invoke('shell:go-home', serviceId),
  openNotification: (id) => ipcRenderer.invoke('shell:open-notification', id),
  openChat: (payload) => ipcRenderer.invoke('shell:open-chat', payload),
  clearNotifications: (id) => ipcRenderer.invoke('shell:clear-notifications', id),
  markAllRead: (service) => ipcRenderer.invoke('shell:mark-all-read', service ? { service } : {}),
  markChatRead: (payload) => ipcRenderer.invoke('shell:mark-chat-read', payload || {}),
  toggleMuteChat: (payload) => ipcRenderer.invoke('shell:toggle-mute-chat', payload || {}),
  saveMedia: (key, filename) => ipcRenderer.invoke('shell:save-media', { key, filename }),
  exportConfigFile: (includeToken = false) => ipcRenderer.invoke('shell:export-config-file', { includeToken: Boolean(includeToken) }),
  importConfigFile: () => ipcRenderer.invoke('shell:import-config-file'),
  toggleDnd: () => ipcRenderer.invoke('shell:toggle-dnd'),
  updateSettings: (patch) => ipcRenderer.invoke('shell:update-settings', patch),
  toggleService: (serviceId, enabled, mode) => ipcRenderer.invoke('shell:toggle-service', { serviceId, enabled, mode }),
  addCustomService: (service) => ipcRenderer.invoke('shell:add-custom-service', service),
  removeCustomService: (serviceId) => ipcRenderer.invoke('shell:remove-custom-service', serviceId),
  hideToTray: () => ipcRenderer.invoke('shell:hide-to-tray'),
  quitApp: () => ipcRenderer.invoke('shell:quit-app'),
  generateApiToken: () => ipcRenderer.invoke('shell:generate-api-token'),
  copyText: (text) => ipcRenderer.invoke('shell:copy-text', text),
  onOpenSharePicker: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('shell:open-share-picker', listener);
    return () => ipcRenderer.removeListener('shell:open-share-picker', listener);
  },
  selectShareSource: (sourceId) => ipcRenderer.invoke('shell:share-picker-select', { sourceId }),
  cancelSharePicker: () => ipcRenderer.invoke('shell:share-picker-cancel'),
  checkUpdates: () => ipcRenderer.invoke('shell:check-updates'),
  getUpdateStatus: () => ipcRenderer.invoke('shell:get-update-status'),
  applyUpdate: (opts) => ipcRenderer.invoke('shell:apply-update', opts || {}),
  webviewScroll: (payload) => ipcRenderer.invoke('shell:webview-scroll', payload || {}),
  webviewKey: (payload) => ipcRenderer.invoke('shell:webview-key', payload || {}),
  webviewNav: (payload) => ipcRenderer.invoke('shell:webview-nav', payload || {}),
  isTextInputFocused: (serviceId) => ipcRenderer.invoke('shell:is-text-input-focused', { serviceId }),
  focusComposer: (serviceId) => ipcRenderer.invoke('shell:focus-composer', { serviceId }),
  openVirtualKeyboard: (opts) => ipcRenderer.invoke('shell:open-virtual-keyboard', opts || {}),
  virtualMouse: (payload) => ipcRenderer.invoke('shell:virtual-mouse', payload || {}),
  spotifyAction: (payload) => ipcRenderer.invoke('shell:spotify-action', payload || {}),
  getSpotifyState: (opts) => ipcRenderer.invoke('shell:spotify-state', opts || {}),
  openSpotifyDevelopers: () => ipcRenderer.invoke('shell:open-spotify-developers'),
  pickSoloistFile: () => ipcRenderer.invoke('shell:pick-soloist-file')
});
