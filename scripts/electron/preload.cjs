'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('firebirdLocalPicker', (ticket, command) =>
  ipcRenderer.invoke('console:pick', ticket, command));
