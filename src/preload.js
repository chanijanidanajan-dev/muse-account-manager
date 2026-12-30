'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  getState: () => ipcRenderer.invoke('state:get'),
  saveAccount: (account) => ipcRenderer.invoke('account:save', account),
  deleteAccount: (id, wipeSession) => ipcRenderer.invoke('account:delete', id, wipeSession),
  clearAccountSession: (id) => ipcRenderer.invoke('account:clear-session', id),
  prepareAccount: (id) => ipcRenderer.invoke('account:prepare', id),
  openAccount: (id, routeInfo) => ipcRenderer.invoke('account:open', id, routeInfo),
  closeAccount: (id) => ipcRenderer.invoke('account:close', id),
  openSeparate: (id, routeInfo) => ipcRenderer.invoke('account:open-separate', id, routeInfo),
  reloadAccount: (id) => ipcRenderer.invoke('account:reload', id),
  stopRoute: (id) => ipcRenderer.invoke('account:stop-route', id),

  saveProxy: (proxy) => ipcRenderer.invoke('proxy:save', proxy),
  deleteProxy: (id) => ipcRenderer.invoke('proxy:delete', id),
  testProxy: (proxy) => ipcRenderer.invoke('proxy:test', proxy),

  saveSkill: (skill) => ipcRenderer.invoke('skill:save', skill),
  deleteSkill: (id) => ipcRenderer.invoke('skill:delete', id),
  sendSkill: (skillId, accountId, autoSend) => ipcRenderer.invoke('skill:send', skillId, accountId, autoSend),

  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  setLayout: (layout) => ipcRenderer.send('layout:set', layout),
  exportBackup: (password, includeSessions) => ipcRenderer.invoke('backup:export', password, includeSessions),
  restoreBackup: (password) => ipcRenderer.invoke('backup:restore', password),
  chooseSshKey: () => ipcRenderer.invoke('dialog:choose-ssh-key'),

  onStateChanged: (callback) => ipcRenderer.on('state:changed', (_event, state) => callback(state)),
  onNavigate: (callback) => ipcRenderer.on('ui:navigate', (_event, target) => callback(target)),
  onToast: (callback) => ipcRenderer.on('ui:toast', (_event, message) => callback(message)),
  onShortcut: (callback) => ipcRenderer.on('ui:shortcut', (_event, action) => callback(action)),
});
