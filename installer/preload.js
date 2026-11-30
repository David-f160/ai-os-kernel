const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getUsbDrives: () => ipcRenderer.invoke('get-usb-drives'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  selectImageFile: () => ipcRenderer.invoke('select-image-file'),
  writeImageToUsb: (params) => ipcRenderer.invoke('write-image-to-usb', params),
  openOutputFolder: () => ipcRenderer.invoke('open-output-folder'),
  downloadLatestImage: () => ipcRenderer.invoke('download-latest-image'),
  listOutputImages: () => ipcRenderer.invoke('list-output-images'),
  onWriteProgress: (callback) => {
    ipcRenderer.on('write-progress', (event, data) => callback(data));
    return () => ipcRenderer.removeListener('write-progress', callback);
  }
});