const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cowork", {
  getStatus: () => ipcRenderer.invoke("get-status"),
  openFolder: () => ipcRenderer.invoke("open-folder"),
  setProjectPath: (path) => ipcRenderer.invoke("set-project-path", path),
  readDirectory: (path) => ipcRenderer.invoke("read-directory", path),
  readFile: (path) => ipcRenderer.invoke("read-file", path),
  createConversation: (model) => ipcRenderer.invoke("create-conversation", model),
  sendMessage: (convId, text) => ipcRenderer.invoke("send-message", { convId, text }),
  stopGeneration: (convId) => ipcRenderer.invoke("stop-generation", convId),
  onStreamEvent: (callback) => {
    const handler = (_, event) => callback(event);
    ipcRenderer.on("stream-event", handler);
    return () => ipcRenderer.removeListener("stream-event", handler);
  },
});
