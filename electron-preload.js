const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronWifi", {
  scan: () => ipcRenderer.invoke("wifi:scan"),
  connect: (payload) => ipcRenderer.invoke("wifi:connect", payload),
  disconnect: () => ipcRenderer.invoke("wifi:disconnect")
});
